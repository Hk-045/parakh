import type { PoolClient } from 'pg';
import { pool } from './db.js';

/**
 * In-app notifications (the header bell polls them; no email). One row per user.
 * Types: assignment_published, result_released, concern_raised, concern_resolved, submission_flagged, eval_paused.
 */
export async function notify(db: PoolClient | typeof pool, userIds: string[], type: string, title: string, link: string | null) {
  const ids = [...new Set(userIds)];
  if (!ids.length) return;
  await db.query(`insert into public.notifications (user_id, type, title, link) select unnest($1::uuid[]), $2, $3, $4`, [ids, type, title.slice(0, 200), link]);
}

/** Faculty who teach the submission's cohort. */
export async function facultyOfSubmission(db: PoolClient | typeof pool, submissionId: string): Promise<string[]> {
  const { rows } = await db.query(
    `select distinct cf.faculty_id from public.submissions s join public.cohort_faculty cf on cf.cohort_id = s.cohort_id where s.id = $1`,
    [submissionId],
  );
  return rows.map((r) => r.faculty_id as string);
}

/** "Flagged for review": an AI draft that came back with flags (prompt injection, AI vs code, ...). Never fails the caller. */
export async function notifyFlagged(submissionId: string, flagCount: number) {
  if (!flagCount) return;
  try {
    const { rows } = await pool.query(
      `select s.assignment_id, a.title, p.name from public.submissions s join public.assignments a on a.id = s.assignment_id
         join public.profiles p on p.id = s.student_id where s.id = $1`,
      [submissionId],
    );
    if (!rows.length) return;
    const r = rows[0];
    await notify(pool, await facultyOfSubmission(pool, submissionId), 'submission_flagged', `Flagged for review: ${r.name} · ${r.title}`, `/faculty/review/${r.assignment_id}?s=${submissionId}`);
  } catch (e) {
    console.warn('[notify] flagged:', (e as Error).message);
  }
}

/** Budget pause: at most one notification per faculty member per day. Never fails the caller. */
export async function notifyBudgetPaused(submissionId: string) {
  try {
    const faculty = await facultyOfSubmission(pool, submissionId);
    const { rows } = await pool.query(
      `select user_id from public.notifications where type = 'eval_paused' and user_id = any($1) and created_at > now() - interval '1 day'`,
      [faculty],
    );
    const already = new Set(rows.map((r) => r.user_id));
    await notify(pool, faculty.filter((f) => !already.has(f)), 'eval_paused', 'Evaluations paused: the daily AI budget is reached. They resume automatically.', '/faculty');
  } catch (e) {
    console.warn('[notify] budget:', (e as Error).message);
  }
}
