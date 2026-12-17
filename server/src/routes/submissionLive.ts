import { Router, type Request } from 'express';
import { z } from 'zod';
import { pool } from '../lib/db.js';
import { HttpError, requireAuth, requireRole } from '../middleware/auth.js';
import { bundleFacts } from '../ingest/facts.js';

/**
 * Live pipeline data (CLAUDE.md §5: the student watches each step). Polled, no Realtime.
 * Access: the student who submitted, or a faculty member who teaches a cohort the assignment
 * was given to. Anyone else gets the same 404 as a missing submission.
 */
export const submissionLiveRouter = Router();

const isUuid = (v: string) => z.string().uuid().safeParse(v).success;

async function loadAccessible(req: Request, id: string) {
  if (!isUuid(id)) throw new HttpError(404, 'Submission not found.');
  const user = req.user!;
  const { rows } = await pool.query(
    `select s.id, s.student_id, s.status, s.is_latest, s.manual_review_reason,
            exists (select 1 from public.assignment_cohorts ac
                      join public.cohort_faculty cf on cf.cohort_id = ac.cohort_id
                     where ac.assignment_id = s.assignment_id and cf.faculty_id = $2) as teaches
       from public.submissions s where s.id = $1`,
    [id, user.id],
  );
  const s = rows[0];
  const allowed = s && ((user.role === 'student' && s.student_id === user.id) || (user.role === 'faculty' && s.teaches));
  if (!allowed) throw new HttpError(404, 'Submission not found.');
  return s as { id: string; status: string; is_latest: boolean; manual_review_reason: string | null };
}

/** Looks like an internal error (stack frame, errno, SQL/driver text): never shown to students. */
const INTERNAL = /(\n\s+at\s|\bat .+:\d+:\d+\)|\bE[A-Z]{3,}\b|\bstack\b|\bTypeError\b|\bReferenceError\b|\bSyntaxError\b|\brelation "|\bduplicate key\b|\bpermission denied\b)/;
export const studentSafe = (msg: string) => (INTERNAL.test(msg) ? 'Something went wrong on our side. Your faculty can see the details.' : msg);

/** New events since `after` (an event id), plus the current status so the page knows when to stop polling. */
submissionLiveRouter.get('/submissions/:id/events', requireAuth, async (req, res) => {
  const s = await loadAccessible(req, String(req.params.id));
  const afterRaw = String(req.query.after ?? '0');
  if (!/^\d{1,18}$/.test(afterRaw)) throw new HttpError(400, 'after must be an event id.');
  const { rows } = await pool.query(
    `select id::int as id, stage, message, level, created_at from public.evaluation_events
      where submission_id = $1 and id > $2 order by id limit 200`,
    [s.id, afterRaw],
  );
  const student = req.user!.role === 'student';
  res.json({
    status: s.status,
    is_latest: s.is_latest,
    manual_review_reason: s.manual_review_reason && (student ? studentSafe(s.manual_review_reason) : s.manual_review_reason),
    events: student ? rows.map((e) => ({ ...e, message: studentSafe(e.message) })) : rows,
  });
});

/** Faculty side panel: who, when, status, the ingestion summary and (faculty only) the technical error. */
submissionLiveRouter.get('/faculty/submissions/:id', requireAuth, requireRole('faculty'), async (req, res) => {
  const s = await loadAccessible(req, String(req.params.id));
  const { rows } = await pool.query(
    `select s.id, s.receipt_code, s.submitted_at, s.is_late, s.late_penalty_pct::float as late_penalty_pct, s.status, s.is_latest,
            s.manual_review_reason, s.type, s.github_url, s.deployed_url, s.commit_sha, s.file_paths,
            p.name as student_name, p.email as student_email, c.name as cohort_name,
            a.id as assignment_id, a.title as assignment_title, a.deadline,
            (select json_build_object('status', j.status, 'attempts', j.attempts, 'last_error', j.last_error, 'updated_at', j.updated_at)
               from public.jobs j where j.submission_id = s.id order by j.created_at desc limit 1) as job,
            b.type as bundle_type, b.bundle, b.size_bytes, b.ms
       from public.submissions s
       join public.profiles p on p.id = s.student_id
       join public.assignments a on a.id = s.assignment_id
       left join public.cohorts c on c.id = s.cohort_id
       left join public.evidence_bundles b on b.submission_id = s.id
      where s.id = $1`,
    [s.id],
  );
  const r = rows[0];
  const { bundle, bundle_type, size_bytes, ms, file_paths, ...rest } = r;
  res.json({
    ...rest,
    files: ((file_paths ?? []) as { name: string; size: number; mime: string }[]).map((f, index) => ({ index, name: f.name, size: f.size, mime: f.mime })),
    evidence: bundle ? { size_bytes, ms, ...bundleFacts(bundle_type, bundle) } : null,
  });
});
