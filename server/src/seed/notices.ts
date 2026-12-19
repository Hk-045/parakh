import { pool } from '../lib/db.js';
import { atRiskStudents, headOverview } from '../lib/analytics.js';

/**
 * A few unread notices for the demo head and admin accounts. Nothing in the product sends these roles
 * notifications yet, so the seed writes what their dashboards show, computed by the same analytics code
 * right after the reset (every number here is also on their screens).
 */
export async function demoHeadNotifications(idByEmail: Map<string, string>) {
  const { rows: cohorts } = await pool.query<{ id: string; domain: string; name: string }>(
    `select id, domain, name from public.cohorts where is_demo order by start_date`,
  );
  const rows: { user_id: string; type: string; title: string; link: string }[] = [];
  const pctText = (n: number | null) => (n === null ? '–' : `${Math.round(n)}%`);

  const forHead = async (email: string, ids: string[]) => {
    const user = idByEmail.get(email);
    if (!user || !ids.length) return;
    const start = rows.length;
    const o = await headOverview(ids, 30);
    for (const c of o.cohorts.filter((x) => x.status === 'at_risk' || x.status === 'watch').slice(0, 2)) {
      const why = [c.average !== null ? `average ${pctText(c.average)}` : '', c.submission_rate !== null ? `submission rate ${pctText(c.submission_rate)}` : '']
        .filter(Boolean)
        .join(', ');
      rows.push({ user_id: user, type: 'cohort_status', title: `${c.name} is ${c.status === 'at_risk' ? 'at risk' : 'on watch'}: ${why}`, link: `/head/cohorts/${c.id}` });
    }
    if (o.at_risk.total) {
      const top = o.at_risk.top.slice(0, 2).map((s) => `${s.name} (${s.reasons.join(', ')})`).join(', ');
      rows.push({ user_id: user, type: 'at_risk_students', title: `${o.at_risk.total} ${o.at_risk.total === 1 ? 'student is' : 'students are'} at risk: ${top}`, link: '/head/at-risk' });
    }
    const { rows: latest } = await pool.query<{ id: string; title: string; n: number; avg: number }>(
      `select a.id, a.title, count(*)::int as n, round(avg(e.total_final / a.total_marks * 100))::int as avg
         from public.assignments a
         join public.submissions s on s.assignment_id = a.id and s.is_latest and s.status = 'released'
         join public.evaluations e on e.submission_id = s.id
        where s.cohort_id = any($1::uuid[])
        group by a.id, a.title order by max(e.released_at) desc limit 1`,
      [ids],
    );
    if (latest[0]) {
      rows.push({ user_id: user, type: 'results_released', title: `${latest[0].n} results released: ${latest[0].title} · average ${latest[0].avg}%`, link: '/head/list/released' });
    }
    if (o.accuracy.enough && o.accuracy.kept_pct !== null) {
      rows.push({ user_id: user, type: 'accuracy', title: `Faculty kept the AI's marks on ${pctText(o.accuracy.kept_pct)} of released criteria (last 30 days)`, link: '/head' });
    }
    rows.splice(start + 4); // at most 4 notices each
  };
  await forHead('head.org@parakh.demo', cohorts.map((c) => c.id));
  await forHead('head.da@parakh.demo', cohorts.filter((c) => c.domain === 'DA').map((c) => c.id));

  const admin = idByEmail.get('admin@parakh.demo');
  if (admin) {
    const { rows: n } = await pool.query<{ people: number; assignments: number }>(
      `select (select count(*) from public.profiles where is_demo)::int as people,
              (select count(*) from public.assignments where is_demo)::int as assignments`,
    );
    rows.push({ user_id: admin, type: 'demo_reset', title: `Demo data is ready: ${n[0].people} people, ${cohorts.length} cohorts, ${n[0].assignments} assignments`, link: '/admin/cohorts' });
    const risk = await atRiskStudents(cohorts.map((c) => c.id));
    const byCohort = new Map<string, number>();
    for (const s of risk) byCohort.set(s.cohort_id, (byCohort.get(s.cohort_id) ?? 0) + 1);
    const [worst] = [...byCohort.entries()].sort((a, b) => b[1] - a[1]);
    if (worst) {
      const c = cohorts.find((x) => x.id === worst[0])!;
      rows.push({ user_id: admin, type: 'at_risk_students', title: `${worst[1]} ${worst[1] === 1 ? 'student' : 'students'} at risk in ${c.name}`, link: `/admin/cohorts/${c.id}` });
    }
  }
  if (!rows.length) return 0;
  await pool.query(
    // Demo data, never test data, even when a test run triggers the reset (lib/testData.ts).
    `insert into public.notifications (user_id, type, title, link, is_test)
     select x.user_id, x.type, x.title, x.link, false from jsonb_to_recordset($1::jsonb) as x(user_id uuid, type text, title text, link text)`,
    [JSON.stringify(rows)],
  );
  return rows.length;
}
