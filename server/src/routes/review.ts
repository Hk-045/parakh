import { Router, type Request } from 'express';
import { withTypedInFlag } from '../lib/typedIn.js';
import { hideTest } from '../lib/testData.js';
import { FAILED_STATUSES, REVIEWABLE_STATUSES, WAITING_STATUSES } from '../lib/status.js';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { pool } from '../lib/db.js';
import { HttpError, requireAuth, requireRole } from '../middleware/auth.js';
import { getVisibleCohortIds } from '../middleware/roles.js';
import { notify } from '../lib/notify.js';
import { env } from '../env.js';
import { formatIst } from '../lib/time.js';
import { assignmentTask, cohortAverage, protectSource, rubricLevels, studentResultView } from './student.js';
import { answerSecrets, facultyTextWarnings } from '../lib/answer-guard.js';
import { isSampleCriterion, presentUncheckedSamples, samplesWereUnchecked } from '../engines/evaluate/samples.js';
import { presentResultChecks } from '../lib/checkLabels.js';

/**
 * Faculty review workspace (Step 20): the queue for one assignment, everything needed to review one
 * submission, autosaved drafts, and saving a review. Marks, totals and the late penalty are computed here,
 * never trusted from the browser. Faculty see only submissions from cohorts they teach.
 */
export const reviewRouter = Router();
reviewRouter.use('/faculty/review', requireAuth, requireRole('faculty'));

const isUuid = (v: string) => z.string().uuid().safeParse(v).success;
const round2 = (n: number) => Math.round(n * 100) / 100;
/** Marks move in steps of 0.5, between 0 and the criterion's maximum. */
export const clampMarks = (v: number, max: number) => Math.min(Math.max(Math.round(v * 2) / 2, 0), max);

/** Statuses a review can be saved on. Released results are changed through Step 21's flow. */
const REVIEWABLE: readonly string[] = REVIEWABLE_STATUSES;
/** Still waiting for a person. */
const TO_REVIEW: readonly string[] = WAITING_STATUSES;
/** Shown in the queue (finished ones stay, at the bottom). */
const IN_QUEUE = [...TO_REVIEW, 'reviewed', 'released'];
/** Statuses a result can be released from (a manual review becomes 'reviewed' once marked). */
const RELEASABLE = ['ai_draft_ready', 'under_review', 'reviewed'];

const CONFIDENCE_RANK: Record<string, number> = { low: 1, medium: 2, high: 3 };

/** Queue order: flagged first, then low, medium, high confidence (manual review sits with low), then submit time. Done ones last. */
/**
 * "Partially matches the task" is a note, not an alarm: the work is marked normally with confidence capped
 * at medium, so it sorts and filters with its confidence instead of with the flagged work.
 */
export const blockingFlags = (flags: unknown[] | null) => ((flags ?? []) as { type?: string }[]).filter((f) => f?.type !== 'partial_match');

const STUDENT_FILE_PROBLEM = /\bfile is damaged\b|\bcouldn't be opened\b|\bcould not be opened\b/i;
export function queueRank(r: { status: string; confidence: string | null; flags: unknown[] | null; manual_review_reason?: string | null }): number {
  if (!TO_REVIEW.includes(r.status)) return 9;
  if (blockingFlags(r.flags).length) return 0;
  if (r.status === 'needs_manual_review' || r.status === 'manual_review') {
    // Round 14.2 #4c: a file the student must fix (damaged, can't be opened) waits at the end of "Needs a closer look";
    // a failure on our side stays near the top.
    return STUDENT_FILE_PROBLEM.test(r.manual_review_reason ?? '') ? 2.5 : 1;
  }
  return CONFIDENCE_RANK[r.confidence ?? 'low'] ?? 1;
}

/** An assignment the caller teaches (published, given to one of their cohorts). Returns my cohorts on it. */
async function assignmentForReview(req: Request, id: string) {
  if (!isUuid(id)) throw new HttpError(404, "This assignment isn't available, or you don't have access.");
  const mine = await getVisibleCohortIds(req.user!);
  const { rows } = await pool.query(
    `select a.id, a.title, a.submission_type, a.total_marks::float as total_marks, a.deadline, a.late_policy, a.concern_window_days,
            a.late_penalty_pct_per_day::float as late_penalty_pct_per_day,
            coalesce((select json_agg(json_build_object('id', c.id, 'name', c.name) order by c.name)
                        from public.assignment_cohorts ac join public.cohorts c on c.id = ac.cohort_id
                       where ac.assignment_id = a.id and ac.cohort_id = any($2)), '[]') as cohorts
       from public.assignments a
      where a.id = $1 and a.status = 'published'${hideTest('a')}
        and exists (select 1 from public.assignment_cohorts ac where ac.assignment_id = a.id and ac.cohort_id = any($2))`,
    [id, mine],
  );
  if (!rows.length) throw new HttpError(404, "This assignment isn't available, or you don't have access.");
  return { a: rows[0], cohortIds: (rows[0].cohorts as { id: string }[]).map((c) => c.id) };
}

/** A submission the caller may review: its cohort is one they teach. Same 404 for "missing" and "not yours". */
const SUB_FOR_REVIEW = `select s.id, s.assignment_id, s.student_id, s.cohort_id, s.type, s.status, s.is_latest, s.is_late,
            s.late_penalty_pct::float as late_penalty_pct, s.submitted_at, s.manual_review_reason, s.sql_answers, s.sample_outputs,
            s.github_url, s.deployed_url, s.commit_sha, s.file_paths, s.resubmit_requested_at, s.resubmit_reason,
            p.name as student_name, c.name as cohort_name, a.title as assignment_title, a.total_marks::float as total_marks,
            a.concern_window_days, a.deadline
       from public.submissions s
       join public.profiles p on p.id = s.student_id
       join public.assignments a on a.id = s.assignment_id
       left join public.cohorts c on c.id = s.cohort_id
      where s.id = $1`;

/**
 * Round 14 B4: a short label when the student was deactivated or left the batch after submitting. Display only:
 * the submission stays in the queue and review with the same counts and rules.
 */
const STUDENT_NOTE = `case
    when exists (select 1 from public.profiles np where np.id = s.student_id and np.deactivated_at is not null) then 'Inactive student'
    when s.cohort_id is not null and not exists (select 1 from public.cohort_students ncs where ncs.cohort_id = s.cohort_id and ncs.student_id = s.student_id and ncs.removed_at is null) then 'No longer in this batch'
  end`;

/**
 * Round 14.2 #1: SQL outputs that match but whose answers the AI found typed in get the hardcoded-output flag at read
 * time too (results stored before the rule), so the queue and bulk release treat them like any flagged draft.
 * The marks the flag reads are the faculty's when saved, else the AI's: a faculty member who gave credit clears it.
 */
const TYPED_COLS = `coalesce(e.final_result->'criteria', e.ai_result->'criteria') as typed_criteria, b.checks->'sql'->'results' as sql_results`;
function typedInShown(ai: any, final: any, checks: any) {
  if (!ai || !checks?.sql) return ai;
  return { ...ai, flags: withTypedInFlag(ai.flags, (final ?? ai).criteria, checks.sql.results) };
}
function withTypedIn(r: any): any {
  const { typed_criteria, sql_results, ...rest } = r;
  return { ...rest, flags: withTypedInFlag(r.flags, typed_criteria, sql_results) };
}

async function submissionForReview(req: Request, id: string) {
  if (!isUuid(id)) throw new HttpError(404, "This submission isn't available, or you don't have access.");
  const mine = await getVisibleCohortIds(req.user!);
  const { rows } = await pool.query(
    `${SUB_FOR_REVIEW}
        and (s.cohort_id = any($2)
             or (s.cohort_id is null and exists (select 1 from public.assignment_cohorts ac where ac.assignment_id = s.assignment_id and ac.cohort_id = any($2))))`,
    [id, mine],
  );
  if (!rows.length) throw new HttpError(404, "This submission isn't available, or you don't have access.");
  return rows[0];
}

async function rubricOf(assignmentId: string) {
  const { rows } = await pool.query(
    `select id, name, description, max_marks::float as max_marks, levels from public.rubric_criteria where assignment_id = $1 order by position, name`,
    [assignmentId],
  );
  return rows as { id: string; name: string; description: string; max_marks: number; levels: unknown }[];
}

/**
 * Round 12B #9: an earlier submission of the same student for the same assignment that a faculty member had
 * already reviewed. That review is never applied to the new submission; it is shown for reference.
 */
const EARLIER_REVIEW_WHERE = `select 1 from public.submissions ps join public.evaluations pe on pe.submission_id = ps.id
   where ps.assignment_id = s.assignment_id and ps.student_id = s.student_id and ps.id <> s.id
     and not ps.is_latest and ps.submitted_at < s.submitted_at and pe.reviewed_at is not null`;

async function earlierReview(s: { id: string; assignment_id: string; student_id: string; submitted_at: string }) {
  const { rows } = await pool.query(
    `select ps.id as submission_id, ps.submitted_at, pe.reviewed_at, rp.name as reviewed_by_name, pe.final_result
       from public.submissions ps
       join public.evaluations pe on pe.submission_id = ps.id
       left join public.profiles rp on rp.id = pe.reviewed_by
      where ps.assignment_id = $1 and ps.student_id = $2 and ps.id <> $3 and not ps.is_latest
        and ps.submitted_at < $4 and pe.reviewed_at is not null
      order by ps.submitted_at desc limit 1`,
    [s.assignment_id, s.student_id, s.id, s.submitted_at],
  );
  const r = rows[0];
  if (!r) return null;
  const f = r.final_result ?? {};
  const criteria = ((f.criteria ?? []) as { criterion_id: string; name?: string; marks: number | null; max_marks: number }[]).map((c) => ({
    criterion_id: c.criterion_id,
    marks: c.marks,
    max_marks: c.max_marks,
  }));
  return {
    submission_id: r.submission_id,
    submitted_at: r.submitted_at,
    reviewed_at: r.reviewed_at,
    reviewed_by_name: r.reviewed_by_name,
    total: typeof f.total_after_penalty === 'number' ? f.total_after_penalty : typeof f.total === 'number' ? f.total : null,
    max_total: typeof f.max_total === 'number' ? f.max_total : criteria.reduce((t, c) => t + Number(c.max_marks ?? 0), 0) || null,
    criteria,
    note_to_student: f.note_to_student || null,
  };
}

// ---------------------------------------------------------------------------
// Queue
// ---------------------------------------------------------------------------
reviewRouter.get('/faculty/review/assignments/:id/queue', async (req, res) => {
  const { a, cohortIds } = await assignmentForReview(req, String(req.params.id));
  const { rows } = await pool.query(
    `select s.id, s.status, s.submitted_at, s.is_late, s.late_penalty_pct::float as late_penalty_pct, s.manual_review_reason,
            p.name as student_name, c.name as cohort_name,
            e.confidence, e.flags, e.total_ai::float as total_ai, e.total_final::float as total_final, e.reviewed_at, e.released_at,
            e.release_at, (e.ai_result is not null) as has_ai, coalesce(e.ai_result->'confidence_reasons', '[]'::jsonb) as confidence_reasons,
            -- Round 14.2 #6: the skills the AI was less sure about (the medium-confidence reason names them)
            (select coalesce(jsonb_agg(c->>'name'), '[]'::jsonb) from jsonb_array_elements(coalesce(e.ai_result->'criteria', '[]'::jsonb)) c where c->>'confidence' in ('medium', 'low')) as less_sure,
            (select json_build_object('at', i->>'at', 'snippet', i->>'snippet')
               from jsonb_array_elements(coalesce(b.checks->'safety'->'injection', '[]'::jsonb)) i limit 1) as injection,
            exists (${EARLIER_REVIEW_WHERE}) as resubmitted_after_review, ${STUDENT_NOTE} as student_note, ${TYPED_COLS}
       from public.submissions s
       join public.profiles p on p.id = s.student_id
       left join public.cohorts c on c.id = s.cohort_id
       left join public.evaluations e on e.submission_id = s.id
       left join public.evidence_bundles b on b.submission_id = s.id
      where s.assignment_id = $1 and s.is_latest and s.status = any($2) and s.cohort_id = any($3)`,
    [a.id, IN_QUEUE, cohortIds],
  );
  const items = rows
    .map(withTypedIn)
    .map((r) => ({
      ...r,
      // Round 12B #3: the bucket comes from the bulk-release rule itself (full flag list, before the 3-flag cut below),
      // so "Ready to release" is exactly what a bulk release would send.
      bucket: queueBucket({ ...r, scheduled: !!r.release_at }),
      flags: ((r.flags ?? []) as { type: string; detail: string }[]).slice(0, 3).map((f) => ({ type: f.type, detail: String(f.detail).slice(0, 200) })),
      rank: queueRank(r),
    }))
    .sort((x, y) => x.rank - y.rank || new Date(x.submitted_at).getTime() - new Date(y.submitted_at).getTime());
  // Round 12B #12: "left" is what the default "To do" filter shows (both buckets): the same number Today shows.
  const left = items.filter((r) => r.bucket !== null).length;
  const buckets = {
    ready: items.filter((r) => r.bucket === 'ready').length,
    closer_look: items.filter((r) => r.bucket === 'closer_look').length,
  };
  res.json({ assignment: a, left, total: items.length, buckets, items });
});

// ---------------------------------------------------------------------------
// One submission: the work to view, the rubric, the AI draft and the saved review
// ---------------------------------------------------------------------------
type Bundle = Record<string, any>;

/** What the middle column shows. Values were masked at ingestion, so nothing secret is in here. */
function viewerOf(type: string, bundle: Bundle | null, s: { sql_answers?: unknown }) {
  if (!bundle) return { kind: 'none' as const };
  if (type === 'github' || type === 'code') {
    return {
      kind: 'files' as const,
      files: ((bundle.files ?? []) as { path: string; numbered: string; lines: number; truncated: boolean }[]).map((f) => ({ path: f.path, numbered: f.numbered, lines: f.lines, truncated: f.truncated })),
      sample_outputs: ((bundle.sample_outputs ?? []) as { input: string; output?: string }[]).map((x, i) => ({ sample: i + 1, input: x.input, output: x.output ?? null })),
    };
  }
  if (type === 'notebook') {
    return {
      kind: 'notebook' as const,
      cells: ((bundle.cells ?? []) as { index: number; type: string; execution_count: number | null; source: string; outputs: { kind: string; text: string }[]; error: { ename: string; evalue: string } | null }[])
        .filter((c) => c.type === 'code' || c.type === 'markdown')
        .map((c) => ({
          cell: c.index,
          type: c.type,
          execution_count: c.execution_count,
          source: c.type === 'code' ? c.source.split('\n').map((l) => l.replace(/^\s*\d+\| ?/, '')).join('\n') : c.source,
          outputs: (c.outputs ?? []).map((o) => ({ kind: o.kind, text: o.text })),
          error: c.error,
        })),
    };
  }
  if (type === 'sql') {
    const answers = (bundle.answers ?? s.sql_answers ?? []) as { label: string; prompt?: string; query: string }[];
    return { kind: 'sql' as const, questions: answers.map((x) => ({ label: x.label, prompt: x.prompt ?? '', query: x.query ?? '' })) };
  }
  if (type === 'excel') {
    return {
      kind: 'excel' as const,
      sheets: ((bundle.sheets ?? []) as { name: string; formulas: unknown[]; first_rows: unknown[]; text_cells?: unknown[] }[]).map((x) => ({
        name: x.name,
        formulas: x.formulas ?? [],
        first_rows: x.first_rows ?? [],
        text_cells: x.text_cells ?? [],
      })),
    };
  }
  if (type === 'dashboard') return { kind: 'pages' as const, insights: (bundle.insights_text as string | undefined) || null };
  return { kind: 'none' as const };
}

/** Round 12D #6: evidence that cites a check by name shows the name that agrees with the check's result. */
function shownResult<T>(result: T, checks: unknown): T {
  // Round 13.3: skills and requirements alike (one shared mapping).
  return presentResultChecks(result, checks);
}

reviewRouter.get('/faculty/review/:id', async (req, res) => {
  const s = await submissionForReview(req, String(req.params.id));
  // Rubric, evaluation and my autosaved draft in parallel: one wait instead of three.
  const [rubric, { rows }, draftQ] = await Promise.all([
    rubricOf(s.assignment_id),
    pool.query(
    `select e.id, e.ai_result, e.final_result, e.review_version, e.reviewed_at, rp.name as reviewed_by_name,
            e.released_at, e.concerns_close_at, lp.name as released_by_name, e.release_at,
            e.rereleased_at, up.name as rereleased_by_name,
            b.bundle, b.type as bundle_type, b.checks, ${STUDENT_NOTE} as student_note
       from public.submissions s
       left join public.evaluations e on e.submission_id = s.id
       left join public.profiles rp on rp.id = e.reviewed_by
       left join public.profiles lp on lp.id = e.released_by
       left join public.profiles up on up.id = e.rereleased_by
       left join public.evidence_bundles b on b.submission_id = s.id
      where s.id = $1`,
    [s.id],
    ),
    pool.query(`select draft, base_version, updated_at from public.review_drafts where submission_id = $1 and faculty_id = $2`, [s.id, req.user!.id]),
  ]);
  const earlier = await earlierReview(s as any);
  const r = rows[0];
  const draft = draftQ.rows[0];
  const { sql_answers: _sa, student_id: _st, file_paths, sample_outputs: _so, ...sub } = s;
  // The original work is always reachable (also with no AI draft): files by index (signed URL on click), or the repo + locked commit.
  sub.student_note = r.student_note ?? null;
  sub.files = ((file_paths ?? []) as { name: string; size: number; mime: string }[]).map((f, index) => ({ index, name: f.name, size: f.size, mime: f.mime }));
  res.json({
    submission: sub,
    rubric,
    max_total: rubric.reduce((t, c) => t + c.max_marks, 0),
    reviewable: REVIEWABLE.includes(s.status) && s.is_latest,
    review: r.id
      ? {
          evaluation_id: r.id,
          version: r.review_version,
          // Round 12D #5: samples without their PDF read the same in every stored result (words only).
          ai_result: typedInShown(shownResult(samplesWereUnchecked(r.ai_result) ? presentUncheckedSamples(r.ai_result, s.sample_outputs, isSampleCriterion) : r.ai_result, r.checks), r.final_result, r.checks),
          final_result: shownResult(r.final_result && samplesWereUnchecked(r.ai_result) ? presentUncheckedSamples(r.final_result, s.sample_outputs, isSampleCriterion, r.ai_result) : r.final_result, r.checks),
          reviewed_at: r.reviewed_at,
          reviewed_by_name: r.reviewed_by_name,
          released_at: r.released_at,
          released_by_name: r.released_by_name,
          rereleased_at: r.rereleased_at,
          rereleased_by_name: r.rereleased_by_name,
          concerns_close_at: r.concerns_close_at,
          release_at: r.release_at,
        }
      : { evaluation_id: null, version: 0, ai_result: null, final_result: null, reviewed_at: null, reviewed_by_name: null, released_at: null, released_by_name: null, rereleased_at: null, rereleased_by_name: null, concerns_close_at: null, release_at: null },
    releasable: s.is_latest && RELEASABLE.includes(s.status) && !!(r.final_result || r.ai_result),
    draft: draft ?? null,
    earlier_review: earlier,
    viewer: viewerOf(s.type, r.bundle, s),
  });
});

// ---------------------------------------------------------------------------
// Autosave (unsaved edits, per faculty member)
// ---------------------------------------------------------------------------
const draftInput = z.object({
  base_version: z.number().int().min(0),
  submission_id: z.string().uuid().optional(),
  criteria: z
    .array(z.object({ criterion_id: z.string().uuid(), marks: z.number().finite().nullable(), note: z.string().max(1000).default('') }))
    .max(50),
  note_to_student: z.string().max(2000).default(''),
  /** Faculty-edited "Done well" / "Improve next" (absent = keep the AI's lists) */
  strengths: z.array(z.string().trim().min(1).max(400)).max(8).optional(),
  improvements: z.array(z.string().trim().min(1).max(400)).max(8).optional(),
});

reviewRouter.put('/faculty/review/:id/draft', async (req, res) => {
  const s = await submissionForReview(req, String(req.params.id));
  const body = draftInput.safeParse(req.body);
  if (!body.success) throw new HttpError(400, 'The draft could not be saved.');
  sameSubmission(s, body.data.submission_id);
  const { rows } = await pool.query(
    `insert into public.review_drafts (submission_id, faculty_id, draft, base_version, updated_at) values ($1, $2, $3, $4, now())
     on conflict (submission_id, faculty_id) do update set draft = excluded.draft, base_version = excluded.base_version, updated_at = now()
     returning updated_at`,
    [
      s.id,
      req.user!.id,
      JSON.stringify({ criteria: body.data.criteria, note_to_student: body.data.note_to_student, strengths: body.data.strengths, improvements: body.data.improvements }),
      body.data.base_version,
    ],
  );
  res.json({ updated_at: rows[0].updated_at });
});

reviewRouter.delete('/faculty/review/:id/draft', async (req, res) => {
  const s = await submissionForReview(req, String(req.params.id));
  await pool.query(`delete from public.review_drafts where submission_id = $1 and faculty_id = $2`, [s.id, req.user!.id]);
  res.status(204).end();
});

// ---------------------------------------------------------------------------
// Save the review
// ---------------------------------------------------------------------------
const saveInput = z.object({
  version: z.number().int().min(0),
  /** Round 12B #1: the submission the faculty sees; a mismatch with the URL is refused, never saved to the wrong student */
  submission_id: z.string().uuid().optional(),
  criteria: z
    .array(z.object({ criterion_id: z.string().uuid(), marks: z.number({ message: 'Give marks for every skill.' }).finite(), note: z.string().trim().max(1000).default('') }))
    .min(1)
    .max(50),
  note_to_student: z.string().trim().max(2000, 'Keep the note to the student under 2,000 characters.').default(''),
  /** Faculty-edited "Done well" / "Improve next" (absent = keep the AI's lists) */
  strengths: z.array(z.string().trim().min(1).max(400)).max(8).optional(),
  improvements: z.array(z.string().trim().min(1).max(400)).max(8).optional(),
});

interface AiCriterion {
  criterion_id: string;
  marks: number;
  reason: string;
  lost_because?: string;
  evidence: unknown[];
  confidence?: string;
}
interface AiResult {
  criteria?: AiCriterion[];
  strengths?: string[];
  improvements?: string[];
}
type Rubric = Awaited<ReturnType<typeof rubricOf>>;

/**
 * The result a student will see: rubric order, marks clamped, total and late penalty computed here.
 * `given` is the faculty's marks and why-note per criterion (for a release without a review: the AI's marks).
 */
export function buildFinal(o: {
  rubric: Rubric;
  ai: AiResult | null;
  given: (criterionId: string) => { marks: number; note: string };
  noteToStudent: string;
  sub: { is_late: boolean; late_penalty_pct: number | null };
  reviewerId: string | null;
  /** The faculty's edited feedback; undefined keeps the AI's (the AI's original always stays in ai_result) */
  strengths?: string[];
  improvements?: string[];
}) {
  const aiBy = new Map((o.ai?.criteria ?? []).map((c) => [c.criterion_id, c]));
  const criteria = o.rubric.map((r) => {
    const g = o.given(r.id);
    const marks = clampMarks(g.marks, r.max_marks);
    const a = aiBy.get(r.id);
    return {
      criterion_id: r.id,
      name: r.name,
      marks,
      max_marks: r.max_marks,
      ai_marks: a ? a.marks : null,
      edited: a ? marks !== a.marks : false,
      reason: a?.reason ?? '',
      // The AI's "lost because" headline holds only for the AI's own marks; a changed mark has the faculty's note.
      lost_because: a && marks === a.marks && marks < r.max_marks ? (a.lost_because ?? '') : '',
      evidence: a?.evidence ?? [],
      faculty_note: g.note,
    };
  });
  const total = round2(criteria.reduce((t, c) => t + c.marks, 0));
  const maxTotal = round2(o.rubric.reduce((t, c) => t + c.max_marks, 0));
  const pct = o.sub.is_late ? Number(o.sub.late_penalty_pct ?? 0) : 0;
  const penalty = round2((total * pct) / 100);
  const after = round2(total - penalty);
  const finalResult = {
    source: o.ai ? 'ai_draft' : 'manual',
    criteria,
    total,
    max_total: maxTotal,
    penalty_pct: pct,
    penalty_applied: penalty,
    total_after_penalty: after,
    note_to_student: o.noteToStudent,
    strengths: o.strengths ?? o.ai?.strengths ?? [],
    improvements: o.improvements ?? o.ai?.improvements ?? [],
    feedback_edited: o.strengths !== undefined || o.improvements !== undefined,
    reviewed_by: o.reviewerId,
    reviewed_at: o.reviewerId ? new Date().toISOString() : null,
  };
  return { finalResult, criteria, total, penalty, after };
}

reviewRouter.put('/faculty/review/:id', async (req, res) => {
  const s = await submissionForReview(req, String(req.params.id));
  const parsed = saveInput.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const body = parsed.data;
  sameSubmission(s, body.submission_id);
  if (!s.is_latest) throw new HttpError(409, 'The student has submitted again. Open the latest submission instead.');
  if (s.status === 'released') throw new HttpError(409, 'This result is already released.');
  if (!REVIEWABLE.includes(s.status)) throw new HttpError(409, 'This submission is still being read or evaluated. Try again in a minute.');

  const rubric = await rubricOf(s.assignment_id);
  const given = new Map(body.criteria.map((c) => [c.criterion_id, c]));
  const missing = rubric.filter((c) => !given.has(c.id));
  if (missing.length) throw new HttpError(400, `Give marks for every skill: ${missing.map((c) => c.name).join(', ')}.`);
  if (body.criteria.some((c) => !rubric.some((r) => r.id === c.criterion_id))) throw new HttpError(400, 'A skill does not belong to this assignment. Reload and try again.');

  const db = await pool.connect();
  try {
    await db.query('begin');
    let ev = (await db.query(`select id, ai_result, final_result, review_version from public.evaluations where submission_id = $1 for update`, [s.id])).rows[0];
    if (!ev) {
      // Manual review: no AI draft. The review creates the evaluation row.
      if (body.version !== 0) throw new HttpError(409, 'Someone else saved a review of this submission a moment ago. Reload to see it.');
      ev = (
        await db.query(
          `insert into public.evaluations (submission_id, ai_result, review_version) values ($1, null, 0)
           on conflict (submission_id) do nothing returning id, ai_result, final_result, review_version`,
          [s.id],
        )
      ).rows[0];
      if (!ev) throw new HttpError(409, 'Someone else saved a review of this submission a moment ago. Reload to see it.');
    }
    if (ev.review_version !== body.version) {
      throw new HttpError(409, 'Someone else saved a review of this submission a moment ago. Reload to see their marks, then make your changes again.');
    }

    const ai = ev.ai_result as AiResult | null;
    const prevBy = new Map(((ev.final_result?.criteria ?? []) as { criterion_id: string; marks: number }[]).map((c) => [c.criterion_id, c.marks]));
    const { finalResult, criteria, penalty, after } = buildFinal({
      rubric,
      ai,
      given: (id) => given.get(id)!,
      noteToStudent: body.note_to_student,
      sub: s,
      reviewerId: req.user!.id,
      strengths: body.strengths,
      improvements: body.improvements,
    });

    // Audit log: one row per criterion whose marks moved (from the AI draft, or from the last saved review).
    let overrides = 0;
    if (ai) {
      for (const c of criteria) {
        const before = prevBy.has(c.criterion_id) ? prevBy.get(c.criterion_id)! : c.ai_marks!;
        if (c.marks === before) continue;
        await db.query(
          `insert into public.overrides (evaluation_id, faculty_id, criterion_id, ai_marks, final_marks, ai_reason, faculty_note) values ($1, $2, $3, $4, $5, $6, $7)`,
          [ev.id, req.user!.id, c.criterion_id, c.ai_marks, c.marks, c.reason, c.faculty_note || null],
        );
        overrides++;
      }
    }

    const upd = await db.query(
      `update public.evaluations
          set final_result = $2, total_final = $3, penalty_applied = $4, review_version = review_version + 1,
              reviewed_at = now(), reviewed_by = $5, updated_at = now()
        where id = $1 and review_version = $6
        returning review_version`,
      [ev.id, JSON.stringify(finalResult), after, penalty, req.user!.id, body.version],
    );
    if (!upd.rowCount) throw new HttpError(409, 'Someone else saved a review of this submission a moment ago. Reload to see their marks.');
    await db.query(`update public.submissions set status = 'reviewed' where id = $1`, [s.id]);
    await db.query(`delete from public.review_drafts where submission_id = $1 and faculty_id = $2`, [s.id, req.user!.id]);
    await db.query('commit');
    res.json({ version: upd.rows[0].review_version, status: 'reviewed', final_result: finalResult, overrides });
  } catch (e) {
    await db.query('rollback');
    throw e;
  } finally {
    db.release();
  }
});

// ---------------------------------------------------------------------------
// Release (Step 21): one submission, or many at once from the queue
// ---------------------------------------------------------------------------
type ReviewSub = Awaited<ReturnType<typeof submissionForReview>>;

/**
 * Releases one result inside the caller's transaction: the reviewed result, or the AI draft as it is when
 * nobody edited it. Starts the concern window, writes the "released" event and the student's notification.
 * After this, marks change through Edit marks + Re-release, or through a student concern (Step 23).
 */
/** The checks a release (now or scheduled) must pass, and the result that will go out. */
async function prepareRelease(db: PoolClient, s: ReviewSub, expectVersion?: number) {
  if (!s.is_latest) throw new HttpError(409, 'The student has submitted again. Open the latest submission instead.');
  const ev = (
    await db.query(`select id, ai_result, final_result, review_version, released_at from public.evaluations where submission_id = $1 for update`, [s.id])
  ).rows[0];
  if (ev?.released_at || s.status === 'released') throw new HttpError(409, 'This result is already released.');
  if (!RELEASABLE.includes(s.status) || !ev || (!ev.final_result && !ev.ai_result)) {
    throw new HttpError(409, 'Mark this submission before releasing it: there is no AI draft or saved review yet.');
  }
  if (expectVersion !== undefined && ev.review_version !== expectVersion) {
    throw new HttpError(409, 'Someone else saved a review of this submission a moment ago. Reload to see their marks before releasing.');
  }
  let final = ev.final_result;
  if (!final) {
    const rubric = await rubricOf(s.assignment_id);
    const ai = ev.ai_result as AiResult;
    const aiBy = new Map((ai.criteria ?? []).map((c) => [c.criterion_id, c]));
    const unmarked = rubric.filter((r) => !aiBy.has(r.id));
    if (unmarked.length) throw new HttpError(409, `The AI draft has no marks for ${unmarked.map((r) => r.name).join(', ')}. Review it before releasing.`);
    final = buildFinal({ rubric, ai, given: (id) => ({ marks: aiBy.get(id)!.marks, note: '' }), noteToStudent: '', sub: s, reviewerId: null }).finalResult;
  }
  return { ev, final };
}

async function releaseOne(db: PoolClient, s: ReviewSub, facultyId: string, expectVersion?: number) {
  const { ev, final } = await prepareRelease(db, s, expectVersion);
  const { rows } = await db.query(
    `update public.evaluations
        set final_result = $2, total_final = $3, penalty_applied = $4, released_at = now(), released_by = $5, release_at = null,
            concerns_close_at = now() + make_interval(days => $6), updated_at = now()
      where id = $1 and released_at is null
      returning released_at, concerns_close_at`,
    [ev.id, JSON.stringify(final), final.total_after_penalty, final.penalty_applied, facultyId, Number(s.concern_window_days ?? 7)],
  );
  if (!rows.length) throw new HttpError(409, 'This result is already released.');
  // Round 12B #9: only the latest submission is released. A resubmission that won the race rolls this back.
  const sub = await db.query(`update public.submissions set status = 'released' where id = $1 and is_latest returning id`, [s.id]);
  if (!sub.rowCount) throw new HttpError(409, 'The student has submitted again. Open the latest submission instead.');
  await db.query(`insert into public.evaluation_events (submission_id, stage, message, level) values ($1, 'released', $2, 'success')`, [
    s.id,
    'Result released. Open it to see your marks and feedback.',
  ]);
  await db.query(`insert into public.notifications (user_id, type, title, link) values ($1, 'result_released', $2, $3)`, [
    s.student_id,
    `Result released: ${s.assignment_title}`,
    `/student/submissions/${s.id}`,
  ]);
  await db.query(`delete from public.review_drafts where submission_id = $1`, [s.id]);
  return { released_at: rows[0].released_at, concerns_close_at: rows[0].concerns_close_at, total_final: final.total_after_penalty };
}

/**
 * "Release after the deadline" (audit P0-3b): the same checks as a release now, then the worker releases it at
 * the deadline (releaseDue). A deadline already passed releases now. The student sees only that the review is done.
 */
async function scheduleOne(db: PoolClient, s: ReviewSub, facultyId: string, expectVersion?: number) {
  if (new Date(s.deadline).getTime() <= Date.now()) return { ...(await releaseOne(db, s, facultyId, expectVersion)), scheduled: false };
  const { ev } = await prepareRelease(db, s, expectVersion);
  await db.query(`update public.evaluations set release_at = $2, release_scheduled_by = $3, updated_at = now() where id = $1`, [ev.id, s.deadline, facultyId]);
  await db.query(`insert into public.evaluation_events (submission_id, stage, message, level) values ($1, 'release_scheduled', $2, 'info')`, [
    s.id,
    `Your faculty has reviewed your work. Results come out after the deadline (${formatIst(s.deadline)}).`,
  ]);
  return { scheduled: true, release_at: new Date(s.deadline).toISOString() };
}

/** Releases every scheduled result whose time has come. Runs in the worker process every minute. */
export async function releaseDue(): Promise<number> {
  const { rows } = await pool.query(
    `select e.submission_id, e.release_scheduled_by from public.evaluations e
       where e.release_at is not null and e.release_at <= now() and e.released_at is null
       order by e.release_at limit 200`,
  );
  let n = 0;
  for (const r of rows) {
    try {
      const s = (await pool.query(SUB_FOR_REVIEW, [r.submission_id])).rows[0] as ReviewSub | undefined;
      if (!s) continue;
      await inTransaction((db) => releaseOne(db, s, r.release_scheduled_by));
      n++;
    } catch (e) {
      // e.g. the student submitted again: the schedule goes, and the faculty reviews the new submission.
      console.warn(`[release] scheduled ${r.submission_id}: ${(e as Error).message}`);
      await pool.query(`update public.evaluations set release_at = null where submission_id = $1 and released_at is null`, [r.submission_id]);
    }
  }
  if (n) console.log(`[release] released ${n} scheduled ${n === 1 ? 'result' : 'results'}`);
  return n;
}

async function inTransaction<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query('begin');
    const out = await fn(db);
    await db.query('commit');
    return out;
  } catch (e) {
    await db.query('rollback');
    throw e;
  } finally {
    db.release();
  }
}

const whenInput = z.enum(['now', 'after_deadline']).default('now');
const releaseInput = z.object({ version: z.number().int().min(0), when: whenInput, submission_id: z.string().uuid().optional() });

/**
 * Round 12B #1: the page sends the id of the submission it shows. If it is not the one in the URL, nothing is
 * saved or released (a stale page or a switched selection must never write another student's review).
 */
function sameSubmission(s: { id: string }, shown: string | undefined) {
  if (shown && shown !== s.id) throw new HttpError(409, 'This page was showing a different submission. Reload and try again.');
}

// ---------------------------------------------------------------------------
// Manual review: never a dead end. Read it again, or ask the student to submit again.
// ---------------------------------------------------------------------------
const MANUAL: readonly string[] = FAILED_STATUSES;

/** "Retry reading": queue the failed step again (reading if nothing was read, else the evaluation). */
reviewRouter.post('/faculty/review/:id/retry', async (req, res) => {
  const s = await submissionForReview(req, String(req.params.id));
  if (!s.is_latest) throw new HttpError(409, 'The student has submitted again. Open the latest submission instead.');
  if (!MANUAL.includes(s.status)) throw new HttpError(409, 'Only a submission that needs manual review can be read again.');
  const db = await pool.connect();
  try {
    await db.query('begin');
    const marked = (await db.query(`select 1 from public.evaluations where submission_id = $1 and final_result is not null`, [s.id])).rowCount;
    if (marked) throw new HttpError(409, 'You already saved marks for this submission, so it is not read again.');
    const read = (await db.query(`select 1 from public.evidence_bundles where submission_id = $1`, [s.id])).rowCount;
    const kind = read ? 'evaluate' : 'ingest';
    const upd = await db.query(
      `update public.submissions set status = $2, manual_review_reason = null where id = $1 and status = any($3) and is_latest`,
      [s.id, read ? 'ready_for_evaluation' : 'submitted', MANUAL],
    );
    if (!upd.rowCount) throw new HttpError(409, 'This submission changed a moment ago. Reload and try again.');
    await db.query(`insert into public.jobs (submission_id, kind, queue) values ($1, $2, $3)`, [s.id, kind, env.JOB_QUEUE]);
    await db.query(`insert into public.evaluation_events (submission_id, stage, message, level) values ($1, 'retry', $2, 'info')`, [
      s.id,
      read ? 'Your faculty asked for the evaluation to run again.' : 'Your faculty asked us to read your work again.',
    ]);
    await db.query('commit');
    res.json({ status: read ? 'ready_for_evaluation' : 'submitted', step: kind });
  } catch (e) {
    await db.query('rollback');
    throw e;
  } finally {
    db.release();
  }
});

const resubmitInput = z.object({ reason: z.string().trim().min(10, 'Tell the student what to fix (at least 10 characters).').max(500) });

/** "Request resubmission": the student gets a notification with the reason, and their own window opens (even after the deadline). */
reviewRouter.post('/faculty/review/:id/request-resubmission', async (req, res) => {
  const s = await submissionForReview(req, String(req.params.id));
  const body = resubmitInput.safeParse(req.body ?? {});
  if (!body.success) throw new HttpError(400, body.error.issues[0].message);
  if (!s.is_latest) throw new HttpError(409, 'The student has submitted again. Open the latest submission instead.');
  if (s.status === 'released') throw new HttpError(409, 'This result is already released. To change it, use Edit marks and Re-release.');
  const db = await pool.connect();
  try {
    await db.query('begin');
    await db.query(
      `update public.submissions set resubmit_requested_at = now(), resubmit_reason = $2, resubmit_requested_by = $3 where id = $1`,
      [s.id, body.data.reason, req.user!.id],
    );
    await db.query(`insert into public.evaluation_events (submission_id, stage, message, level) values ($1, 'resubmission_requested', $2, 'warning')`, [
      s.id,
      `Your faculty asked you to submit again: ${body.data.reason}`,
    ]);
    await notify(db, [s.student_id], 'resubmission_requested', `Submit again: ${s.assignment_title}`, `/student/assignments/${s.assignment_id}`);
    await db.query('commit');
    res.json({ requested: true });
  } catch (e) {
    await db.query('rollback');
    throw e;
  } finally {
    db.release();
  }
});

reviewRouter.post('/faculty/review/:id/release', async (req, res) => {
  const s = await submissionForReview(req, String(req.params.id));
  const body = releaseInput.safeParse(req.body ?? {});
  if (!body.success) throw new HttpError(400, 'Reload the page and try again.');
  sameSubmission(s, body.data.submission_id);
  if (body.data.when === 'after_deadline') {
    const out = await inTransaction((db) => scheduleOne(db, s, req.user!.id, body.data.version));
    res.json({ status: out.scheduled ? 'scheduled' : 'released', ...out });
    return;
  }
  const out = await inTransaction((db) => releaseOne(db, s, req.user!.id, body.data.version));
  res.json({ status: 'released', ...out });
});

/**
 * Round 3 P1-5: "Preview as student" shows what the student would see, through the same answer guard as the
 * student API: before the deadline no expected value reaches the preview either. Nothing is saved.
 */
const previewInput = saveInput.extend({
  criteria: z.array(z.object({ criterion_id: z.string().uuid(), marks: z.number().finite().nullable(), note: z.string().max(1000).default('') })).max(50),
});
reviewRouter.post('/faculty/review/:id/preview', async (req, res) => {
  const s = await submissionForReview(req, String(req.params.id));
  const parsed = previewInput.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const body = parsed.data;
  const rubric = await rubricOf(s.assignment_id);
  const given = new Map(body.criteria.map((c) => [c.criterion_id, c]));
  const { rows } = await pool.query(
    `select e.ai_result, e.badge, b.checks from public.submissions s
       left join public.evaluations e on e.submission_id = s.id
       left join public.evidence_bundles b on b.submission_id = s.id
      where s.id = $1`,
    [s.id],
  );
  const ai = (rows[0]?.ai_result ?? null) as (AiResult & { cross_check?: unknown }) | null;
  const { finalResult } = buildFinal({
    rubric,
    ai,
    given: (id) => ({ marks: given.get(id)?.marks ?? 0, note: given.get(id)?.note ?? '' }),
    noteToStudent: body.note_to_student,
    sub: s,
    reviewerId: null,
    strengths: body.strengths,
    improvements: body.improvements,
  });
  // Round 12B #4: the student's own result builder (routes/student.ts), fed the marks on the faculty's screen.
  // No concerns and no "Ask for review" (concerns_open false); the answer guard applies before the deadline.
  const me = (await pool.query(`select name from public.profiles where id = $1`, [req.user!.id])).rows[0];
  // Round 12D #4: the same protected answers as the student's page (preview == result), and a warning when the
  // faculty's own words (shown as written) name one of them before the deadline.
  const early = Date.now() <= new Date(s.deadline).getTime();
  const protect = early ? await protectSource(s.assignment_id, s.sql_answers) : undefined;
  const warnings = protect ? facultyTextWarnings(finalResult, ai, answerSecrets(rows[0]?.checks ?? {}, (ai as { cross_check?: unknown } | null)?.cross_check, protect)) : [];
  const result = studentResultView({
    e: {
      final_result: { ...finalResult, relevance: (ai as { relevance?: string } | null)?.relevance, relevance_note: (ai as { relevance_note?: string } | null)?.relevance_note },
      ai_result: ai,
      badge: rows[0]?.badge ?? 'ai_read',
      released_at: new Date().toISOString(),
      released_by_name: me?.name ?? null,
      rereleased_at: null,
      reviewed_at: new Date().toISOString(),
      concerns_close_at: null,
      total_final: finalResult.total_after_penalty,
      checks: rows[0]?.checks ?? {},
    },
    deadline: s.deadline,
    type: s.type,
    avg: await cohortAverage(s.assignment_id, s.cohort_id),
    concerns: [],
    replyHintText: null,
    open: false,
    protect,
    // Round 12D #15: the same rubric levels as the student's page (preview == result).
    rubric: await rubricLevels(s.assignment_id),
    samples: s.sample_outputs,
    task: await assignmentTask(s.assignment_id),
  });
  res.json({
    receipt: { id: s.id, deadline: s.deadline, sql_answers: s.sql_answers ?? null, type: s.type, title: s.assignment_title },
    result,
    protected_warnings: warnings,
    // Skills with no marks on the screen yet: shown as 0 in the preview, and said so.
    unmarked: rubric.filter((r) => given.get(r.id)?.marks === null || !given.has(r.id)).map((r) => r.name),
  });
});

/**
 * Round 3 P1-4: change a released result. The faculty opens it with "Edit marks", saves (a draft), then
 * re-releases explicitly. The student keeps the old result until then. Every moved mark goes to overrides;
 * the concern window is not restarted.
 */
reviewRouter.post('/faculty/review/:id/rerelease', async (req, res) => {
  const s = await submissionForReview(req, String(req.params.id));
  const parsed = saveInput.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const body = parsed.data;
  sameSubmission(s, body.submission_id);
  if (!s.is_latest) throw new HttpError(409, 'The student has submitted again. Open the latest submission instead.');
  if (s.status !== 'released') throw new HttpError(409, 'This result is not released yet. Use Release instead.');
  const rubric = await rubricOf(s.assignment_id);
  const given = new Map(body.criteria.map((c) => [c.criterion_id, c]));
  const missing = rubric.filter((c) => !given.has(c.id));
  if (missing.length) throw new HttpError(400, `Give marks for every skill: ${missing.map((c) => c.name).join(', ')}.`);
  const out = await inTransaction(async (db) => {
    const ev = (await db.query(`select id, ai_result, final_result, review_version from public.evaluations where submission_id = $1 for update`, [s.id])).rows[0];
    if (!ev) throw new HttpError(409, 'This result is not released yet. Use Release instead.');
    if (ev.review_version !== body.version) throw new HttpError(409, 'Someone else changed this result a moment ago. Reload to see it, then make your changes again.');
    const prevBy = new Map(((ev.final_result?.criteria ?? []) as { criterion_id: string; marks: number }[]).map((c) => [c.criterion_id, c.marks]));
    const { finalResult, criteria, penalty, after } = buildFinal({
      rubric,
      ai: ev.ai_result as AiResult | null,
      given: (id) => given.get(id)!,
      noteToStudent: body.note_to_student,
      sub: s,
      reviewerId: req.user!.id,
      strengths: body.strengths,
      improvements: body.improvements,
    });
    let changed = 0;
    for (const c of criteria) {
      const before = prevBy.get(c.criterion_id);
      if (before === undefined || c.marks === before) continue;
      await db.query(
        `insert into public.overrides (evaluation_id, faculty_id, criterion_id, ai_marks, final_marks, ai_reason, faculty_note) values ($1, $2, $3, $4, $5, $6, $7)`,
        [ev.id, req.user!.id, c.criterion_id, c.ai_marks, c.marks, c.reason, c.faculty_note || null],
      );
      changed++;
    }
    const upd = await db.query(
      `update public.evaluations
          set final_result = $2, total_final = $3, penalty_applied = $4, review_version = review_version + 1,
              reviewed_at = now(), reviewed_by = $5, rereleased_at = now(), rereleased_by = $5, updated_at = now()
        where id = $1 and review_version = $6
        returning review_version, released_at, rereleased_at`,
      [ev.id, JSON.stringify(finalResult), after, penalty, req.user!.id, body.version],
    );
    if (!upd.rowCount) throw new HttpError(409, 'Someone else changed this result a moment ago. Reload to see it.');
    await db.query(`insert into public.evaluation_events (submission_id, stage, message, level) values ($1, 'rereleased', $2, 'success')`, [
      s.id,
      'Marks updated by faculty. Open your result to see the new marks and feedback.',
    ]);
    await db.query(`insert into public.notifications (user_id, type, title, link) values ($1, 'result_released', $2, $3)`, [
      s.student_id,
      `Result updated: ${s.assignment_title}`,
      `/student/submissions/${s.id}`,
    ]);
    await db.query(`delete from public.review_drafts where submission_id = $1 and faculty_id = $2`, [s.id, req.user!.id]);
    return { version: upd.rows[0].review_version, released_at: upd.rows[0].released_at, rereleased_at: upd.rows[0].rereleased_at, total_final: after, overrides: changed };
  });
  res.json({ status: 'released', ...out });
});

/** Cancel a "release after the deadline". */
reviewRouter.delete('/faculty/review/:id/scheduled-release', async (req, res) => {
  const s = await submissionForReview(req, String(req.params.id));
  const { rowCount } = await pool.query(`update public.evaluations set release_at = null, release_scheduled_by = null where submission_id = $1 and released_at is null and release_at is not null`, [s.id]);
  if (!rowCount) throw new HttpError(409, 'Nothing is scheduled for this submission.');
  res.json({ status: 'cancelled' });
});

/** Why a submission is left out of a bulk release. */
export type SkipReason = 'off_topic' | 'flagged' | 'low' | 'medium' | 'not_reviewed' | 'manual' | 'not_ready';
export type BulkMode = 'high_confidence' | 'reviewed' | 'ready';
type BulkRow = { status: string; confidence: string | null; flags: unknown[] | null; has_ai: boolean; scheduled?: boolean };

/**
 * Bulk release rules. High confidence: an AI draft (reviewed or not) with high confidence and no flags;
 * flagged, low and medium are never released in bulk. Reviewed: every result a faculty member saved.
 * Off-topic work never goes out in bulk, in either mode.
 * Round 12B #3/#8 "ready": what either rule releases (one list, each submission once). Not a new rule: the
 * union of the two above. A submission neither rule releases is skipped for the high-confidence reason
 * (flagged / low / medium / manual / off-topic), which is why it needs a person.
 */
export function bulkDecision(r: BulkRow, mode: BulkMode): 'ok' | SkipReason | null {
  if (mode === 'ready') {
    const reviewed = bulkDecision(r, 'reviewed');
    if (reviewed === 'ok' || reviewed === null) return reviewed;
    return bulkDecision(r, 'high_confidence');
  }
  if (r.status === 'released') return null;
  // Already set to release after the deadline: not waiting for a bulk release (round 3 P3-23).
  if (r.scheduled) return null;
  // Off-topic work is released one by one only, even after a review (a faculty member opens it and decides).
  if (((r.flags ?? []) as { type?: string }[]).some((f) => f?.type === 'off_topic')) return 'off_topic';
  if (mode === 'reviewed') {
    if (r.status === 'reviewed') return 'ok';
    return TO_REVIEW.includes(r.status) ? 'not_reviewed' : 'not_ready';
  }
  if (r.status === 'needs_manual_review' || r.status === 'manual_review') return 'manual';
  if (!RELEASABLE.includes(r.status)) return 'not_ready';
  if (!r.has_ai) return 'manual';
  if (blockingFlags(r.flags).length) return 'flagged';
  if (r.confidence !== 'high') return r.confidence === 'medium' ? 'medium' : 'low';
  return 'ok';
}

/**
 * Round 12B #3: the faculty's two buckets. "ready" is exactly what a bulk release would send now; "closer_look" is
 * every other submission waiting for a person (flagged, low or medium confidence, partial match, off-topic, manual
 * review). Released, scheduled and still-processing work is in neither (null).
 */
export function queueBucket(r: BulkRow): 'ready' | 'closer_look' | null {
  const d = bulkDecision(r, 'ready');
  if (d === 'ok') return 'ready';
  if (d === null || d === 'not_ready') return null;
  return 'closer_look';
}

async function bulkPlan(req: Request, assignmentId: string, mode: BulkMode) {
  const { a, cohortIds } = await assignmentForReview(req, assignmentId);
  const { rows } = await pool.query(
    `select s.id, s.status, e.confidence, e.flags, (e.ai_result is not null) as has_ai, (e.release_at is not null) as scheduled,
            exists (select 1 from jsonb_array_elements(coalesce(b.checks->'safety'->'injection', '[]'::jsonb))) as injection, ${TYPED_COLS}
       from public.submissions s
       left join public.evaluations e on e.submission_id = s.id
       left join public.evidence_bundles b on b.submission_id = s.id
      where s.assignment_id = $1 and s.is_latest and s.cohort_id = any($2)`,
    [a.id, cohortIds],
  );
  const ids: string[] = [];
  const skipped: Record<SkipReason, number> = { off_topic: 0, flagged: 0, low: 0, medium: 0, not_reviewed: 0, manual: 0, not_ready: 0 };
  // Round 12C: the rows that need a person (the queue's "Needs a closer look" bucket), with exactly the fields the
  // queue's badge reads, so the confirm dialog names them with the queue's own labels (client: queueReason.ts).
  const behind: { status: string; confidence: string | null; flags: { type: string; detail: string }[]; injection: boolean }[] = [];
  for (const r of rows.map(withTypedIn)) {
    const d = bulkDecision(r, mode);
    if (d === 'ok') ids.push(r.id);
    else if (d) skipped[d]++;
    if (mode === 'ready' && queueBucket({ ...r }) === 'closer_look') {
      behind.push({
        status: r.status,
        confidence: r.confidence,
        flags: ((r.flags ?? []) as { type: string; detail: string }[]).slice(0, 3).map((f) => ({ type: f.type, detail: String(f.detail).slice(0, 200) })),
        injection: !!r.injection,
      });
    }
  }
  return { a, ids, skipped, behind };
}

const modeInput = z.enum(['high_confidence', 'reviewed', 'ready']);

reviewRouter.get('/faculty/review/assignments/:id/release', async (req, res) => {
  const mode = modeInput.safeParse(req.query.mode);
  if (!mode.success) throw new HttpError(400, 'Choose what to release.');
  const { a, ids, skipped, behind } = await bulkPlan(req, String(req.params.id), mode.data);
  // Round 12B #9: released now, before the deadline, these students lose their chance to resubmit.
  const beforeDeadline = !!a.deadline && Date.now() < new Date(a.deadline).getTime();
  res.json({ mode: mode.data, count: ids.length, ids, skipped, behind, closes_resubmission: beforeDeadline ? ids.length : 0 });
});

const bulkInput = z.object({ mode: modeInput, ids: z.array(z.string().uuid()).max(2000), when: whenInput });

reviewRouter.post('/faculty/review/assignments/:id/release', async (req, res) => {
  const body = bulkInput.safeParse(req.body ?? {});
  if (!body.success) throw new HttpError(400, 'Reload the page and try again.');
  // Only what the faculty member confirmed AND is still eligible now (a resubmission or a new flag drops out).
  const { ids, skipped } = await bulkPlan(req, String(req.params.id), body.data.mode);
  const confirmed = new Set(body.data.ids);
  const todo = ids.filter((id) => confirmed.has(id));
  let released = 0;
  const failed: string[] = [];
  for (const id of todo) {
    try {
      const s = await submissionForReview(req, id);
      await inTransaction<unknown>((db) => (body.data.when === 'after_deadline' ? scheduleOne(db, s, req.user!.id) : releaseOne(db, s, req.user!.id)));
      released++;
    } catch (e) {
      console.warn(`[release] ${id}: ${(e as Error).message}`);
      failed.push(id);
    }
  }
  res.json({ released, scheduled: body.data.when === 'after_deadline', failed: failed.length, changed_since_preview: body.data.ids.length - todo.length, skipped });
});
