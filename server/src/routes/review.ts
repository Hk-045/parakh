import { Router, type Request } from 'express';
import { z } from 'zod';
import { pool } from '../lib/db.js';
import { HttpError, requireAuth, requireRole } from '../middleware/auth.js';
import { getVisibleCohortIds } from '../middleware/roles.js';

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
const REVIEWABLE = ['ai_draft_ready', 'under_review', 'reviewed', 'needs_manual_review', 'manual_review'];
/** Still waiting for a person. */
const TO_REVIEW = ['ai_draft_ready', 'under_review', 'needs_manual_review', 'manual_review'];
/** Shown in the queue (finished ones stay, at the bottom). */
const IN_QUEUE = [...TO_REVIEW, 'reviewed', 'released'];

const CONFIDENCE_RANK: Record<string, number> = { low: 1, medium: 2, high: 3 };

/** Queue order: flagged first, then low, medium, high confidence (manual review sits with low), then submit time. Done ones last. */
export function queueRank(r: { status: string; confidence: string | null; flags: unknown[] | null }): number {
  if (!TO_REVIEW.includes(r.status)) return 9;
  if ((r.flags ?? []).length) return 0;
  if (r.status === 'needs_manual_review' || r.status === 'manual_review') return 1;
  return CONFIDENCE_RANK[r.confidence ?? 'low'] ?? 1;
}

/** An assignment the caller teaches (published, given to one of their cohorts). Returns my cohorts on it. */
async function assignmentForReview(req: Request, id: string) {
  if (!isUuid(id)) throw new HttpError(404, 'Assignment not found.');
  const mine = await getVisibleCohortIds(req.user!);
  const { rows } = await pool.query(
    `select a.id, a.title, a.submission_type, a.total_marks::float as total_marks, a.deadline, a.late_policy,
            a.late_penalty_pct_per_day::float as late_penalty_pct_per_day,
            coalesce((select json_agg(json_build_object('id', c.id, 'name', c.name) order by c.name)
                        from public.assignment_cohorts ac join public.cohorts c on c.id = ac.cohort_id
                       where ac.assignment_id = a.id and ac.cohort_id = any($2)), '[]') as cohorts
       from public.assignments a
      where a.id = $1 and a.status = 'published'
        and exists (select 1 from public.assignment_cohorts ac where ac.assignment_id = a.id and ac.cohort_id = any($2))`,
    [id, mine],
  );
  if (!rows.length) throw new HttpError(404, 'Assignment not found. It may have been removed by a demo reset.');
  return { a: rows[0], cohortIds: (rows[0].cohorts as { id: string }[]).map((c) => c.id) };
}

/** A submission the caller may review: its cohort is one they teach. Same 404 for "missing" and "not yours". */
async function submissionForReview(req: Request, id: string) {
  if (!isUuid(id)) throw new HttpError(404, 'Submission not found.');
  const mine = await getVisibleCohortIds(req.user!);
  const { rows } = await pool.query(
    `select s.id, s.assignment_id, s.student_id, s.cohort_id, s.type, s.status, s.is_latest, s.is_late,
            s.late_penalty_pct::float as late_penalty_pct, s.submitted_at, s.manual_review_reason, s.sql_answers,
            p.name as student_name, c.name as cohort_name, a.title as assignment_title, a.total_marks::float as total_marks
       from public.submissions s
       join public.profiles p on p.id = s.student_id
       join public.assignments a on a.id = s.assignment_id
       left join public.cohorts c on c.id = s.cohort_id
      where s.id = $1
        and (s.cohort_id = any($2)
             or (s.cohort_id is null and exists (select 1 from public.assignment_cohorts ac where ac.assignment_id = s.assignment_id and ac.cohort_id = any($2))))`,
    [id, mine],
  );
  if (!rows.length) throw new HttpError(404, 'Submission not found.');
  return rows[0];
}

async function rubricOf(assignmentId: string) {
  const { rows } = await pool.query(
    `select id, name, description, max_marks::float as max_marks, levels from public.rubric_criteria where assignment_id = $1 order by position, name`,
    [assignmentId],
  );
  return rows as { id: string; name: string; description: string; max_marks: number; levels: unknown }[];
}

// ---------------------------------------------------------------------------
// Queue
// ---------------------------------------------------------------------------
reviewRouter.get('/faculty/review/assignments/:id/queue', async (req, res) => {
  const { a, cohortIds } = await assignmentForReview(req, String(req.params.id));
  const { rows } = await pool.query(
    `select s.id, s.status, s.submitted_at, s.is_late, s.late_penalty_pct::float as late_penalty_pct, s.manual_review_reason,
            p.name as student_name, c.name as cohort_name,
            e.confidence, e.flags, e.total_ai::float as total_ai, e.total_final::float as total_final, e.reviewed_at,
            (e.ai_result is not null) as has_ai,
            (select json_build_object('at', i->>'at', 'snippet', i->>'snippet')
               from jsonb_array_elements(coalesce(b.checks->'safety'->'injection', '[]'::jsonb)) i limit 1) as injection
       from public.submissions s
       join public.profiles p on p.id = s.student_id
       left join public.cohorts c on c.id = s.cohort_id
       left join public.evaluations e on e.submission_id = s.id
       left join public.evidence_bundles b on b.submission_id = s.id
      where s.assignment_id = $1 and s.is_latest and s.status = any($2) and s.cohort_id = any($3)`,
    [a.id, IN_QUEUE, cohortIds],
  );
  const items = rows
    .map((r) => ({
      ...r,
      flags: ((r.flags ?? []) as { type: string; detail: string }[]).slice(0, 3).map((f) => ({ type: f.type, detail: String(f.detail).slice(0, 200) })),
      rank: queueRank(r),
    }))
    .sort((x, y) => x.rank - y.rank || new Date(x.submitted_at).getTime() - new Date(y.submitted_at).getTime());
  const left = items.filter((r) => TO_REVIEW.includes(r.status)).length;
  res.json({ assignment: a, left, total: items.length, items });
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

reviewRouter.get('/faculty/review/:id', async (req, res) => {
  const s = await submissionForReview(req, String(req.params.id));
  const rubric = await rubricOf(s.assignment_id);
  const { rows } = await pool.query(
    `select e.id, e.ai_result, e.final_result, e.review_version, e.reviewed_at, rp.name as reviewed_by_name,
            b.bundle, b.type as bundle_type
       from public.submissions s
       left join public.evaluations e on e.submission_id = s.id
       left join public.profiles rp on rp.id = e.reviewed_by
       left join public.evidence_bundles b on b.submission_id = s.id
      where s.id = $1`,
    [s.id],
  );
  const r = rows[0];
  const draft = (
    await pool.query(`select draft, base_version, updated_at from public.review_drafts where submission_id = $1 and faculty_id = $2`, [s.id, req.user!.id])
  ).rows[0];
  const { sql_answers: _sa, student_id: _st, ...sub } = s;
  res.json({
    submission: sub,
    rubric,
    max_total: rubric.reduce((t, c) => t + c.max_marks, 0),
    reviewable: REVIEWABLE.includes(s.status) && s.is_latest,
    review: r.id
      ? { evaluation_id: r.id, version: r.review_version, ai_result: r.ai_result, final_result: r.final_result, reviewed_at: r.reviewed_at, reviewed_by_name: r.reviewed_by_name }
      : { evaluation_id: null, version: 0, ai_result: null, final_result: null, reviewed_at: null, reviewed_by_name: null },
    draft: draft ?? null,
    viewer: viewerOf(s.type, r.bundle, s),
  });
});

// ---------------------------------------------------------------------------
// Autosave (unsaved edits, per faculty member)
// ---------------------------------------------------------------------------
const draftInput = z.object({
  base_version: z.number().int().min(0),
  criteria: z
    .array(z.object({ criterion_id: z.string().uuid(), marks: z.number().finite().nullable(), note: z.string().max(1000).default('') }))
    .max(50),
  note_to_student: z.string().max(2000).default(''),
});

reviewRouter.put('/faculty/review/:id/draft', async (req, res) => {
  const s = await submissionForReview(req, String(req.params.id));
  const body = draftInput.safeParse(req.body);
  if (!body.success) throw new HttpError(400, 'The draft could not be saved.');
  const { rows } = await pool.query(
    `insert into public.review_drafts (submission_id, faculty_id, draft, base_version, updated_at) values ($1, $2, $3, $4, now())
     on conflict (submission_id, faculty_id) do update set draft = excluded.draft, base_version = excluded.base_version, updated_at = now()
     returning updated_at`,
    [s.id, req.user!.id, JSON.stringify({ criteria: body.data.criteria, note_to_student: body.data.note_to_student }), body.data.base_version],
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
  criteria: z
    .array(z.object({ criterion_id: z.string().uuid(), marks: z.number({ message: 'Give marks for every criterion.' }).finite(), note: z.string().trim().max(1000).default('') }))
    .min(1)
    .max(50),
  note_to_student: z.string().trim().max(2000, 'Keep the note to the student under 2,000 characters.').default(''),
});

interface AiCriterion {
  criterion_id: string;
  marks: number;
  reason: string;
  evidence: unknown[];
  confidence?: string;
}

reviewRouter.put('/faculty/review/:id', async (req, res) => {
  const s = await submissionForReview(req, String(req.params.id));
  const parsed = saveInput.safeParse(req.body);
  if (!parsed.success) throw new HttpError(400, parsed.error.issues[0].message);
  const body = parsed.data;
  if (!s.is_latest) throw new HttpError(409, 'The student has submitted again. Open the latest submission instead.');
  if (s.status === 'released') throw new HttpError(409, 'This result is already released.');
  if (!REVIEWABLE.includes(s.status)) throw new HttpError(409, 'This submission is still being read or evaluated. Try again in a minute.');

  const rubric = await rubricOf(s.assignment_id);
  const given = new Map(body.criteria.map((c) => [c.criterion_id, c]));
  const missing = rubric.filter((c) => !given.has(c.id));
  if (missing.length) throw new HttpError(400, `Give marks for every criterion: ${missing.map((c) => c.name).join(', ')}.`);
  if (body.criteria.some((c) => !rubric.some((r) => r.id === c.criterion_id))) throw new HttpError(400, 'A criterion does not belong to this assignment. Reload and try again.');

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

    const ai = ev.ai_result as { criteria?: AiCriterion[]; strengths?: string[]; improvements?: string[] } | null;
    const aiBy = new Map((ai?.criteria ?? []).map((c) => [c.criterion_id, c]));
    const prevBy = new Map(((ev.final_result?.criteria ?? []) as { criterion_id: string; marks: number }[]).map((c) => [c.criterion_id, c.marks]));

    const criteria = rubric.map((r) => {
      const g = given.get(r.id)!;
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
        evidence: a?.evidence ?? [],
        faculty_note: g.note,
      };
    });
    const total = round2(criteria.reduce((t, c) => t + c.marks, 0));
    const maxTotal = round2(rubric.reduce((t, c) => t + c.max_marks, 0));
    const pct = s.is_late ? Number(s.late_penalty_pct ?? 0) : 0;
    const penalty = round2((total * pct) / 100);
    const after = round2(total - penalty);
    const now = new Date().toISOString();
    const finalResult = {
      source: ai ? 'ai_draft' : 'manual',
      criteria,
      total,
      max_total: maxTotal,
      penalty_pct: pct,
      penalty_applied: penalty,
      total_after_penalty: after,
      note_to_student: body.note_to_student,
      strengths: ai?.strengths ?? [],
      improvements: ai?.improvements ?? [],
      reviewed_by: req.user!.id,
      reviewed_at: now,
    };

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
