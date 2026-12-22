import { DATASET_SHEETS, sheetWarnings } from '../assignments/sheets.js';
import { hintProblems } from '../assignments/hints.js';
import { categoryFor } from '../lib/categories.js';
import { hideTest } from '../lib/testData.js';
import { FAILED_STATUSES, WAITING_STATUSES, reviewState, sqlList } from '../lib/status.js';

const WAITING_SQL = sqlList(WAITING_STATUSES);
const FAILED_SQL = sqlList(FAILED_STATUSES);
import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { pool } from '../lib/db.js';
import { HttpError, requireAuth, requireRole } from '../middleware/auth.js';
import { getVisibleCohortIds } from '../middleware/roles.js';
import { isEligible, overdueResults, perAssignment, uniquePairs } from '../lib/metrics.js';
import { workPairs } from '../lib/reports.js';
import { queueBucket } from './review.js';
import { DOMAINS, SUBMISSION_TYPES, answerLeaks, draftDocSchema, draftProblems, rubricTotal, schemaProblems, sqlCheckRows, type DraftDoc } from '../assignments/draft.js';
import { TEMPLATES, findTemplate } from '../assignments/templates.js';
import { convertDocument, generateDraft } from '../assignments/generate.js';
import { checkReferenceQueries, type SqlCheck } from '../assignments/sqlcheck.js';
import { MAX_SOURCE_BYTES, SOURCE_MIME, readSourceDoc } from '../assignments/sourceDoc.js';
import { removeSources, signedSourceUrl, uploadSource } from '../lib/storage.js';
import {
  MENTIONS_DATA, computeChecks, datasetBytes, datasetMeta, datasetMime, datasetName, needsDataset, readTable, removeDataset, storeAiDataset, tableFile,
  type AiDataset, type DatasetMeta,
} from '../assignments/dataset.js';

const SAMPLES_DIR = new URL('../../../samples/', import.meta.url);

export const facultyRouter = Router();
facultyRouter.use('/faculty', requireAuth, requireRole('faculty'));

/** Validate or throw a readable 400. withPath prefixes the field (useful for the big draft object). */
function parse<T extends z.ZodType>(schema: T, data: unknown, withPath = false): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const issue = r.error.issues[0];
    const where = withPath && issue.path.length ? `${issue.path.join('.')}: ` : '';
    throw new HttpError(400, `${where}${issue.message}`);
  }
  return r.data;
}

const generateInput = z.object({
  prompt: z.string().trim().min(15, 'Describe the assignment in at least 15 characters.').max(3000, 'Keep the description under 3,000 characters.'),
  submission_type: z.enum(SUBMISSION_TYPES),
  total_marks: z.number().int('Total marks must be a whole number.').min(1).max(200, 'Total marks can be at most 200.'),
  domain: z.enum(DOMAINS),
});

const createInput = z.discriminatedUnion('source', [
  generateInput.extend({ source: z.literal('prompt') }),
  z.object({ source: z.literal('template'), template_id: z.string() }),
]);

/** Form fields sent with an uploaded document (multipart, so everything arrives as text). */
const uploadInput = z.object({
  submission_type: z.enum(SUBMISSION_TYPES, { message: 'Pick a submission type.' }),
  total_marks: z.coerce
    .number({ message: 'Set the total marks.' })
    .int('Total marks must be a whole number.')
    .min(1, 'Set the total marks.')
    .max(200, 'Total marks can be at most 200.'),
  domain: z.enum(DOMAINS, { message: 'Pick a domain.' }),
  instruction: z
    .string()
    .trim()
    .max(1000, 'Keep the extra instruction under 1,000 characters.')
    .optional()
    .transform((v) => v || undefined),
  /** Replace this existing draft instead of creating a new one. */
  replace_id: z.string().uuid().optional(),
  /** Round 3 P0: "1" when the faculty typed the total (not the form default). */
  total_marks_explicit: z.enum(['0', '1']).optional(),
});

const receiveFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_SOURCE_BYTES, files: 1, fields: 10, fieldSize: 8 * 1024 },
}).single('file');

/** Runs multer and turns its errors into friendly HTTP errors. */
function readUpload(req: Request, res: Response): Promise<void> {
  return new Promise((resolve, reject) =>
    receiveFile(req, res, (err: unknown) => {
      if (!err) return resolve();
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') return reject(new HttpError(413, 'The file is larger than 10 MB. Compress it or upload only the assignment pages.'));
        if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') return reject(new HttpError(400, 'Upload one file at a time.'));
        return reject(new HttpError(400, "Couldn't read the upload. Try again."));
      }
      reject(err);
    }),
  );
}

interface SourceFile {
  path: string;
  name: string;
  mime: string;
  size: number;
  pages?: number;
}

const LATE_POLICIES = {
  none: { late_policy: 'allow', pct: 0 },
  penalty: { late_policy: 'allow', pct: 10 },
  hard: { late_policy: 'hard', pct: 0 },
} as const;

const publishInput = z.object({
  cohort_ids: z.array(z.string().uuid()).min(1, 'Pick at least one cohort.'),
  deadline: z.string().datetime({ offset: true, message: 'Pick a deadline.' }),
  late_policy: z.enum(['none', 'penalty', 'hard']),
  /** GitHub only: a missing deployed URL is flagged for faculty. Off: it is only a suggestion. */
  deployment_required: z.boolean().optional().default(false),
});

const isUuid = (id: string) => z.string().uuid().safeParse(id).success;

/** The caller's own assignment (any status). Co-faculty can read but not change. */
async function loadOwn(req: Request, id: string) {
  if (!isUuid(id)) throw new HttpError(404, "This assignment isn't available, or you don't have access.");
  const { rows } = await pool.query(`select * from public.assignments where id = $1 and created_by = $2`, [id, req.user!.id]);
  if (rows.length === 0) throw new HttpError(404, "This assignment isn't available, or you don't have access.");
  return rows[0];
}

/** Self-check for SQL drafts: run every reference query on the sample database. */
async function sqlCheckFor(draft: DraftDoc): Promise<SqlCheck | undefined> {
  if (draft.submission_type !== 'sql') return undefined;
  const { check } = await checkReferenceQueries(draft.sql_schema, draft.sql_seed, draft.questions.map((q) => q.reference_query));
  return check;
}

async function insertDraft(
  req: Request,
  draft: DraftDoc,
  source: 'prompt' | 'template' | 'upload',
  aiMeta?: unknown,
  sourceFile?: SourceFile,
) {
  const sqlCheck = await sqlCheckFor(draft);
  const { rows } = await pool.query(
    `insert into public.assignments
       (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks, type_config, is_demo)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
    [
      req.user!.id,
      draft.title || 'Untitled assignment',
      draft.problem_statement,
      draft.domain,
      draft.submission_type,
      source,
      draft,
      draft.total_marks,
      { ...(aiMeta ? { ai: aiMeta } : {}), ...(sqlCheck ? { sql_check: sqlCheck } : {}), ...(sourceFile ? { source_file: sourceFile } : {}) },
      req.user!.is_demo,
    ],
  );
  return { id: rows[0].id as string, sqlCheck };
}

/** An assignment the caller may read: their own, or a published one in a cohort they teach. */
async function loadVisible(req: Request, id: string) {
  if (!isUuid(id)) throw new HttpError(404, "This assignment isn't available, or you don't have access.");
  const cohortIds = await getVisibleCohortIds(req.user!);
  const { rows } = await pool.query(
    `select a.id, a.status, a.draft, a.updated_at, a.published_at, a.deadline, a.late_policy,
            a.late_penalty_pct_per_day::float as late_penalty_pct_per_day, a.type_config, (a.created_by = $2) as mine,
            coalesce(nullif(a.grader_notes, ''), a.draft->>'grader_notes', '') as grader_notes,
            coalesce((select array_agg(ac.cohort_id) from public.assignment_cohorts ac where ac.assignment_id = a.id), '{}') as cohort_ids
       from public.assignments a
      where a.id = $1${hideTest('a')}
        and (a.created_by = $2 or (a.status = 'published' and exists (
              select 1 from public.assignment_cohorts ac where ac.assignment_id = a.id and ac.cohort_id = any($3))))`,
    [id, req.user!.id, cohortIds],
  );
  if (rows.length === 0) throw new HttpError(404, "This assignment isn't available, or you don't have access.");
  return rows[0];
}

const sourcePath = (a: { type_config?: { source_file?: SourceFile } | null }) => a.type_config?.source_file?.path;

/** Audit P0-5: code builds the AI's dataset file and computes the value checks from its rows. */
async function attachAiDataset(ownerId: string, draft: DraftDoc, dataset: AiDataset): Promise<void> {
  try {
    const r = await storeAiDataset(ownerId, draft.submission_type, dataset, draft.questions.map((q) => q.prompt));
    if (!r) return;
    draft.dataset = r.meta;
    if (draft.submission_type !== 'notebook' && r.checks.length) draft.value_checks = r.checks;
  } catch (e) {
    // The draft still opens; the editor warns that no dataset is attached and faculty can add their own.
    console.error('[dataset]', (e as Error).message);
  }
}

const templateMeta = new Map<string, DatasetMeta>();
/** A template's built-in dataset (samples/), with its preview. */
async function templateDataset(file: string): Promise<DatasetMeta | undefined> {
  if (templateMeta.has(file)) return templateMeta.get(file);
  try {
    const buf = await datasetBytes({ name: file }, SAMPLES_DIR);
    const meta = datasetMeta(await readTable(buf, file), file, 'template');
    templateMeta.set(file, meta);
    return meta;
  } catch (e) {
    console.error('[dataset]', (e as Error).message);
    return undefined;
  }
}

/** Prefix of the editor's "no dataset" warning (the client shows it amber and lets publish go ahead). */
const NO_DATASET = 'No dataset attached:';

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------
facultyRouter.get('/faculty/templates', (_req, res) => {
  res.json(
    TEMPLATES.filter((t) => !t.hidden).map((t) => ({
      id: t.id,
      name: t.name,
      summary: t.summary,
      domain: t.draft.domain,
      submission_type: t.draft.submission_type,
      total_marks: t.draft.total_marks,
    })),
  );
});

/** My cohorts with student ids, so the publish button can count distinct students. */
facultyRouter.get('/faculty/cohorts', async (req, res) => {
  const ids = await getVisibleCohortIds(req.user!);
  const { rows } = await pool.query(
    `select c.id, c.name, c.domain,
            coalesce(array_agg(s.student_id) filter (where s.student_id is not null), '{}') as student_ids
       from public.cohorts c
       -- Round 14 B3: only active students count ("Publish to N students" = who gets it; the toast counts the same).
       left join public.cohort_students s on s.cohort_id = c.id and s.removed_at is null
             and exists (select 1 from public.profiles sp where sp.id = s.student_id and sp.deactivated_at is null)
      where c.id = any($1)
      group by c.id order by c.start_date nulls last, c.name`,
    [ids],
  );
  res.json(rows);
});

// ---------------------------------------------------------------------------
// Assignments
// ---------------------------------------------------------------------------
facultyRouter.get('/faculty/assignments', async (req, res) => {
  const cohortIds = await getVisibleCohortIds(req.user!);
  const { rows } = await pool.query(
    `select a.id, a.title, a.domain, a.submission_type, a.status, a.deadline, a.published_at, a.updated_at,
            a.total_marks::float as total_marks, a.late_policy, a.late_penalty_pct_per_day::float as late_penalty_pct_per_day,
            a.concern_window_days, (a.created_by = $1) as mine,
            coalesce((select json_agg(json_build_object('id', c.id, 'name', c.name) order by c.name)
                        from public.assignment_cohorts ac join public.cohorts c on c.id = ac.cohort_id
                       where ac.assignment_id = a.id), '[]') as cohorts,
            (select count(distinct cs.student_id) from public.assignment_cohorts ac
               join public.cohort_students cs on cs.cohort_id = ac.cohort_id and cs.removed_at is null
              where ac.assignment_id = a.id)::int as students,
            (select count(*) from public.submissions s where s.assignment_id = a.id and s.is_latest)::int as submitted,
            -- Review work in my cohorts: waiting for a person, AI drafts ready, and how many of those are flagged or low confidence.
            -- Round 7: a review already done and scheduled to release (release_at set) is not waiting for anyone.
            (select count(*) from public.submissions s where s.assignment_id = a.id and s.is_latest and s.cohort_id = any($2)
                and s.status in (${WAITING_SQL})
                and not exists (select 1 from public.evaluations se where se.submission_id = s.id and se.release_at is not null and se.released_at is null))::int as to_review,
            (select count(*) from public.submissions s where s.assignment_id = a.id and s.is_latest and s.cohort_id = any($2)
                and s.status = 'ai_draft_ready' and not exists (select 1 from public.evaluations se where se.submission_id = s.id and se.release_at is not null and se.released_at is null))::int as drafts_ready,
            (select count(*) from public.submissions s where s.assignment_id = a.id and s.is_latest and s.cohort_id = any($2)
                and s.status in (${FAILED_SQL}) and not exists (select 1 from public.evaluations se where se.submission_id = s.id and se.release_at is not null and se.released_at is null))::int as manual_review,
            (select count(*) from public.submissions s join public.evaluations e on e.submission_id = s.id
              where s.assignment_id = a.id and s.is_latest and s.cohort_id = any($2)
                and e.release_at is not null and e.released_at is null)::int as scheduled,
            (select min(e.release_at) from public.submissions s join public.evaluations e on e.submission_id = s.id
              where s.assignment_id = a.id and s.is_latest and s.cohort_id = any($2)
                and e.release_at is not null and e.released_at is null) as scheduled_at,
            (select count(*) from public.submissions s left join public.evaluations e on e.submission_id = s.id
              where s.assignment_id = a.id and s.is_latest and s.cohort_id = any($2)
                and s.status in (${WAITING_SQL})
                and e.release_at is null
                and (e.confidence = 'low' or jsonb_path_exists(coalesce(e.flags, '[]'::jsonb), '$[*] ? (@.type != "partial_match")') or s.status in (${FAILED_SQL})))::int as needs_attention
       from public.assignments a
      where (a.created_by = $1
         or (a.status = 'published' and exists (select 1 from public.assignment_cohorts ac
                                                where ac.assignment_id = a.id and ac.cohort_id = any($2))))${hideTest('a')}
      order by (a.status = 'draft') desc, a.deadline asc nulls last, a.updated_at desc`,
    [req.user!.id, cohortIds],
  );
  // Round 12B #2: "x of y submitted" counts eligible students only, in my batches, each student once: the same
  // rule (lib/metrics isEligible, uniquePairs) as the admin reports and batch progress. A student who joined after
  // the deadline is not expected; a submission from another faculty's batch is not counted here.
  const now = new Date();
  const pairs = await workPairs(cohortIds);
  const counts = new Map(perAssignment(pairs, now).map((c) => [c.assignment_id, c]));
  // Round 13 #16a: "Results overdue · N days", the admin reports' rule (lib/metrics overdueResults), in my batches.
  const overdue = new Map(overdueResults(pairs, now).map((o) => [o.assignment_id, o.days]));
  // Round 12B #3/#12: the review queue's two buckets per assignment, from the same rule (queueBucket = bulk release
  // eligibility), so Today, this list and the queue always show the same numbers. waiting = ready + closer_look.
  const buckets = await bucketCounts(rows.filter((r) => r.status === 'published').map((r) => r.id), cohortIds);
  for (const r of rows) {
    if (r.status !== 'published') continue;
    const c = counts.get(r.id);
    r.students = c?.eligible ?? 0;
    r.submitted = c?.submitted ?? 0;
    r.reviewed = c?.reviewed ?? 0;
    r.released = c?.released ?? 0;
    const b = buckets.get(r.id) ?? { ready: 0, closer_look: 0, waiting_review: 0, reviewed_unreleased: 0 };
    r.ready = b.ready;
    r.closer_look = b.closer_look;
    r.waiting = b.ready + b.closer_look;
    // Round 13.3: `waiting` (not released yet) = waiting_review (the admin's "Waiting for review") + reviewed_unreleased.
    r.waiting_review = b.waiting_review;
    r.reviewed_unreleased = b.reviewed_unreleased;
    r.overdue_days = overdue.get(r.id) ?? null;
  }
  res.json(rows);
});

/** Ready to release / Needs a closer look per assignment, in my batches (the review queue's own rows and rule). */
async function bucketCounts(assignmentIds: string[], cohortIds: string[]) {
  // Round 13.3: each bucket row is also split by the shared reviewState(): "waiting" is exactly what the admin reports
  // call "Waiting for review"; "reviewed" is reviewed by the faculty but not released or scheduled yet.
  const out = new Map<string, { ready: number; closer_look: number; waiting_review: number; reviewed_unreleased: number }>();
  if (!assignmentIds.length) return out;
  const { rows } = await pool.query(
    `select s.assignment_id, s.status, e.confidence, e.flags, (e.ai_result is not null) as has_ai,
            (e.release_at is not null and e.released_at is null) as scheduled
       from public.submissions s
       left join public.evaluations e on e.submission_id = s.id
      where s.assignment_id = any($1) and s.is_latest and s.cohort_id = any($2) and s.status in (${WAITING_SQL}, 'reviewed')`,
    [assignmentIds, cohortIds],
  );
  for (const r of rows) {
    const b = queueBucket(r);
    if (!b) continue;
    const c = out.get(r.assignment_id) ?? { ready: 0, closer_look: 0, waiting_review: 0, reviewed_unreleased: 0 };
    c[b]++;
    const st = reviewState(r.status, r.scheduled ? 'scheduled' : null);
    if (st === 'waiting') c.waiting_review++;
    else if (st === 'reviewed') c.reviewed_unreleased++;
    out.set(r.assignment_id, c);
  }
  return out;
}

/** Create a draft from a prompt (AI) or a template. */
facultyRouter.post('/faculty/assignments/drafts', async (req, res) => {
  const body = parse(createInput, req.body);
  if (body.source === 'template') {
    const t = findTemplate(body.template_id);
    if (!t || t.hidden) throw new HttpError(400, 'That template does not exist.');
    const draft: DraftDoc = { ...structuredClone(t.draft), origin: { source: 'template', template_id: t.id } };
    if (t.dataset) draft.dataset = await templateDataset(t.dataset);
    const { id } = await insertDraft(req, draft, 'template');
    return res.status(201).json({ id });
  }
  const { draft, meta, dataset } = await generateDraft(body);
  await attachAiDataset(req.user!.id, draft, dataset);
  const { id } = await insertDraft(req, draft, 'prompt', meta);
  res.status(201).json({ id, ai: meta });
});

/**
 * Create a draft from an uploaded PDF or DOCX ("convert this document").
 * Order matters: check the file, convert it with the AI, and only then store the file and the draft,
 * so a failure at any step saves nothing.
 */
facultyRouter.post('/faculty/assignments/upload', async (req, res) => {
  await readUpload(req, res);
  if (!req.file) throw new HttpError(400, 'Choose a PDF or Word (.docx) file to upload.');
  const body = parse(uploadInput, req.body);
  const existing = body.replace_id ? await loadOwn(req, body.replace_id) : undefined;
  if (existing && existing.status !== 'draft') throw new HttpError(409, 'This assignment is published, so it can no longer be edited.');

  const doc = await readSourceDoc(req.file);
  const { draft, meta, dataset } = await convertDocument({
    doc,
    submission_type: body.submission_type,
    total_marks: body.total_marks,
    total_marks_explicit: body.total_marks_explicit === '1',
    domain: body.domain,
    instruction: body.instruction,
  });

  const path = `${req.user!.id}/${randomUUID()}.${doc.kind}`;
  try {
    await uploadSource(path, doc.buffer, SOURCE_MIME[doc.kind]);
  } catch (e) {
    console.error('[upload]', (e as Error).message);
    throw new HttpError(502, "Couldn't store the file, so nothing was saved. Try again.");
  }
  await attachAiDataset(req.user!.id, draft, dataset);
  const sourceFile: SourceFile = { path, name: doc.name, mime: SOURCE_MIME[doc.kind], size: doc.size, ...(doc.pages ? { pages: doc.pages } : {}) };

  try {
    if (existing) {
      const sqlCheck = await sqlCheckFor(draft);
      const upd = await pool.query(
        `update public.assignments
            set draft = $2, title = $3, problem_statement = $4, domain = $5, submission_type = $6, total_marks = $7,
                source = 'upload', type_config = $8, updated_at = now()
          where id = $1 and status = 'draft'`,
        [existing.id, draft, draft.title, draft.problem_statement, draft.domain, draft.submission_type, draft.total_marks,
          { ai: meta, ...(sqlCheck ? { sql_check: sqlCheck } : {}), source_file: sourceFile }],
      );
      if (upd.rowCount === 0) throw new HttpError(409, 'This assignment is published, so it can no longer be edited.');
      const old = sourcePath(existing);
      if (old) await removeSources([old]);
      await removeDataset(existing.draft?.dataset);
      return res.json({ id: existing.id, ai: meta, sql_check: sqlCheck ?? null });
    }
    const { id, sqlCheck } = await insertDraft(req, draft, 'upload', meta, sourceFile);
    res.status(201).json({ id, ai: meta, sql_check: sqlCheck ?? null });
  } catch (e) {
    await removeSources([path]);
    await removeDataset(draft.dataset);
    throw e;
  }
});

/** "View original": a short-lived signed URL for the uploaded document. */
facultyRouter.get('/faculty/assignments/:id/source-url', async (req, res) => {
  const a = await loadVisible(req, req.params.id);
  const file = a.type_config?.source_file as SourceFile | undefined;
  if (!file) throw new HttpError(404, 'This assignment was not made from an uploaded file.');
  try {
    const { url, expires_in } = await signedSourceUrl(file.path);
    res.json({ url, expires_in, name: file.name });
  } catch (e) {
    console.error('[upload]', (e as Error).message);
    throw new HttpError(502, "Couldn't open the original file. Try again.");
  }
});

facultyRouter.get('/faculty/assignments/:id', async (req, res) => {
  const a = await loadVisible(req, req.params.id);
  const file = a.type_config?.source_file as SourceFile | undefined;
  const { type_config: _tc, ...rest } = a;
  res.json({
    ...rest,
    type_config: a.type_config ? { ...a.type_config, source_file: undefined } : null,
    // The storage path stays on the server; the browser asks /source-url for a signed link.
    source_file: file ? { name: file.name, mime: file.mime, size: file.size, pages: file.pages ?? null } : null,
    ai: a.type_config?.ai ?? null,
    sql_check: a.type_config?.sql_check ?? null,
    problems: a.draft ? editorProblems(a.draft, a.type_config?.sql_check) : [],
  });
});

/** Per-student status for a published assignment: every enrolled student in my cohorts, latest submission if any. */
facultyRouter.get('/faculty/assignments/:id/submissions', async (req, res) => {
  const a = await loadVisible(req, req.params.id);
  const visible = await getVisibleCohortIds(req.user!);
  const cohorts = (a.cohort_ids as string[]).filter((c) => visible.includes(c));
  const { rows } = await pool.query(
    `select distinct on (p.id) p.id as student_id, p.name, p.email, c.id as cohort_id, c.name as cohort_name,
            s.id as submission_id, s.receipt_code, s.submitted_at, s.is_late, s.late_penalty_pct::float as late_penalty_pct,
            s.status, s.type, s.manual_review_reason, s.cohort_id as sub_cohort_id,
            (select count(*) from public.submissions h where h.assignment_id = $1 and h.student_id = p.id)::int as attempts,
            (select json_build_object('size_bytes', b.size_bytes, 'ms', b.ms) from public.evidence_bundles b where b.submission_id = s.id) as evidence,
            -- Round 12B #11: marks and the review state (the queue's own fields and bucket rule).
            e.total_ai::float as total_ai, e.total_final::float as total_final, e.reviewed_at, e.released_at, e.release_at,
            e.confidence, coalesce(e.flags, '[]'::jsonb) as flags, (e.ai_result is not null) as has_ai,
            coalesce(e.ai_result->'confidence_reasons', '[]'::jsonb) as confidence_reasons,
            -- Round 14.2 #6: the skills the AI was less sure about (the medium-confidence reason names them)
            (select coalesce(jsonb_agg(c->>'name'), '[]'::jsonb) from jsonb_array_elements(coalesce(e.ai_result->'criteria', '[]'::jsonb)) c where c->>'confidence' in ('medium', 'low')) as less_sure,
            (select json_build_object('at', i->>'at')
               from public.evidence_bundles ib, jsonb_array_elements(coalesce(ib.checks->'safety'->'injection', '[]'::jsonb)) i
              where ib.submission_id = s.id limit 1) as injection
       from public.cohort_students cs
       join public.profiles p on p.id = cs.student_id
       join public.cohorts c on c.id = cs.cohort_id
       left join public.submissions s on s.assignment_id = $1 and s.student_id = p.id and s.is_latest
       left join public.evaluations e on e.submission_id = s.id
      where cs.cohort_id = any($2) and (cs.removed_at is null or s.id is not null)
      order by p.id, c.name`,
    [a.id, cohorts],
  );
  // Round 12B #2: eligibility from the shared rule. A student who joined after the deadline is "Not assigned",
  // never "Missing", and is left out of the counts; a multi-batch student is one row, in the batch of their work
  // (or the batch that made them eligible).
  const now = new Date();
  const mine = (await workPairs(cohorts)).filter((p) => p.assignment_id === a.id);
  const pairs = uniquePairs(mine, now);
  const per = perAssignment(mine, now).find((x) => x.assignment_id === a.id);
  const byStudent = new Map(pairs.map((p) => [p.student_id, p]));
  const names = new Map(
    (await pool.query(`select id, name from public.cohorts where id = any($1)`, [cohorts])).rows.map((c) => [c.id as string, c.name as string]),
  );
  const students = rows.flatMap((r) => {
    const p = byStudent.get(r.student_id);
    const eligible = !!p && isEligible(p, now);
    const cohortId = (r.submission_id ? r.sub_cohort_id : null) ?? (eligible ? p!.cohort_id : r.cohort_id);
    const bucket = r.submission_id ? queueBucket({ ...r, scheduled: !!r.release_at && !r.released_at }) : null;
    const row = {
      ...r,
      flags: ((r.flags ?? []) as { type: string; detail: string }[]).slice(0, 3).map((f) => ({ type: f.type, detail: String(f.detail).slice(0, 200) })),
      cohort_id: cohortId,
      cohort_name: names.get(cohortId) ?? r.cohort_name,
      eligible,
      bucket,
      not_assigned_reason: null as string | null,
    };
    delete (row as { sub_cohort_id?: unknown }).sub_cohort_id;
    if (r.submission_id || eligible) return [row];
    // Not eligible and nothing submitted: shown only while they are in the batch now (a late joiner).
    if (!p || p.removed_at || p.deactivated_at) return [];
    return [{ ...row, not_assigned_reason: 'Joined the batch after the deadline' }];
  });
  students.sort(
    (x, y) =>
      Number(!x.eligible && !x.submission_id) - Number(!y.eligible && !y.submission_id) ||
      (x.submitted_at ? 0 : 1) - (y.submitted_at ? 0 : 1) ||
      String(y.submitted_at ?? '').localeCompare(String(x.submitted_at ?? '')) ||
      x.name.localeCompare(y.name),
  );
  const total = Number(a.draft?.total_marks);
  // Round 12B #11: the summary line from the shared helper (the same numbers as the assignments list and admin reports).
  const summary = {
    eligible: per?.eligible ?? 0,
    submitted: per?.submitted ?? 0,
    reviewed: per?.reviewed ?? 0,
    released: per?.released ?? 0,
    ready: students.filter((r) => r.bucket === 'ready').length,
    closer_look: students.filter((r) => r.bucket === 'closer_look').length,
  };
  res.json({ deadline: a.deadline, total_marks: Number.isFinite(total) && total > 0 ? total : null, concern_window_days: a.draft?.concern_window_days ?? null, summary, students });
});

/** Autosave. Lenient: the draft may be mid-edit; publish runs the strict checks. */
facultyRouter.put('/faculty/assignments/:id/draft', async (req, res) => {
  const a = await loadOwn(req, req.params.id);
  if (a.status !== 'draft') throw new HttpError(409, 'This assignment is published, so it can no longer be edited.');
  // Round 8: a draft over a limit is refused field by field, and the editor's checks list shows why.
  const bad = schemaProblems(req.body);
  if (bad.length) throw new HttpError(400, `Not saved. ${bad[0]}`, { problems: bad });
  const draft = draftDocSchema.parse(req.body);
  // origin is set by the server only. One exception (round 3 P0): the faculty settles a marks conflict by picking
  // one of the two totals; the editor then sends the origin without it.
  const stored = a.draft?.origin;
  const settled = stored?.marks_conflict && !draft.origin?.marks_conflict && [stored.marks_conflict.document, stored.marks_conflict.form].includes(draft.total_marks);
  draft.origin = settled ? { ...stored, marks_conflict: undefined } : stored;
  draft.dataset = a.draft?.dataset; // so is the dataset (its own upload route)
  const { rows } = await pool.query(
    `update public.assignments
        set draft = $2, title = $3, problem_statement = $4, domain = $5, submission_type = $6, total_marks = $7, updated_at = now()
      where id = $1 and status = 'draft' returning updated_at`,
    [a.id, draft, draft.title.trim() || 'Untitled assignment', draft.problem_statement, draft.domain, draft.submission_type, draft.total_marks],
  );
  if (rows.length === 0) throw new HttpError(409, 'This assignment is published, so it can no longer be edited.');
  res.json({ updated_at: rows[0].updated_at, problems: editorProblems(draft, a.type_config?.sql_check), rubric_total: rubricTotal(draft) });
});

/** Replace the draft with a new AI draft. */
facultyRouter.post('/faculty/assignments/:id/regenerate', async (req, res) => {
  const a = await loadOwn(req, req.params.id);
  if (a.status !== 'draft') throw new HttpError(409, 'This assignment is published, so it can no longer be edited.');
  const body = parse(generateInput, req.body);
  const { draft, meta, dataset } = await generateDraft(body);
  await attachAiDataset(req.user!.id, draft, dataset);
  const sqlCheck = await sqlCheckFor(draft);
  await pool.query(
    `update public.assignments
        set draft = $2, title = $3, problem_statement = $4, domain = $5, submission_type = $6, total_marks = $7,
            source = 'prompt', type_config = $8, updated_at = now()
      where id = $1 and status = 'draft'`,
    [a.id, draft, draft.title, draft.problem_statement, draft.domain, draft.submission_type, draft.total_marks, { ai: meta, ...(sqlCheck ? { sql_check: sqlCheck } : {}) }],
  );
  // The draft no longer comes from the uploaded file, so the file goes too.
  const old = sourcePath(a);
  if (old) await removeSources([old]);
  await removeDataset(a.draft?.dataset);
  res.json({ draft, ai: meta, sql_check: sqlCheck ?? null });
});

/** "Check queries": run every reference query of the saved draft on its sample database. */
facultyRouter.post('/faculty/assignments/:id/check-sql', async (req, res) => {
  const a = await loadOwn(req, req.params.id);
  if (a.status !== 'draft') throw new HttpError(409, 'This assignment is published, so it can no longer be edited.');
  const bad = schemaProblems(a.draft);
  if (bad.length) throw new HttpError(400, bad[0], { problems: bad });
  const draft = draftDocSchema.parse(a.draft);
  if (draft.submission_type !== 'sql') throw new HttpError(400, 'Only SQL assignments have reference queries to check.');
  const check = (await sqlCheckFor(draft))!;
  await pool.query(
    `update public.assignments set type_config = coalesce(type_config, '{}'::jsonb) || jsonb_build_object('sql_check', $2::jsonb) where id = $1`,
    [a.id, JSON.stringify(check)],
  );
  res.json({ ...check, problems: editorProblems(draft, check) });
});

/** The editor's list: rule problems, then answers the task text gives away (audit P0-2; these block publishing). */
function editorProblems(draft: DraftDoc, sqlCheck: unknown): string[] {
  // Round 3 P0: the document and the form disagree on the total; publish waits for the faculty's choice.
  const c = draft.origin?.marks_conflict;
  const conflict = c ? [`The document says ${c.document} marks, the form says ${c.form}. Pick one above before you publish.`] : [];
  const missing =
    needsDataset(draft.submission_type) && !draft.dataset && MENTIONS_DATA.test(`${draft.problem_statement}\n${draft.type_notes ?? ''}`)
      ? [`${NO_DATASET} the task talks about a dataset, but students have no file to download. Add one under Dataset.`]
      : [];
  // Round 8: the stored-draft limits too, so a green list means publish really works.
  // Round 14 A6: the task names a sheet the downloaded workbook doesn't have (a warning; publish goes ahead).
  const sheets =
    draft.submission_type === 'excel' && draft.dataset
      ? sheetWarnings([draft.problem_statement, draft.type_notes ?? '', ...draft.questions.map((q) => q.prompt)], DATASET_SHEETS)
      : [];
  missing.push(...sheets);
  const limits = schemaProblems(draft);
  if (limits.length) return [...conflict, ...limits, ...missing];
  try {
    return [...conflict, ...draftProblems(draft), ...answerLeaks(draft, sqlCheckRows(sqlCheck as never)), ...missing, ...hintProblems(draft)];
  } catch {
    return [...conflict, ...draftProblems(draft), ...missing, ...hintProblems(draft)];
  }
}

/** "Download": the draft's dataset file (faculty who can see the assignment). */
facultyRouter.get('/faculty/assignments/:id/dataset', async (req, res) => {
  const a = await loadVisible(req, req.params.id);
  const meta = a.draft?.dataset as DatasetMeta | undefined;
  if (!meta) throw new HttpError(404, 'This assignment has no dataset.');
  const buf = await datasetBytes(meta, SAMPLES_DIR).catch(() => {
    throw new HttpError(502, "Couldn't get the dataset. Try again.");
  });
  res.setHeader('Content-Type', datasetMime(meta.name));
  res.setHeader('Content-Disposition', `attachment; filename="${meta.name}"`);
  res.send(buf);
});

/** "Replace with my file": the faculty's .xlsx or .csv becomes the dataset; value checks are computed again from it. */
facultyRouter.post('/faculty/assignments/:id/dataset', async (req, res) => {
  const a = await loadOwn(req, req.params.id);
  if (a.status !== 'draft') throw new HttpError(409, 'This assignment is published, so it can no longer be edited.');
  await readUpload(req, res);
  if (!req.file) throw new HttpError(400, 'Choose an .xlsx or .csv file.');
  const original = req.file.originalname || 'dataset';
  if (!/\.(xlsx|csv)$/i.test(original)) throw new HttpError(400, 'Upload the dataset as .xlsx or .csv.');
  const bad = schemaProblems(a.draft);
  if (bad.length) throw new HttpError(400, bad[0], { problems: bad });
  const draft = draftDocSchema.parse(a.draft);
  if (!needsDataset(draft.submission_type)) throw new HttpError(400, 'Only Excel, dashboard and notebook assignments have a dataset.');
  let table;
  try {
    table = await readTable(req.file.buffer, original);
  } catch (e) {
    throw new HttpError(400, `Couldn't read that file: ${(e as Error).message}`);
  }
  if (table.rows.length === 0) throw new HttpError(400, 'The file has a header row but no data rows.');
  const ext = /\.csv$/i.test(original) ? '.csv' : '.xlsx';
  const name = datasetName(original, draft.submission_type).replace(/\.(csv|xlsx)$/, ext);
  const path = `${req.user!.id}/datasets/${randomUUID()}/${name}`;
  const file = await tableFile(table, name);
  try {
    await uploadSource(path, ext === '.csv' ? req.file.buffer : file.buffer, file.mime);
  } catch (e) {
    console.error('[dataset]', (e as Error).message);
    throw new HttpError(502, "Couldn't store the file, so nothing changed. Try again.");
  }
  const old = draft.dataset;
  const specs = old?.specs ?? [];
  draft.dataset = datasetMeta(table, name, 'faculty', path, specs);
  // Expected values come from the new file. Checks with no recipe (typed by faculty or from a template) stay; faculty review them.
  let recomputed = 0;
  if (draft.submission_type !== 'notebook' && specs.length) {
    const checks = computeChecks(table, specs, draft.questions.map((q) => q.prompt));
    recomputed = checks.length;
    const byLabel = new Map(checks.map((c) => [c.label, c]));
    const specLabels = new Set(specs.map((x) => x.label));
    draft.value_checks = [...(draft.value_checks ?? []).filter((v) => !specLabels.has(v.label)), ...byLabel.values()];
  }
  const { rows } = await pool.query(
    `update public.assignments set draft = $2, updated_at = now() where id = $1 and status = 'draft' returning updated_at`,
    [a.id, draft],
  );
  if (rows.length === 0) {
    await removeSources([path]);
    throw new HttpError(409, 'This assignment is published, so it can no longer be edited.');
  }
  await removeDataset(old);
  res.json({ draft, updated_at: rows[0].updated_at, recomputed, problems: editorProblems(draft, a.type_config?.sql_check) });
});

facultyRouter.delete('/faculty/assignments/:id', async (req, res) => {
  const a = await loadOwn(req, req.params.id);
  if (a.status !== 'draft') throw new HttpError(409, 'Published assignments cannot be deleted.');
  await pool.query(`delete from public.assignments where id = $1 and status = 'draft'`, [a.id]);
  const old = sourcePath(a);
  if (old) await removeSources([old]);
  await removeDataset(a.draft?.dataset);
  res.status(204).end();
});

/** Strict checks, then write the rubric/questions/cohorts rows and mark it published. */
facultyRouter.post('/faculty/assignments/:id/publish', async (req, res) => {
  const a = await loadOwn(req, req.params.id);
  // Audit P1-8: a second click (or a retry after a lost response) is not an error: it is already published.
  const alreadyPublished = async () => {
    const { rows } = await pool.query(
      `select count(distinct cs.student_id)::int as n from public.assignment_cohorts ac
         join public.cohort_students cs on cs.cohort_id = ac.cohort_id and cs.removed_at is null where ac.assignment_id = $1`,
      [a.id],
    );
    res.json({ id: a.id, students: rows[0].n, already_published: true });
  };
  if (a.status !== 'draft') return alreadyPublished();
  const body = parse(publishInput, req.body);

  // Round 8: never a generic "incomplete" again: every limit and rule is named, field by field (the editor points at it).
  const schemaBad = schemaProblems(a.draft);
  if (schemaBad.length) throw new HttpError(400, `Fix these before publishing: ${schemaBad.join(' ')}`, { problems: schemaBad });
  const draft = draftDocSchema.parse(a.draft);
  const problems = draftProblems(draft);
  // Round 3 P0: never publish while the document and the form disagree on the total.
  const mc = draft.origin?.marks_conflict;
  if (mc) problems.unshift(`The document says ${mc.document} marks, the form says ${mc.form}. Pick one in the editor.`);
  if (problems.length) throw new HttpError(400, `Fix these before publishing: ${problems.join(' ')}`, { problems });

  // Server-side scope check: only cohorts this faculty member teaches.
  const mine = new Set(await getVisibleCohortIds(req.user!));
  const cohortIds = [...new Set(body.cohort_ids)];
  if (cohortIds.some((c) => !mine.has(c))) throw new HttpError(403, 'You can only publish to batches you teach.');

  // SQL: run every reference query again; any failure blocks publishing. Outputs become the expected answers.
  let sqlRun: Awaited<ReturnType<typeof checkReferenceQueries>> | undefined;
  if (draft.submission_type === 'sql') {
    sqlRun = await checkReferenceQueries(draft.sql_schema, draft.sql_seed, draft.questions.map((q) => q.reference_query));
    const failed = sqlRun.check.results.findIndex((r) => r.status === 'error');
    if (failed !== -1) {
      const msg = `Q${failed + 1}'s reference query fails: ${sqlRun.check.results[failed].message} Fix it, then publish.`;
      throw new HttpError(400, msg, { problems: [msg] });
    }
  }

  // Audit P0-2: the task text may not give away a model answer (full outputs here, not only the first rows).
  const leaks = answerLeaks(draft, sqlRun?.outputs.map((o) => (o.ok ? o.rows : undefined)));
  if (leaks.length) throw new HttpError(400, `Fix these before publishing: ${leaks.join(' ')}`, { problems: leaks });

  const deadline = new Date(body.deadline);
  if (deadline.getTime() < Date.now() + 5 * 60_000) throw new HttpError(400, 'Pick a deadline at least a few minutes in the future.');
  const late = LATE_POLICIES[body.late_policy];

  const db = await pool.connect();
  try {
    await db.query('begin');
    const upd = await db.query(
      `update public.assignments
          set title = $2, problem_statement = $3, domain = $4, submission_type = $5, total_marks = $6,
              sql_schema = $7, sql_seed = $8, deadline = $9, late_policy = $10, late_penalty_pct_per_day = $11,
              type_config = coalesce(type_config, '{}'::jsonb) || $12::jsonb,
              grader_notes = $13,
              status = 'published', published_at = now(), updated_at = now()
        where id = $1 and status = 'draft'`,
      [
        a.id,
        draft.title.trim(),
        draft.problem_statement.trim(),
        draft.domain,
        draft.submission_type,
        draft.total_marks,
        draft.submission_type === 'sql' ? draft.sql_schema : null,
        draft.submission_type === 'sql' ? draft.sql_seed : null,
        deadline.toISOString(),
        late.late_policy,
        late.pct,
        JSON.stringify({
          ...(sqlRun ? { sql_check: sqlRun.check } : {}),
          type_notes: draft.type_notes,
          deployment_required: draft.submission_type === 'github' && body.deployment_required,
          value_checks: ['excel', 'dashboard'].includes(draft.submission_type) ? (draft.value_checks ?? []).filter((v) => v.label.trim() && v.expected.trim()) : [],
          // Non-SQL tasks live here; SQL questions go to sql_questions.
          questions: draft.submission_type === 'sql' ? [] : draft.questions.map((q, i) => ({ label: `Q${i + 1}`, prompt: q.prompt })),
        }),
        (draft.grader_notes ?? '').trim(),
      ],
    );
    if (upd.rowCount === 0) {
      // Another request published it while this one waited for the row lock (a double click).
      await db.query('rollback');
      return alreadyPublished();
    }

    for (const [i, c] of draft.rubric.entries()) {
      await db.query(
        `insert into public.rubric_criteria (assignment_id, name, description, max_marks, levels, position, category) values ($1, $2, $3, $4, $5, $6, $7)`,
        [a.id, c.name.trim(), c.description.trim(), c.max_marks, JSON.stringify(c.levels), i, categoryFor(c.name, c.description, c.category)],
      );
    }
    if (draft.submission_type === 'sql') {
      for (const [i, q] of draft.questions.entries()) {
        await db.query(
          `insert into public.sql_questions (assignment_id, label, prompt, reference_query, order_matters, position, expected_output)
           values ($1, $2, $3, $4, $5, $6, $7)`,
          [a.id, `Q${i + 1}`, q.prompt.trim(), q.reference_query.trim(), q.order_matters, i, JSON.stringify(expectedOutput(sqlRun!.outputs[i]))],
        );
      }
    }
    await db.query(`insert into public.assignment_cohorts (assignment_id, cohort_id) select $1, unnest($2::uuid[])`, [a.id, cohortIds]);
    const { rows: students } = await db.query(
      `select distinct cs.student_id from public.cohort_students cs join public.profiles p on p.id = cs.student_id
        where cs.cohort_id = any($1) and cs.removed_at is null and p.deactivated_at is null`,
      [cohortIds],
    );
    await db.query(
      `insert into public.notifications (user_id, type, title, link)
       select unnest($1::uuid[]), 'assignment_published', $2, $3`,
      [students.map((s) => s.student_id), `New assignment: ${draft.title.trim()}`, `/student/assignments/${a.id}`],
    );
    await db.query('commit');
    res.json({ id: a.id, students: students.length });
  } catch (e) {
    await db.query('rollback');
    throw e;
  } finally {
    db.release();
  }
});

function expectedOutput(r: Awaited<ReturnType<typeof checkReferenceQueries>>['outputs'][number]) {
  if (!r.ok) throw new HttpError(400, 'A reference query failed while publishing. Check the queries again.');
  return { columns: r.columns, rows: r.rows, row_count: r.rowCount };
}
