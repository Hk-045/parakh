// Shared cleanup for test suites (audit P0-1): removes what a test run created, files included,
// and only rows marked is_test, so live users' work is never touched even on the shared database.
import { pool } from '../lib/db.js';
import { SUBMISSION_BUCKET, listUnder, removeFrom } from '../lib/storage.js';

export async function deleteTestAssignments(ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const { rows } = await pool.query<{ student_id: string; id: string }>(
    `select s.student_id, s.id from public.submissions s join public.assignments a on a.id = s.assignment_id
      where a.id = any($1::uuid[]) and a.is_test`,
    [ids],
  );
  const { rows: att } = await pool.query<{ path: string }>(
    `select c.attachment_path as path from public.concerns c join public.evaluations e on e.id = c.evaluation_id
       join public.submissions s on s.id = e.submission_id join public.assignments a on a.id = s.assignment_id
      where a.id = any($1::uuid[]) and a.is_test and c.attachment_path is not null`,
    [ids],
  );
  try {
    const files = att.map((a) => a.path);
    for (const r of rows) files.push(...(await listUnder(SUBMISSION_BUCKET, `${r.student_id}/${r.id}`)));
    await removeFrom(SUBMISSION_BUCKET, files);
  } catch (e) {
    console.warn('cleanup: could not remove test files:', (e as Error).message);
  }
  const del = await pool.query(`delete from public.assignments where id = any($1::uuid[]) and is_test`, [ids]);
  await pool.query(`delete from public.notifications where is_test and created_at > now() - interval '1 day'
                      and exists (select 1 from unnest($1::text[]) i where link like '%' || i || '%')`, [[...ids, ...rows.map((r) => r.id)]]);
  return del.rowCount ?? 0;
}
