import { pool } from '../lib/db.js';
import { overview } from '../lib/reports.js';

/**
 * A few unread notices for the demo admin (the academic head). Nothing in the product sends admins
 * notifications yet, so the seed writes what their Overview shows, computed by the same report code
 * right after the reset (every number here is also on their screens).
 */
export async function demoHeadNotifications(idByEmail: Map<string, string>) {
  const admin = idByEmail.get('admin@parakh.demo');
  if (!admin) return 0;
  const { rows: cohorts } = await pool.query<{ id: string }>(`select id from public.cohorts where is_demo and archived_at is null order by start_date`);
  const rows: { user_id: string; type: string; title: string; link: string }[] = [];
  const { rows: n } = await pool.query<{ people: number; assignments: number }>(
    `select (select count(*) from public.profiles where is_demo and deactivated_at is null)::int as people,
            (select count(*) from public.assignments where is_demo)::int as assignments`,
  );
  rows.push({ user_id: admin, type: 'demo_reset', title: `Demo data is ready: ${n[0].people} people, ${cohorts.length} batches, ${n[0].assignments} assignments`, link: '/admin' });
  const o = await overview(cohorts.map((c) => c.id), true);
  for (const item of o.attention.slice(0, 2)) {
    rows.push({ user_id: admin, type: item.kind === 'batch' ? 'cohort_status' : 'faculty_status', title: `${item.title} needs attention: ${item.reason}`, link: item.to });
  }
  const help = o.students_needing_help.count;
  if (help) rows.push({ user_id: admin, type: 'at_risk_students', title: `${help} ${help === 1 ? 'student needs' : 'students need'} help`, link: '/admin' });
  await pool.query(
    // Demo data, never test data, even when a test run triggers the reset (lib/testData.ts).
    `insert into public.notifications (user_id, type, title, link, is_test)
     select x.user_id, x.type, x.title, x.link, false from jsonb_to_recordset($1::jsonb) as x(user_id uuid, type text, title text, link text)`,
    [JSON.stringify(rows)],
  );
  return rows.length;
}
