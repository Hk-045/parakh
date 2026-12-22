import { randomBytes, randomUUID } from 'node:crypto';
import { typedInMatches } from '../lib/typedIn.js';
import { hideTest } from '../lib/testData.js';
import { answerSecrets, guardDeep, hideAnswers, type ProtectSource } from '../lib/answer-guard.js';
import { hedgeSampleClaims, isSampleCriterion, presentUncheckedSamples, samplesWereUnchecked } from '../engines/evaluate/samples.js';
import { allChecks, presentCheck, presentEvidenceChecks, uniqueEvidence } from '../lib/checkLabels.js';
import { applicableStaticReport, taskText } from '../engines/static/applicable.js';
import { studentRubricText, withoutLevelPrefix } from '../lib/studentText.js';
import { judgesResults, methodOnly } from '../engines/evaluate/postprocess.js';
import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { datasetBytes, datasetMime, readTable } from '../assignments/dataset.js';
import { assignmentDatasetShape } from '../engines/excel/dataset-match.js';
import { z } from 'zod';
import { pool } from '../lib/db.js';
import { env } from '../env.js';
import { studentSafe } from './submissionLive.js';
import { concernsForResult, replyHint, MIN_CONCERN_CHARS } from './concerns.js';
import { HttpError, requireAuth, requireRole } from '../middleware/auth.js';
import { getVisibleCohortIds } from '../middleware/roles.js';
import { findTemplate } from '../assignments/templates.js';
import { guardQuery } from '../engines/sql/guard.js';
import { runSql } from '../engines/sql/runner.js';
import { KINDS, TYPE_FILES, latePenalty, runQuickChecks, type SubmissionInput, type SubmissionType, GENAI_SCREENSHOTS } from '../submissions/checks.js';
import { describeTables } from '../submissions/schema.js';
import { SUBMISSION_BUCKET, removeFrom, signedSourceUrl, signedUrl, uploadTo } from '../lib/storage.js';

/** Whole calendar days in India time from `a` to `b` (0 = same IST day). */
const istKey = (t: number) => new Date(t + 5.5 * 3600_000).toISOString().slice(0, 10);
const istDaysBetween = (a: number, b: number) => Math.round((Date.parse(istKey(b)) - Date.parse(istKey(a))) / 86_400_000);

export const studentRouter = Router();
studentRouter.use('/student', requireAuth, requireRole('student'));

const isUuid = (id: string) => z.string().uuid().safeParse(id).success;
/** Multer's hard cap per file; each type may have a lower one (KINDS). */
const UPLOAD_LIMIT = 10 * 1024 * 1024;
const SAMPLES_DIR = new URL('../../../samples/', import.meta.url);

/** Statuses that mean "submitted, result not out yet". */
const WAITING = ['submitted', 'processing', 'ready_for_evaluation', 'evaluating', 'ai_draft_ready', 'under_review', 'reviewed', 'manual_review', 'needs_manual_review'];

interface StudentAssignment {
  id: string;
  title: string;
  problem_statement: string;
  domain: string;
  submission_type: SubmissionType;
  total_marks: number;
  deadline: string;
  late_policy: 'allow' | 'hard';
  late_penalty_pct_per_day: number;
  published_at: string;
  is_demo: boolean;
  sql_schema: string | null;
  sql_seed: string | null;
  type_config: Record<string, any> | null;
  draft: { origin?: { template_id?: string }; dataset?: { name: string; path?: string } } | null;
  my_cohort_ids: string[];
}

/**
 * A published assignment given to one of the caller's cohorts. Anything else is 403
 * (another cohort's assignment, a draft), or 404 if it doesn't exist at all.
 */
async function loadForStudent(req: Request, id: string): Promise<StudentAssignment> {
  if (!isUuid(id)) throw new HttpError(404, "This assignment isn't available, or you don't have access.");
  const mine = await getVisibleCohortIds(req.user!);
  const { rows } = await pool.query(
    `select a.id, a.title, a.problem_statement, a.domain, a.submission_type, a.total_marks::float as total_marks, a.deadline,
            a.late_policy, a.late_penalty_pct_per_day::float as late_penalty_pct_per_day, a.published_at, a.is_demo,
            a.sql_schema, a.sql_seed, a.type_config, a.draft, a.status,
            coalesce((select array_agg(ac.cohort_id) from public.assignment_cohorts ac
                       where ac.assignment_id = a.id and ac.cohort_id = any($2)), '{}') as my_cohort_ids,
            ${eligibleSql('$3', '$2')} as eligible
       from public.assignments a where a.id = $1${hideTest('a')}`,
    [id, mine, req.user!.id],
  );
  if (rows.length === 0) throw new HttpError(404, "This assignment isn't available, or you don't have access.");
  const a = rows[0];
  if (a.status !== 'published' || a.my_cohort_ids.length === 0 || !a.eligible) {
    throw new HttpError(403, "This assignment isn't open to you. It is not published for any of your cohorts.");
  }
  return a;
}

/**
 * Round 10: an assignment is a student's when it was given to a batch they are in now and they were in it at the
 * deadline (or it is still open). A student who joins later never sees work that closed before they joined;
 * work they already submitted stays theirs. ($S = the student id parameter, $C = their batch ids.)
 */
const eligibleSql = (S: string, C: string) => `(exists (select 1 from public.assignment_cohorts ac
       join public.cohort_students cs on cs.cohort_id = ac.cohort_id and cs.student_id = ${S} and cs.removed_at is null
      where ac.assignment_id = a.id and ac.cohort_id = any(${C})
        and (a.deadline is null or a.deadline > now() or cs.enrolled_at <= a.deadline))
   or exists (select 1 from public.submissions es where es.assignment_id = a.id and es.student_id = ${S}
        and exists (select 1 from public.assignment_cohorts ac2 where ac2.assignment_id = a.id and ac2.cohort_id = any(${C}))))`;

/** Round 12B #9: once my result is released, this assignment takes no more submissions from me (enforced here). */
export const RESUBMIT_CLOSED = "Your result has been released, so resubmission is closed. Think something's wrong? Ask for review.";

const isClosed = (a: Pick<StudentAssignment, 'late_policy' | 'deadline'>, now = new Date()) =>
  a.late_policy === 'hard' && now.getTime() > new Date(a.deadline).getTime();

/** My faculty asked me to submit again (manual review): my own window is open, even after the deadline. */
async function openResubmitRequest(assignmentId: string, studentId: string): Promise<{ reason: string; requested_at: string } | null> {
  const { rows } = await pool.query(
    `select resubmit_reason as reason, resubmit_requested_at as requested_at from public.submissions
      where assignment_id = $1 and student_id = $2 and is_latest and resubmit_requested_at is not null and status <> 'released'`,
    [assignmentId, studentId],
  );
  return rows[0] ?? null;
}


// ---------------------------------------------------------------------------
// My assignments (home) and one assignment
// ---------------------------------------------------------------------------
studentRouter.get('/student/assignments', async (req, res) => {
  const me = req.user!.id;
  const mine = await getVisibleCohortIds(req.user!);
  const { rows } = await pool.query(
    `select a.id, a.title, a.domain, a.submission_type, a.total_marks::float as total_marks, a.deadline, a.late_policy,
            a.late_penalty_pct_per_day::float as late_penalty_pct_per_day, a.published_at,
            (select json_agg(json_build_object('id', c.id, 'name', c.name) order by c.name)
               from public.assignment_cohorts ac join public.cohorts c on c.id = ac.cohort_id
              where ac.assignment_id = a.id and ac.cohort_id = any($2)) as cohorts,
            (select json_build_object('id', s.id, 'status', s.status, 'submitted_at', s.submitted_at, 'is_late', s.is_late,
                                      'receipt_code', s.receipt_code, 'late_penalty_pct', s.late_penalty_pct::float,
                                      'release_at', (select e.release_at from public.evaluations e where e.submission_id = s.id and e.released_at is null))
               from public.submissions s where s.assignment_id = a.id and s.student_id = $1 and s.is_latest) as latest,
            (select json_build_object('total', e.total_final::float, 'released_at', e.released_at)
               from public.submissions s join public.evaluations e on e.submission_id = s.id
              where s.assignment_id = a.id and s.student_id = $1 and s.is_latest and e.released_at is not null
              order by e.released_at desc limit 1) as result
       from public.assignments a
      where a.status = 'published'${hideTest('a')}
        and ${eligibleSql('$1', '$2')}
      order by a.deadline asc`,
    [me, mine],
  );

  const now = Date.now();
  const released = rows.filter((r) => r.result);
  res.json({
    server_time: new Date(now).toISOString(),
    stats: {
      // IST calendar days, the same rule as the "Due in N days" labels (final audit P2).
      due_this_week: rows.filter((r) => !r.latest && !isClosed(r) && new Date(r.deadline).getTime() >= now && istDaysBetween(now, new Date(r.deadline).getTime()) <= 7).length,
      waiting_for_review: rows.filter((r) => r.latest && WAITING.includes(r.latest.status)).length,
      results_released: released.length,
      average_pct: released.length
        ? Math.round((released.reduce((s, r) => s + r.result.total / r.total_marks, 0) / released.length) * 100)
        : null,
    },
    assignments: rows.map((r) => ({ ...r, closed: isClosed(r) })),
  });
});

studentRouter.get('/student/assignments/:id', async (req, res) => {
  const a = await loadForStudent(req, req.params.id);
  const [rubric, questions, cohorts, history, resubmit] = await Promise.all([
    pool.query(`select id, name, description, max_marks::float as max_marks from public.rubric_criteria where assignment_id = $1 order by position`, [a.id]),
    // Never the reference query or the expected output.
    pool.query(`select label, prompt from public.sql_questions where assignment_id = $1 order by position`, [a.id]),
    pool.query(`select id, name from public.cohorts where id = any($1) order by name`, [a.my_cohort_ids]),
    pool.query(
      `select s.id, s.receipt_code, s.submitted_at, s.is_late, s.late_penalty_pct::float as late_penalty_pct, s.status, s.is_latest,
              (select e.concerns_close_at from public.evaluations e where e.submission_id = s.id and e.released_at is not null) as concerns_close_at,
              -- Round 12D #1: a release scheduled by the faculty (not out yet), so every page says the same thing.
              (select e.release_at from public.evaluations e where e.submission_id = s.id and e.released_at is null and e.release_at is not null) as release_at
         from public.submissions s where s.assignment_id = $1 and s.student_id = $2 order by s.submitted_at desc`,
      [a.id, req.user!.id],
    ),
    openResubmitRequest(a.id, req.user!.id),
  ]);
  const sql = a.submission_type === 'sql';
  const file = a.type_config?.source_file;
  res.json({
    id: a.id,
    title: a.title,
    problem_statement: a.problem_statement,
    type_notes: a.type_config?.type_notes ?? '',
    domain: a.domain,
    submission_type: a.submission_type,
    total_marks: a.total_marks,
    deadline: a.deadline,
    late_policy: a.late_policy,
    late_penalty_pct_per_day: a.late_penalty_pct_per_day,
    published_at: a.published_at,
    closed: isClosed(a) && !resubmit,
    resubmit_request: resubmit,
    server_time: new Date().toISOString(),
    cohorts: cohorts.rows,
    questions: sql ? questions.rows : (a.type_config?.questions ?? []),
    // Round 13 #11a: no grader labels ("Output only:") in what students read.
    rubric: rubric.rows.map((r: { description: string | null }) => ({ ...r, description: studentRubricText(r.description) })),
    tables: sql && a.sql_schema ? describeTables(a.sql_schema) : [],
    question_file: file ? { name: file.name, mime: file.mime } : null,
    accepts: withLimits(a.submission_type === 'github' && a.domain === 'GenAI' ? GENAI_SCREENSHOTS : TYPE_FILES[a.submission_type]),
    // Round 5 P1-8: the file name carries the assignment (two assignments' sales_data.xlsx are told apart), with its size.
    dataset: datasetFor(a) ? downloadName(datasetFor(a)!.name, a.title, `${a.problem_statement ?? ''}\n${a.type_config?.type_notes ?? ''}`) : null,
    dataset_info: datasetFor(a) ? await datasetInfo(datasetFor(a)!) : null,
    submissions: history.rows,
  });
});

/** Audit P1-12: the size limit per file type, so the page can refuse a too-big file the moment it is picked. */
const withLimits = (rule: { exts: string[]; maxFiles: number; label: string }) => ({
  ...rule,
  max_bytes: Object.fromEntries(rule.exts.map((e) => [e, Math.min(KINDS[e]?.maxBytes ?? UPLOAD_LIMIT, UPLOAD_LIMIT)])),
});

/** "Download question PDF": the faculty's uploaded original, as a short-lived download link. */
studentRouter.get('/student/assignments/:id/question-file', async (req, res) => {
  const a = await loadForStudent(req, req.params.id);
  const file = a.type_config?.source_file;
  if (!file) throw new HttpError(404, 'This assignment has no question file.');
  try {
    res.json({ ...(await signedSourceUrl(file.path, file.name)), name: file.name });
  } catch (e) {
    console.error('[student]', (e as Error).message);
    throw new HttpError(502, "Couldn't get the question file. Try again.");
  }
});

/** The assignment's dataset: the draft's own file (AI-built or faculty's), or a template's built-in file under samples/. */
function datasetFor(a: StudentAssignment): { name: string; path?: string } | undefined {
  const own = a.draft?.dataset as { name: string; path?: string } | undefined;
  if (own?.name) return { name: own.name, ...(own.path ? { path: own.path } : {}) };
  const t = a.draft?.origin?.template_id ? findTemplate(a.draft.origin.template_id) : undefined;
  return t?.draft.submission_type === a.submission_type && t.dataset ? { name: t.dataset } : undefined;
}

/** "sales_data.xlsx" + "Quarterly sales dashboard" → "sales_data_quarterly_sales_dashboard.xlsx" */
export function downloadName(name: string, title: string, instructions = ''): string {
  // Round 13 #11b: when the task names the file ("read employees.csv"), students get exactly that name, so their
  // read_csv("employees.csv") works. Otherwise the assignment's slug tells two files of the same name apart.
  const named = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (instructions && new RegExp(`(^|[^\\w.-])${named}(?![\\w-])`, 'i').test(instructions)) return name;
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40).replace(/_+$/, '');
  const m = name.match(/^(.*?)(\.[a-z0-9]+)$/i);
  return slug ? `${m ? m[1] : name}_${slug}${m ? m[2] : ''}` : name;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const infoCache = new Map<string, { rows: number; dates: string | null }>();
/** Rows in the file students download, and the span of its date column ("Jan–Jun 2024"); null when unreadable. */
async function datasetInfo(file: { name: string; path?: string }): Promise<{ rows: number; dates: string | null } | null> {
  const key = `${file.path ?? ''}|${file.name}`;
  if (infoCache.has(key)) return infoCache.get(key)!;
  try {
    const t = await readTable(await datasetBytes(file, SAMPLES_DIR), file.name);
    const iso = t.rows.flatMap((r) => r.filter((v): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)).map((v) => v.slice(0, 7))).sort();
    let dates: string | null = null;
    if (iso.length) {
      const [y1, m1] = iso[0].split('-').map(Number);
      const [y2, m2] = iso[iso.length - 1].split('-').map(Number);
      dates = y1 === y2 ? (m1 === m2 ? `${MONTHS[m1 - 1]} ${y1}` : `${MONTHS[m1 - 1]}–${MONTHS[m2 - 1]} ${y1}`) : `${MONTHS[m1 - 1]} ${y1}–${MONTHS[m2 - 1]} ${y2}`;
    }
    const info = { rows: t.rows.length, dates };
    if (infoCache.size > 200) infoCache.clear();
    infoCache.set(key, info);
    return info;
  } catch {
    return null;
  }
}

studentRouter.get('/student/assignments/:id/dataset', async (req, res) => {
  const a = await loadForStudent(req, req.params.id);
  const file = datasetFor(a);
  if (!file) throw new HttpError(404, 'This assignment has no dataset to download.');
  let buf: Buffer;
  try {
    buf = await datasetBytes(file, SAMPLES_DIR);
  } catch (e) {
    console.error('[student]', (e as Error).message);
    throw new HttpError(502, "Couldn't get the dataset. Try again.");
  }
  res.setHeader('Content-Type', datasetMime(file.name));
  res.setHeader('Content-Disposition', `attachment; filename="${downloadName(file.name, a.title, `${a.problem_statement ?? ''}\n${a.type_config?.type_notes ?? ''}`)}"`);
  res.send(buf);
});

/** SQL: the schema and sample data as one .sql file (students can load it in any SQLite tool). */
studentRouter.get('/student/assignments/:id/sample-data', async (req, res) => {
  const a = await loadForStudent(req, req.params.id);
  if (a.submission_type !== 'sql' || !a.sql_schema) throw new HttpError(404, 'This assignment has no sample database.');
  const name = a.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'assignment';
  res.json({ filename: `${name}-sample-data.sql`, sql: `-- ${a.title}: schema and sample data (SQLite)\n\n${a.sql_schema.trim()}\n\n${(a.sql_seed ?? '').trim()}\n` });
});

const runInput = z.object({ query: z.string().max(20_000, 'Keep the query under 20,000 characters.') });

/** "Run": the student's query on the sample data. Returns only their own output, never the expected one. */
studentRouter.post('/student/assignments/:id/run-sql', async (req, res) => {
  const a = await loadForStudent(req, req.params.id);
  if (a.submission_type !== 'sql') throw new HttpError(400, 'Only SQL assignments can run queries.');
  const parsed = runInput.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const g = guardQuery(parsed.data.query);
  if (!g.ok) return res.json({ ok: false, error: g.error, line: g.line ?? null });
  const r = await runSql({ schema: a.sql_schema ?? '', seed: a.sql_seed ?? '', query: parsed.data.query, maxRows: 500 });
  if (!r.ok) return res.json({ ok: false, error: r.error, line: r.line ?? null });
  res.json({ ok: true, columns: r.columns, rows: r.rows.slice(0, 50), row_count: r.rowCount, ms: r.ms });
});

// ---------------------------------------------------------------------------
// Quick checks and submit (multipart: files[] + text fields)
// ---------------------------------------------------------------------------
const receiveFiles = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: UPLOAD_LIMIT, files: 10, fields: 10, fieldSize: 300 * 1024 },
}).array('files', 10);

function readMultipart(req: Request, res: Response): Promise<void> {
  return new Promise((resolve, reject) =>
    receiveFiles(req, res, (err: unknown) => {
      if (!err) return resolve();
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') return reject(new HttpError(413, 'A file is larger than 10 MB. Make it smaller, then upload again.'));
        if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') return reject(new HttpError(400, 'Upload at most 10 files.'));
        if (err.code === 'LIMIT_FIELD_VALUE') return reject(new HttpError(413, 'Your answer is too long.'));
        return reject(new HttpError(400, "Couldn't read the upload. Try again."));
      }
      reject(err);
    }),
  );
}

const fieldsSchema = z.object({
  sql_answers: z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (!v) return undefined;
      try {
        const arr = JSON.parse(v);
        if (Array.isArray(arr) && arr.every((x) => typeof x === 'string')) return arr as string[];
      } catch {
        /* fall through */
      }
      ctx.addIssue({ code: 'custom', message: "Couldn't read your SQL answers. Refresh the page and try again." });
      return z.NEVER;
    }),
  github_url: z.string().max(500).optional(),
  sample_outputs: z
    .string()
    .max(20_000, 'Keep each sample short.')
    .optional()
    .transform((v, ctx) => {
      if (!v) return undefined;
      const pair = z.object({ input: z.string().max(4000), output: z.string().max(4000).optional(), image_index: z.number().int().optional() });
      try {
        const r = z.array(pair).max(10).safeParse(JSON.parse(v));
        if (r.success) return r.data;
      } catch {
        /* fall through */
      }
      ctx.addIssue({ code: 'custom', message: "Couldn't read your sample inputs and outputs. Refresh the page and try again." });
      return z.NEVER;
    }),
  deployed_url: z.string().max(500).optional(),
  insights_text: z.string().max(5000, 'Keep your insights under 5,000 characters.').optional(),
  text_answer: z.string().max(200_000, 'The pasted code is too long. Upload it as a file instead.').optional(),
});

async function checkRequest(req: Request, res: Response, a: StudentAssignment) {
  await readMultipart(req, res);
  const parsed = fieldsSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const { rows } = await pool.query(`select count(*)::int as n from public.sql_questions where assignment_id = $1`, [a.id]);
  const input: SubmissionInput = { type: a.submission_type, files: (req.files as Express.Multer.File[]) ?? [], ...parsed.data };
  const outcome = await runQuickChecks(
    {
      submission_type: a.submission_type,
      sql_schema: a.sql_schema,
      sql_seed: a.sql_seed,
      question_count: rows[0].n,
      domain: a.domain,
      dataset: a.submission_type === 'excel' ? await assignmentDatasetShape(a) : null,
    },
    input,
  );
  return { outcome, input };
}

studentRouter.post('/student/assignments/:id/check', async (req, res) => {
  const a = await loadForStudent(req, req.params.id);
  const { outcome } = await checkRequest(req, res, a);
  res.json({ ok: outcome.ok, checks: outcome.checks });
});

function receiptCode() {
  // PK- + 5 characters from an alphabet without look-alikes (no 0/O, 1/I).
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return 'PK-' + Array.from(randomBytes(5), (b) => abc[b % abc.length]).join('');
}

const safeName = (n: string) => n.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 100) || 'file';

studentRouter.post('/student/assignments/:id/submissions', async (req, res) => {
  const a = await loadForStudent(req, req.params.id);
  const now = new Date(); // server time decides on-time vs late
  const requested = await openResubmitRequest(a.id, req.user!.id);
  if (isClosed(a, now) && !requested) {
    throw new HttpError(403, "The deadline has passed, and this assignment doesn't accept late work.");
  }
  // Checked again inside the transaction (with a row lock), so a release at the same moment can't slip between.
  const released = await pool.query(
    `select 1 from public.submissions where assignment_id = $1 and student_id = $2 and is_latest and status = 'released'`,
    [a.id, req.user!.id],
  );
  if (released.rowCount) throw new HttpError(409, RESUBMIT_CLOSED);
  const { outcome, input } = await checkRequest(req, res, a);
  if (!outcome.ok) {
    return res.status(422).json({ error: outcome.checks.find((c) => c.level === 'error')!.text, checks: outcome.checks });
  }

  // A resubmission the faculty asked for is never late (the first one could not be read on our side or needed a fix).
  const late =
    a.late_policy === 'allow' && !requested ? latePenalty(now, new Date(a.deadline), a.late_penalty_pct_per_day) : { isLate: false, daysLate: 0, pct: 0 };
  const id = randomUUID();
  const student = req.user!.id;

  // 1. Files to private storage.
  const stored: { path: string; name: string; mime: string; size: number }[] = [];
  try {
    for (const [i, f] of outcome.files.entries()) {
      const path = `${student}/${id}/${i + 1}-${safeName(f.name)}`;
      await uploadTo(SUBMISSION_BUCKET, path, f.buffer, f.mime);
      stored.push({ path, name: f.name, mime: f.mime, size: f.size });
    }
  } catch (e) {
    console.error('[submit]', (e as Error).message);
    await removeFrom(SUBMISSION_BUCKET, stored.map((s) => s.path));
    throw new HttpError(502, "Couldn't store your files, so nothing was submitted. Try again.");
  }

  // 2. The row; the previous latest becomes history.
  const db = await pool.connect();
  try {
    await db.query('begin');
    const prev = await db.query(
      `select status from public.submissions where assignment_id = $1 and student_id = $2 and is_latest for update`,
      [a.id, student],
    );
    if (prev.rows[0]?.status === 'released') throw new HttpError(409, RESUBMIT_CLOSED);
    await db.query(`update public.submissions set is_latest = false where assignment_id = $1 and student_id = $2 and is_latest`, [a.id, student]);
    let row;
    for (let attempt = 0; ; attempt++) {
      try {
        await db.query('savepoint receipt');
        ({ rows: [row] } = await db.query(
          `insert into public.submissions
             (id, assignment_id, student_id, cohort_id, type, github_url, deployed_url, commit_sha, file_paths, text_answer,
              sql_answers, insights_text, submitted_at, is_late, status, is_latest, receipt_code, checks, late_penalty_pct, sample_outputs)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'submitted', true, $15, $16, $17, $18)
           returning id, receipt_code, submitted_at, is_late, late_penalty_pct::float as late_penalty_pct`,
          [
            id, a.id, student, a.my_cohort_ids[0], a.submission_type,
            outcome.repo?.url ?? null,
            input.deployed_url?.trim() || null,
            outcome.repo?.commit_sha ?? null,
            JSON.stringify(stored),
            a.submission_type === 'code' ? input.text_answer?.trim() || null : null,
            outcome.sql_answers ? JSON.stringify(outcome.sql_answers) : null,
            a.submission_type === 'dashboard' ? input.insights_text?.trim() || null : null,
            now.toISOString(), late.isLate, receiptCode(), JSON.stringify(outcome.checks), late.pct,
            outcome.sample_outputs?.length ? JSON.stringify(outcome.sample_outputs) : null,
          ],
        ));
        break;
      } catch (e) {
        // A receipt code clash is very unlikely; try another code.
        if ((e as { constraint?: string }).constraint === 'submissions_receipt_code_key' && attempt < 3) {
          await db.query('rollback to savepoint receipt');
          continue;
        }
        throw e;
      }
    }
    // 3. Live pipeline events + the ingestion job, in the same transaction (no job without a row).
    const warnings = outcome.checks.filter((c) => c.level === 'warning').length;
    const events: [string, string, string][] = [
      ['submitted', late.isLate ? `Submitted ${late.daysLate} ${late.daysLate === 1 ? 'day' : 'days'} late (−${late.pct}% at release)` : 'Submitted on time', late.isLate ? 'warning' : 'success'],
      ['validated', `Checks passed${warnings ? `, ${warnings} ${warnings === 1 ? 'warning' : 'warnings'}` : ''}: ${outcome.checks.filter((c) => c.level === 'ok').map((c) => c.text).join('; ') || 'files accepted'}`.slice(0, 500), warnings ? 'warning' : 'success'],
    ];
    for (const [stage, message, level] of events) {
      await db.query(`insert into public.evaluation_events (submission_id, stage, message, level) values ($1, $2, $3, $4)`, [id, stage, message, level]);
    }
    await db.query(`insert into public.jobs (submission_id, kind, queue) values ($1, 'ingest', $2)`, [id, env.JOB_QUEUE]);
    await db.query('commit');
    res.status(201).json({ ...row, days_late: late.daysLate });
  } catch (e) {
    await db.query('rollback');
    await removeFrom(SUBMISSION_BUCKET, stored.map((s) => s.path));
    throw e;
  } finally {
    db.release();
  }
});

/** Receipt: one of my submissions (latest or history), with the result once it is released. */
studentRouter.get('/student/submissions/:id', async (req, res) => {
  if (!isUuid(req.params.id)) throw new HttpError(404, "This submission isn't available, or you don't have access.");
  const { rows } = await pool.query(
    `select s.id, s.receipt_code, s.submitted_at, s.is_late, s.late_penalty_pct::float as late_penalty_pct, s.status, s.is_latest,
            s.type, s.github_url, s.deployed_url, s.commit_sha, s.file_paths, s.sql_answers, s.insights_text, s.text_answer, s.checks,
            s.manual_review_reason, s.sample_outputs, s.cohort_id, s.resubmit_requested_at, s.resubmit_reason,
            a.id as assignment_id, a.title, a.deadline, a.late_policy, a.late_penalty_pct_per_day::float as late_penalty_pct_per_day,
            a.total_marks::float as total_marks, a.domain,
            (select c.name from public.cohorts c where c.id = s.cohort_id) as cohort_name,
            (select p.name from public.cohort_faculty cf join public.profiles p on p.id = cf.faculty_id
              where cf.cohort_id = s.cohort_id order by (p.id = a.created_by) desc, p.name limit 1) as faculty_name,
            -- Round 12D #1/#2: the scheduled release time, and (for an earlier attempt) where the latest one is.
            (select e.release_at from public.evaluations e where e.submission_id = s.id and e.released_at is null and e.release_at is not null) as release_at,
            (select l.id from public.submissions l where l.assignment_id = s.assignment_id and l.student_id = s.student_id and l.is_latest) as latest_id,
            (select l.receipt_code from public.submissions l where l.assignment_id = s.assignment_id and l.student_id = s.student_id and l.is_latest) as latest_receipt
       from public.submissions s join public.assignments a on a.id = s.assignment_id
      where s.id = $1 and s.student_id = $2${hideTest('a')}`,
    [req.params.id, req.user!.id],
  );
  if (rows.length === 0) throw new HttpError(404, "This submission isn't available, or you don't have access.");
  const s = rows[0];
  const { file_paths, cohort_id, ...rest } = s;
  res.json({
    ...rest,
    manual_review_reason: s.manual_review_reason && studentSafe(s.manual_review_reason),
    files: (file_paths as { name: string; size: number; mime: string }[]).map((f, index) => ({ index, name: f.name, size: f.size, mime: f.mime })),
    // Resubmitting: only the latest, never after release, and after the deadline only when the faculty asked for it.
    can_resubmit:
      s.is_latest && s.status !== 'released' && (Date.now() <= new Date(s.deadline).getTime() || !!s.resubmit_requested_at),
    resubmit_request: s.is_latest && s.resubmit_requested_at && s.status !== 'released' ? { reason: s.resubmit_reason, requested_at: s.resubmit_requested_at } : null,
    // Nothing of the evaluation (AI draft or a saved review) before release.
    result: s.status === 'released' ? await releasedResult(s.id, s.assignment_id, cohort_id, s.deadline, s.type, s.sql_answers, s.sample_outputs) : null,
  });
});

/** Fewer released results than this in the cohort: no average (it would point at individual marks). */
export const COHORT_AVERAGE_MIN = 5;

type Check = { label: string; status: string; detail: string };

/** The released result as the student sees it. Expected SQL rows and KPI values only after the deadline. */
async function releasedResult(submissionId: string, assignmentId: string, cohortId: string | null, deadline: string, type: string, ownSql: unknown, samples?: unknown) {
  const { rows } = await pool.query(
    `select e.id, e.final_result, e.ai_result, e.badge, e.released_at, e.concerns_close_at, e.total_final::float as total_final,
            e.reviewed_at, e.released_by, rp.name as reviewed_by_name, lp.name as released_by_name, e.rereleased_at, b.checks
       from public.evaluations e
       left join public.profiles rp on rp.id = e.reviewed_by
       left join public.profiles lp on lp.id = e.released_by
       left join public.evidence_bundles b on b.submission_id = e.submission_id
      where e.submission_id = $1 and e.released_at is not null`,
    [submissionId],
  );
  const e = rows[0];
  if (!e?.final_result) return null;
  const open = !e.concerns_close_at || Date.now() <= new Date(e.concerns_close_at).getTime();
  // The cohort average, this result's concerns and the reply hint don't depend on each other: one wait, not three.
  const [avg, concerns, replyHintText, protect, rubric, task] = await Promise.all([
    cohortAverage(assignmentId, cohortId),
    concernsForResult(e.id),
    open ? replyHint(e.released_by, e.released_by_name) : Promise.resolve(null),
    Date.now() > new Date(deadline).getTime() ? Promise.resolve(undefined) : protectSource(assignmentId, ownSql),
    rubricLevels(assignmentId),
    assignmentTask(assignmentId),
  ]);
  return studentResultView({ e, deadline, type, avg, concerns, replyHintText, open, protect, samples, rubric, task });
}

/** Round 13 #9a: the assignment's own words (task, grader notes, rubric), to know which notebook checks apply. */
export async function assignmentTask(assignmentId: string): Promise<string> {
  const [{ rows: [a] }, { rows: rubric }] = await Promise.all([
    pool.query(`select problem_statement, coalesce(nullif(grader_notes, ''), draft->>'grader_notes', '') as grader_notes from public.assignments where id = $1`, [assignmentId]),
    pool.query(`select name, description from public.rubric_criteria where assignment_id = $1`, [assignmentId]),
  ]);
  return taskText({ problem_statement: a?.problem_statement, grader_notes: a?.grader_notes, rubric });
}

export type RubricLevels = { id: string; name: string; description: string | null; category?: string | null; levels: unknown }[];

/** Round 12D #15: the rubric's own levels (Full / Partial / Missing …), for "How this was scored" on a result. */
export async function rubricLevels(assignmentId: string): Promise<RubricLevels> {
  const { rows } = await pool.query(`select id, name, description, category, levels from public.rubric_criteria where assignment_id = $1`, [assignmentId]);
  return rows;
}

/**
 * Round 12D #4: what this assignment protects until its deadline, read from the assignment itself (provenance):
 * the value checks' expected values, the SQL reference queries, the student's own SQL (theirs to read) and the task
 * text (values students are given are never secrets).
 */
export async function protectSource(assignmentId: string, ownSql: unknown): Promise<ProtectSource> {
  const [a, qs] = await Promise.all([
    pool.query(`select problem_statement, type_config from public.assignments where id = $1`, [assignmentId]),
    pool.query(`select label, prompt, reference_query from public.sql_questions where assignment_id = $1 order by position`, [assignmentId]),
  ]);
  const tc = a.rows[0]?.type_config ?? {};
  const own = Array.isArray(ownSql) ? (ownSql as { label?: string; query?: string }[]).map((x) => ({ label: String(x.label ?? ''), query: String(x.query ?? '') })) : [];
  return {
    value_checks: ((tc.value_checks ?? []) as { label: string; expected: string; percent?: boolean }[]).filter((v) => v && v.expected !== undefined),
    reference_queries: qs.rows.map((q) => ({ label: q.label, query: q.reference_query ?? '' })),
    own_sql: own,
    public_text: [a.rows[0]?.problem_statement ?? '', ...qs.rows.map((q) => q.prompt ?? ''), ...((tc.questions ?? []) as { prompt?: string }[]).map((q) => q.prompt ?? '')].join('\n'),
  };
}

/** Released results in the student's batch for this assignment (the page shows the average from 5 up). */
export async function cohortAverage(assignmentId: string, cohortId: string | null): Promise<{ n: number; avg: number | null }> {
  const { rows } = await pool.query(
    `select count(*)::int as n, avg(e.total_final)::float as avg
       from public.submissions s join public.evaluations e on e.submission_id = s.id
      where s.assignment_id = $1 and s.is_latest and s.cohort_id is not distinct from $2 and e.released_at is not null`,
    [assignmentId, cohortId],
  );
  return rows[0];
}

/**
 * The result page's data from one evaluation row. Round 12B #4: the faculty's "Preview as student" calls this
 * same function with the marks on their screen (nothing saved), so the preview cannot drift from the real page,
 * and it goes through the same answer guard.
 */
export function studentResultView(o: {
  e: {
    final_result: any;
    ai_result: any;
    badge: string | null;
    released_at: string | null;
    released_by_name: string | null;
    rereleased_at: string | null;
    reviewed_at: string | null;
    concerns_close_at: string | null;
    total_final: number | null;
    checks: any;
  };
  deadline: string;
  type: string;
  avg: { n: number; avg: number | null };
  concerns: Awaited<ReturnType<typeof concernsForResult>>;
  replyHintText: string | null;
  open: boolean;
  /** Round 12D #4: the assignment's protected answers (before the deadline) */
  protect?: ProtectSource;
  /** Round 12D #5: the student's sample pairs (GenAI), for the "could not be checked" sentence */
  samples?: unknown;
  /** Round 12D #15: the rubric's levels, for "How this was scored" */
  rubric?: RubricLevels;
  /** Round 13 #9a: the assignment's words; without it every stored check is shown, as before */
  task?: string;
}) {
  const { e, deadline, type, avg, concerns, replyHintText, open } = o;
  const ai = e.ai_result ?? {};
  // Round 12D #5: without the source PDF, no claim that the samples were checked (the AI's words; the faculty's stay).
  const unchecked = samplesWereUnchecked(ai);
  const f = unchecked
    ? (() => {
        const shown = presentUncheckedSamples(e.final_result, o.samples, isSampleCriterion, ai);
        return { ...shown, strengths: ((e.final_result.strengths ?? []) as string[]).map((t) => (aiOwn(ai.strengths, t) ? hedgeSampleClaims(t) : t)) };
      })()
    : e.final_result;
  const afterDeadline = Date.now() > new Date(deadline).getTime();
  // Round 13 #9a: only the checks that apply (no modelling checks on a non-modelling notebook), one chip per place.
  const checks = o.task !== undefined && e.checks?.static ? { ...e.checks, static: applicableStaticReport(e.checks.static, o.task) } : (e.checks ?? {});
  // Before the deadline, the words never quote an expected value or spell out the SQL fix (audit P0-3a).
  const secrets = afterDeadline ? null : answerSecrets(checks, ai.cross_check, o.protect ?? {});
  const guard = (t: string) => (secrets ? hideAnswers(t, secrets, type === 'sql') : t);
  // SQL: ✓/✗ per question and the student's own output; the expected rows only once the deadline has passed.
  const sql = checks.sql
    ? {
        total: checks.sql.total,
        matched: checks.sql.matched,
        // Round 14.2 #1: outputs that match but earned no credit because the answers look typed in (released marks).
        typed_in: typedInMatches(f.criteria, checks.sql.results),
        expected_visible: afterDeadline,
        results: (checks.sql.results as any[]).map((r) => ({
          label: r.label,
          status: r.status,
          chip: r.chip,
          summary: afterDeadline || r.status === 'error' || r.status === 'dialect_error' || r.status === 'empty' || r.status === 'match'
            ? r.summary
            : `your output doesn't match the expected output (you returned ${r.got_rows ?? 0} ${r.got_rows === 1 ? 'row' : 'rows'}).`,
          got_rows: r.got_rows,
          got_preview: r.got_preview,
          error: r.error ?? null,
          expected_rows: afterDeadline ? r.expected_rows : null,
          expected_preview: afterDeadline ? r.expected_preview : null,
        })),
      }
    : null;
  const excel: Check[] | null = checks.excel
    ? (checks.excel.checks as any[])
        // Round 7: with no formulas, "Typed numbers" checked nothing; it is not shown as passed (stored results too).
        .filter((c) => c.status !== 'skipped' && !(c.id === 'typed_numbers' && checks.excel.formula_count === 0 && c.status === 'pass'))
        // Round 12D #6: the name agrees with the result ("No typed numbers in formula columns" on a pass).
        // Round 14 A2: "Passed" only for a value the code compared; a structure check that found something says "Found".
        .map((c) => ({ ...presentCheck({ label: c.label, status: c.status, detail: c.detail }), verified: c.kind === 'value' }))
    : null;
  const stat: Check[] | null = checks.static
    ? (checks.static.checks as any[]).filter((c) => c.status !== 'na' && c.status !== 'info').map((c) => ({ ...notebookWords(presentCheck({ id: c.id, label: c.label, status: c.status, detail: c.detail })), verified: false }))
    : null;
  const cross = ai.cross_check
    ? (ai.cross_check.results as any[]).filter((r) => r.status !== 'not_run').map((r) => ({
        label: r.label,
        status: r.status === 'match' ? 'pass' : r.status === 'mismatch' ? 'fail' : 'warn',
        verified: true,
        detail: afterDeadline ? r.line : r.status === 'not_shown' ? 'not shown on the dashboard' : `read as ${r.shown}${r.page ? ` on page ${r.page}` : ''}${r.status === 'match' ? ' ✓' : ' ✗'}`,
      }))
    : null;

  const badge =
    e.badge === 'verified'
      ? type === 'sql' && checks.sql
        ? (() => {
            // Round 14 A5: blank questions are not run.
            const ran = (checks.sql.results as any[]).filter((x) => x.status !== 'empty').length;
            return `Verified · ${ran} ${ran === 1 ? 'query' : 'queries'} run`;
          })()
        : checks.excel
          ? `Checked by code · ${checks.excel.total} checks` // Round 14 B5: a workbook is read, not run
          : 'Verified'
      : ai.cross_check?.total
        ? 'Read by AI · numbers checked'
        : checks.static
          ? `Read by AI · ${checks.static.total} code checks`
          : 'Read by AI';

  // Round 12D #15: the one skill whose rubric marks SQL outputs (not a "method only" skill), if exactly one.
  const outputSkills = (o.rubric ?? []).filter((r) => judgesResults({ name: r.name, description: r.description ?? '', category: r.category }) && !methodOnly({ name: r.name, description: r.description ?? '' }));
  const outputSkill = outputSkills.length === 1 ? outputSkills[0].id : null;
  const result = {
    total: f.total,
    max_total: f.max_total,
    penalty_pct: f.penalty_pct ?? 0,
    penalty_applied: f.penalty_applied ?? 0,
    total_after_penalty: f.total_after_penalty ?? e.total_final,
    badge: e.badge,
    badge_label: badge,
    released_at: e.released_at,
    released_by_name: e.released_by_name,
    rereleased_at: e.rereleased_at,
    // Honest wording: "Reviewed and released" only when a person saved a review.
    reviewed: !!e.reviewed_at,
    concerns_close_at: e.concerns_close_at,
    criteria: (f.criteria as any[]).map((c) => ({
      criterion_id: c.criterion_id,
      name: c.name,
      marks: c.marks,
      max_marks: c.max_marks,
      // Round 13.3: no level name in front of the reason (the level has its own line on the result).
      reason: withoutLevelPrefix(studentRubricText(guard(c.reason)), levelNames(o.rubric, c.criterion_id, c.level)),
      lost_because: withoutLevelPrefix(studentRubricText(c.lost_because || null), levelNames(o.rubric, c.criterion_id, c.level)),
      evidence: uniqueEvidence(presentEvidenceChecks(c.evidence ?? [], allChecks(checks), { lostMarks: Number(c.marks) < Number(c.max_marks) })),
      adjusted: !!c.edited,
      faculty_note: c.concern_note || c.faculty_note || null,
      // Round 12D #15: the rubric's own levels (descriptions guarded like any text before the deadline), and, for the
      // one skill that marks SQL outputs, the count the code produced. Nothing is recalculated here.
      levels: levelsOf(o.rubric, c.criterion_id, guard),
      basis: outputSkill && outputSkill === c.criterion_id && checks.sql ? { matched: Number(checks.sql.matched), total: Number(checks.sql.total), noun: 'outputs' } : null,
    })),
    concerns_open: open,
    concern_min_chars: MIN_CONCERN_CHARS,
    concern_reply_hint: replyHintText,
    // criterion_id null = an overall concern. Before/after marks only when the faculty changed them.
    concerns: concerns.map((c) => ({
      id: c.id,
      criterion_id: c.criterion_id,
      status: c.status,
      created_at: c.created_at,
      resolved_at: c.resolved_at,
      faculty_reply: c.status === 'resolved' ? c.faculty_reply : null,
      marks_changed: c.marks_changed,
      marks_before: c.marks_before,
      marks_after: c.marks_after,
    })),
    // Round 12D #4: a point the faculty wrote (not one of the AI's) is theirs, word for word; the AI's are guarded.
    strengths: ((f.strengths ?? []) as string[]).map((t, i) => (aiOwn(ai.strengths, e.final_result.strengths?.[i]) ? guard(t) : t)),
    improvements: ((f.improvements ?? []) as string[]).map((t) => (aiOwn(ai.improvements, t) ? guard(t) : t)),
    note_to_student: f.note_to_student || null,
    answers_hidden_until: afterDeadline ? null : deadline,
    cohort_average: avg.n >= COHORT_AVERAGE_MIN && avg.avg !== null ? Math.round(avg.avg * 10) / 10 : null,
    sql,
    checks: excel ?? cross ?? stat,
    // Round 13 #9b: say what the engine did, and only that.
    checks_title: excel ? 'Checked with code' : cross ? 'Dashboard numbers checked' : stat ? (type === 'notebook' ? NOTEBOOK_CHECKS_TITLE : CODE_CHECKS_TITLE) : null,
    checks_note: excel
      ? 'We read the formulas and the values saved in your workbook. Parakh did not recalculate it.'
      : stat
        ? type === 'notebook'
          ? 'We inspected your code and saved outputs. Parakh did not rerun the notebook.'
          : 'We inspected the submitted files without running the application.'
        : null,
    // Security findings (values masked at ingestion). Prompt-injection details stay with faculty.
    // Round 5 P2-16: off-topic work leads with "Doesn't match the assignment" (before any praise).
    off_topic: (f.relevance ?? ai.relevance) === 'off_topic',
    off_topic_note: (f.relevance ?? ai.relevance) === 'off_topic' ? guard(String(f.relevance_note ?? ai.relevance_note ?? '')) || null : null,
    security: ((checks.safety?.secrets ?? []) as any[]).map((x) => ({ label: x.label, at: x.at, masked: x.masked, advice: x.advice })),
  };
  // Before the deadline, nothing in the response carries an expected value: evidence (the tooltips), chips,
  // check details and feedback included, not only the reasons (audit P0-3). Redaction happens here, never in the UI.
  return secrets ? guardDeep(result, secrets, type === 'sql', STUDENT_OWN) : result;
}

export const NOTEBOOK_CHECKS_TITLE = 'Checks on your notebook';
export const CODE_CHECKS_TITLE = 'Checks based on your submitted code';

/**
 * Round 13 #9b: the notebook's run-state checks in words that match what was done (the saved file was read; nothing
 * was rerun). "Notebook run · every code cell has run" right under "nothing was run" read as a contradiction.
 */
export function notebookWords<T extends { id?: string; label: string; status: string; detail?: string }>(c: T): Omit<T, 'id'> {
  const { id, ...rest } = c;
  if (id === 'not_run') {
    const label = 'Saved execution records';
    if (c.status === 'pass') return { ...rest, label, detail: 'Saved execution records found for all code cells.' };
    if (c.status === 'fail') return { ...rest, label, detail: 'No saved outputs found. Run all cells and save the notebook.' };
    return { ...rest, label };
  }
  if (id === 'order' && (c.status === 'warn' || c.status === 'fail')) return { ...rest, detail: `Cells were run out of order. Some results may be outdated. ${c.detail ?? ''}`.trim() };
  return rest;
}

type Level = { label: string; marks: number; description: string };
function levelsOf(rubric: RubricLevels | undefined, id: string, guard: (t: string) => string): Level[] {
  const raw = rubric?.find((r) => r.id === id)?.levels;
  if (!Array.isArray(raw)) return [];
  return (raw as { label?: unknown; marks?: unknown; description?: unknown }[])
    .filter((l) => l && typeof l.label === 'string' && Number.isFinite(Number(l.marks)))
    .map((l) => ({ label: String(l.label), marks: Number(l.marks), description: studentRubricText(guard(String(l.description ?? ''))) }));
}

/** Round 13.3: this skill's level names (its rubric levels, and the level stored on the result). */
function levelNames(rubric: RubricLevels | undefined, id: string, stored?: unknown): string[] {
  const raw = rubric?.find((r) => r.id === id)?.levels;
  const names = Array.isArray(raw) ? (raw as { label?: unknown }[]).map((l) => (typeof l?.label === 'string' ? l.label : '')) : [];
  return [...names, ...(typeof stored === 'string' ? [stored] : [])].filter(Boolean);
}

const aiOwn = (list: unknown, t: string) => Array.isArray(list) && list.includes(t);

/**
 * Text in a released result that is not redacted: the student's own (their output, their concern messages) and,
 * Round 12D #4, the faculty's own words (note to the student, notes on a skill, replies to review requests, and
 * feedback points they wrote, which were guarded above only when they are the AI's). The faculty sees a warning
 * at preview and release when their words name a protected value.
 */
const STUDENT_OWN = new Set(['got_preview', 'got_rows', 'message', 'note_to_student', 'faculty_note', 'faculty_reply', 'strengths', 'improvements']);

/** My released results, newest first (the Results page). */
studentRouter.get('/student/results', async (req, res) => {
  const { rows } = await pool.query(
    `select s.id as submission_id, a.id as assignment_id, a.title, a.submission_type, c.name as cohort_name,
            e.total_final::float as total, coalesce((e.final_result->>'max_total')::float, a.total_marks::float) as max_total,
            e.penalty_applied::float as penalty_applied, e.released_at
       from public.submissions s
       join public.assignments a on a.id = s.assignment_id
       join public.evaluations e on e.submission_id = s.id
       left join public.cohorts c on c.id = s.cohort_id
      where s.student_id = $1 and s.status = 'released' and e.released_at is not null
      order by e.released_at desc`,
    [req.user!.id],
  );
  res.json({ results: rows });
});
