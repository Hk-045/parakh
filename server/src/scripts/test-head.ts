// Step 24 checks: head scope (domain head, demo head), KPIs and trends on fixtures, cohort status rule,
// category fallback, at-risk rule and reasons, AI accuracy (and "not enough data"), cohort progress access.
// Run: npm run test:head -w server [-- http://localhost:4011]   (needs a running server; no AI calls)
const { env } = await import('../env.js');
const { pool } = await import('../lib/db.js');
const { createClient } = await import('@supabase/supabase-js');
const A = await import('../lib/analytics.js');
const { categoryFor } = await import('../lib/categories.js');
const { POSITIVE_ONLY_NAMES } = await import('../seed/data.js');

const API = (process.argv[2] || `http://localhost:${env.PORT}`).replace(/\/$/, '');
let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}
const cohorts: string[] = [];
const assignments: string[] = [];
const one = async (sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows[0];
const DAY = 86_400_000;
const ago = (d: number) => new Date(Date.now() - d * DAY).toISOString();

// ---- Pure rules (no database) ----
function rules() {
  check('category fallback: "Query correctness" → correctness', categoryFor('Query correctness') === 'correctness');
  check('category fallback: "README and run steps" → documentation', categoryFor('README and run steps') === 'documentation');
  check('category fallback: "Layout and readability" → visuals', categoryFor('Layout and readability') === 'visuals');
  check('category fallback: "Validation and errors" → edge cases', categoryFor('Validation and errors') === 'edge_cases');
  check('category fallback: "Code structure" → code quality', categoryFor('Code structure') === 'code_quality');
  check('category fallback: "Conclusion" → insights', categoryFor('Conclusion') === 'insights');
  check('category fallback: unknown name → other, unless the description helps', categoryFor('Teamwork') === 'other' && categoryFor('Part B', 'Charts are labelled') === 'visuals');
  check('a stored category wins; an invalid one is ignored', categoryFor('README', '', 'visuals') === 'visuals' && categoryFor('README', '', 'nonsense') === 'documentation');

  check('status rule: no data', A.cohortStatus(null, null) === 'no_data');
  check('status rule: average 59.9% → at risk', A.cohortStatus(59.9, 95) === 'at_risk');
  check('status rule: submission rate 74% → at risk', A.cohortStatus(90, 74) === 'at_risk');
  check('status rule: 60% / 75% exactly → watch (not at risk)', A.cohortStatus(60, 75) === 'watch');
  check('status rule: 70% / 85% → on track', A.cohortStatus(70, 85) === 'on_track');
  check('status reason: the number that crossed the line', A.cohortStatusReason(83, 72) === '72% submitted' && A.cohortStatusReason(64, 90) === 'avg 64%' && A.cohortStatusReason(55, 70) === '70% submitted, avg 55%', `${A.cohortStatusReason(83, 72)} | ${A.cohortStatusReason(64, 90)} | ${A.cohortStatusReason(55, 70)}`);
  check('status reason: none when on track', A.cohortStatusReason(80, 90) === null);
  check('status rule: only an average (no deadline passed yet) still rates', A.cohortStatus(65, null) === 'watch');
  check('status rule text says the numbers', /60%/.test(A.STATUS_RULE_TEXT) && /75%/.test(A.STATUS_RULE_TEXT));

  {
    // P0-2: one submission reached through two cohorts (FSD + GenAI) counts once at org level.
    const base = { assignment_id: 'a1', student_id: 's1', title: 'RAG', total_marks: 10, deadline: '2020-01-01', published_at: '2020-01-01', student_name: 'Arman', submission_id: 'sub1', status: 'released', is_late: false, submitted_at: null, total_final: 9.3, released_at: null, release_at: null };
    const rows = [{ ...base, cohort_id: 'fsd', sub_cohort_id: 'genai' }, { ...base, cohort_id: 'genai', sub_cohort_id: 'genai' }, { ...base, student_id: 's2', submission_id: 'sub2', cohort_id: 'fsd', sub_cohort_id: 'fsd', total_final: 7 }];
    const u = A.uniqueWork(rows);
    check('org dedupe: a two-cohort submission counts once, in the cohort it was submitted in', u.length === 2 && u.find((r) => r.student_id === 's1')?.cohort_id === 'genai', JSON.stringify(u.map((r) => r.cohort_id)));
    const d = A.distribution(rows as never);
    check('org dedupe: distribution counts 2 results, not 3', d.total === 2, String(d.total));
  }
  check('at-risk: 2 missing → "2 missing"', JSON.stringify(A.atRiskReasons(2, [])) === '["2 missing"]');
  check('at-risk: 1 missing → not at risk', A.atRiskReasons(1, [90]).length === 0);
  check('at-risk: last 3 results 35/40/50 → "Avg 42%"', JSON.stringify(A.atRiskReasons(0, [35, 40, 50, 95])) === '["Avg 42%"]');
  check('at-risk: one low result alone is not enough', A.atRiskReasons(0, [20]).length === 0);
  check('at-risk: both reasons together', A.atRiskReasons(3, [30, 30]).length === 2);

  const row = (category: 'correctness' | 'documentation', marks: number, ai: number | null) => ({ cohort_id: 'c', assignment_id: 'a', title: 't', marks, max_marks: 4, ai_marks: ai, category });
  const rows = [
    ...Array.from({ length: 12 }, () => row('correctness', 3, 3)),
    row('correctness', 2, 3),
    row('correctness', 3, 2),
    row('correctness', 1, 3),
    ...Array.from({ length: 7 }, () => row('documentation', 2, 2)),
    row('documentation', 2, 2.5),
    row('documentation', 2.5, 2),
    row('documentation', 1.5, 2),
    row('correctness', 4, null), // manual review: no AI marks, not counted
  ];
  const acc = A.accuracy(rows);
  check('accuracy: 25 criteria with AI marks (manual ones left out)', acc.enough && acc.criteria === 25);
  check('accuracy: kept 19 of 25 → 76%', acc.kept_pct === 76, String(acc.kept_pct));
  check('accuracy: average change (1+1+2+0.5×3)/25 = 0.22 marks', acc.avg_change === 0.22, String(acc.avg_change));
  check('accuracy: within 1 mark 24 of 25 → 96%', acc.within_1_pct === 96, String(acc.within_1_pct));
  check('accuracy: most changed is Documentation (30% vs 20%)', acc.most_changed?.category === 'documentation' && acc.most_changed.changed_pct === 30);
  const few = A.accuracy(rows.slice(0, 19));
  check('accuracy: under 20 criteria → not enough data, no numbers', !few.enough && few.kept_pct === null && few.criteria === 19 && few.min_criteria === 20);
}

async function main() {
  rules();
  const health = await fetch(`${API}/api/health`).then((r) => r.ok).catch(() => false);
  if (!health) {
    failures++;
    console.log(`FAIL  needs a running server at ${API}`);
    return;
  }
  const token = async (email: string) => {
    const c = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
    return (await c.auth.signInWithPassword({ email, password: env.DEMO_PASSWORD })).data.session!.access_token;
  };
  const [headDa, headOrg, fa, fb, st] = await Promise.all(['head.da', 'head.org', 'faculty.a', 'faculty.b', 'student1'].map((u) => token(`${u}@parakh.demo`)));
  const call = async (t: string, path: string) => {
    const r = await fetch(`${API}/api${path}`, { headers: { Authorization: `Bearer ${t}` } });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };

  // ---- Fixture: a demo DA cohort, a demo FSD cohort, a real (non-demo) DA cohort.
  const mkCohort = async (name: string, domain: string, demo: boolean) => {
    const c = await one(`insert into public.cohorts (name, domain, program, start_date, is_demo) values ($1, $2, 'ioi', now(), $3) returning id`, [name, domain, demo]);
    cohorts.push(c.id);
    return c.id as string;
  };
  const tda = await mkCohort('[test-head] DA', 'DA', true);
  const tfsd = await mkCohort('[test-head] FSD', 'FSD', true);
  const treal = await mkCohort('[test-head] Real DA', 'DA', false);
  const fid = (await one(`select id from public.profiles where email = 'faculty.a@parakh.demo'`)).id;
  await pool.query(`insert into public.cohort_faculty (cohort_id, faculty_id) values ($1, $2)`, [tda, fid]);
  // Four fictional students (never the real colleagues' names).
  const { rows: studs } = await pool.query(
    `select id, name from public.profiles where email like 'student.%@parakh.demo' and not (name = any($1)) order by email limit 4`,
    [POSITIVE_ONLY_NAMES],
  );
  if (studs.length < 4) throw new Error('Needs 4 fictional demo students. Run "Reset demo data".');
  const [s1, s2, s3, s4] = studs.map((s) => s.id as string);
  for (const s of studs) await pool.query(`insert into public.cohort_students (cohort_id, student_id) values ($1, $2)`, [tda, s.id]);

  const mkAssignment = async (title: string, total: number, published: number, deadline: number, rubric: { name: string; max: number; category: string | null }[]) => {
    const a = await one(
      `insert into public.assignments (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks, status, deadline, late_policy,
          late_penalty_pct_per_day, concern_window_days, type_config, published_at, is_demo)
       values ($1, $2, 'Fixture', 'DA', 'code', 'manual', '{}', $3, 'published', $4, 'allow', 10, 7, '{}', $5, true) returning id`,
      [fid, `[test-head] ${title}`, total, ago(deadline), ago(published)],
    );
    assignments.push(a.id);
    await pool.query(`insert into public.assignment_cohorts (assignment_id, cohort_id) values ($1, $2)`, [a.id, tda]);
    const crit: string[] = [];
    for (const [i, c] of rubric.entries()) {
      const r = await one(`insert into public.rubric_criteria (assignment_id, name, description, max_marks, levels, position, category) values ($1, $2, '', $3, '[]', $4, $5) returning id`, [a.id, c.name, c.max, i, c.category]);
      crit.push(r.id);
    }
    return { id: a.id as string, crit, rubric };
  };
  // Previous period (40 days ago), then the current 30 days: A1 and A2 are due, A3 is still open.
  const a0 = await mkAssignment('A0', 10, 40, 35, []);
  const a1 = await mkAssignment('A1', 10, 5, 2, [
    { name: 'Query correctness', max: 6, category: null },
    { name: 'README and run steps', max: 4, category: 'documentation' },
  ]);
  const a2 = await mkAssignment('A2', 20, 3, 1, [
    { name: 'Formulas', max: 12, category: null },
    { name: 'Insights', max: 8, category: 'insights' },
  ]);
  const a3 = await mkAssignment('A3', 10, 1, -3, []);

  const submit = async (a: { id: string; crit: string[]; rubric: { max: number }[] }, student: string, status: string, o: { late?: boolean; total?: number; marks?: [number, number | null][] } = {}) => {
    const s = await one(
      `insert into public.submissions (assignment_id, student_id, cohort_id, type, file_paths, status, is_latest, is_late, late_penalty_pct, receipt_code, checks, submitted_at)
       values ($1, $2, $3, 'code', '[]', $4, true, $5, $6, 'PK-H' || substr(md5(random()::text), 1, 6), '[]', now() - interval '2 days') returning id`,
      [a.id, student, tda, status, !!o.late, o.late ? 10 : 0],
    );
    if (status === 'released' || status === 'ai_draft_ready' || status === 'reviewed') {
      const criteria = (o.marks ?? []).map(([m, ai], i) => ({ criterion_id: a.crit[i], marks: m, max_marks: a.rubric[i].max, ai_marks: ai }));
      const e = await one(
        `insert into public.evaluations (submission_id, ai_result, total_ai, confidence, badge, flags, model, final_result, total_final, released_at)
         values ($1, '{}', $2, 'high', 'ai_read', '[]', 'mock', $3, $2, $4) returning id`,
        [s.id, o.total ?? null, status === 'released' ? JSON.stringify({ criteria, total: o.total }) : null, status === 'released' ? ago(1) : null],
      );
      return { sid: s.id as string, eid: e.id as string };
    }
    return { sid: s.id as string, eid: null };
  };
  await submit(a0, s1, 'released', { total: 6 });
  await submit(a0, s2, 'released', { total: 5 });
  const r11 = await submit(a1, s1, 'released', { total: 8, marks: [[5, 5], [3, 4]] });
  await submit(a1, s2, 'released', { late: true, total: 4, marks: [[2, 2], [2, 2]] });
  await submit(a1, s3, 'ai_draft_ready', { total: 7 });
  await submit(a2, s1, 'released', { total: 18, marks: [[11, 11], [7, 7]] });
  const r22 = await submit(a2, s2, 'released', { total: 7, marks: [[4, 4], [3, 3]] });
  const r23 = await submit(a2, s3, 'reviewed', { total: 15 });
  await submit(a3, s1, 'submitted');
  await pool.query(`insert into public.concerns (evaluation_id, student_id, message, status, marks_changed) values ($1, $2, 'fixture concern one', 'resolved', true)`, [r11.eid, s1]);
  await pool.query(`insert into public.concerns (evaluation_id, student_id, message, status) values ($1, $2, 'fixture concern two', 'open')`, [r22.eid, s2]);

  // ---- KPIs, trends, heatmap, distribution (straight from the module on the fixture cohort)
  const o = await A.headOverview([tda], 30);
  const k = o.kpis;
  check('KPI assignments given: 3 in the last 30 days', k.assignments === 3, String(k.assignments));
  check('KPI submissions: 7, rate 75% (6 of 8 due pairs)', k.submissions === 7 && k.submission_rate === 75 && k.expected_due === 8, `${k.submissions} ${k.submission_rate} ${k.expected_due}`);
  check('KPI pending review: 1 (+1 saved, not released)', k.pending_review === 1 && k.reviewed_not_released === 1);
  // Audit P1-13: a result scheduled to release after the deadline is no longer pending or "reviewed".
  await pool.query(`update public.evaluations set release_at = now() + interval '3 days' where id = $1`, [r23.eid]);
  const ks = (await A.headOverview([tda], 30)).kpis;
  check('KPI scheduled release counted on its own, not as pending or reviewed', ks.pending_review === 1 && ks.reviewed_not_released === 0 && ks.scheduled_release === 1, JSON.stringify(ks));
  await pool.query(`update public.evaluations set release_at = null where id = $1`, [r23.eid]);
  check('KPI late or missing: 1 late + 2 missing (open A3 is not missing)', k.late === 1 && k.missing === 2 && k.late_or_missing === 3);
  check('KPI average score: released only, (80+40+90+35)/4 = 61.3%', k.average === 61.3 && k.released === 4, String(k.average));
  check('KPI concerns: 1 open, 2 total, 1 changed marks', k.concerns_open === 1 && k.concerns_total === 2 && k.concerns_changed === 1);
  check('trends vs previous 30 days: +2 assignments, +25 pts rate, +1 late/missing, +6.3 pts average, +2 concerns',
    o.trends.assignments === 2 && o.trends.submission_rate === 25 && o.trends.late_or_missing === 1 && o.trends.average === 6.3 && o.trends.concerns_total === 2, JSON.stringify(o.trends));
  const o7 = await A.headOverview([tda], 7);
  check('trend only with previous data: last 7 days has no previous period → no arrows', Object.keys(o7.trends).length === 0 && o7.kpis.assignments === 3, JSON.stringify(o7.trends));
  check('trend: the previous period has no pending-review number (no queue history)', !('pending_review' in o.trends));
  const row = o.cohorts.find((c) => c.id === tda)!;
  check('cohort row: rate 75%, average 61.3% → Watch', row.submission_rate === 75 && row.average === 61.3 && row.status === 'watch', row.status);
  const cell = (cat: string) => o.heatmap.cells.find((c) => c.cohort_id === tda && c.category === cat);
  check('heatmap: Correctness from fallback names = 22/36 = 61.1%', cell('correctness')?.pct === 61.1 && cell('correctness')?.assignments.length === 2, String(cell('correctness')?.pct));
  check('heatmap: stored categories Documentation 62.5%, Insights 62.5%', cell('documentation')?.pct === 62.5 && cell('insights')?.pct === 62.5);
  check('heatmap: only categories with data are columns', o.heatmap.categories.map((c) => c.key).join() === 'correctness,documentation,insights');
  check('distribution: 35 / 40 / 80 / 90 → buckets 1,1,0,1,1', o.distribution.total === 4 && o.distribution.buckets.map((b) => b.count).join() === '1,1,0,1,1');
  check('accuracy on 8 real criteria → "not enough reviewed results yet"', !o.accuracy.enough && o.accuracy.criteria === 8);
  const risk = await A.atRiskStudents([tda]);
  const reason = (id: string) => risk.find((r) => r.student_id === id)?.reasons.join(', ');
  check('at-risk: 3 missing (A0, A1, A2)', reason(s4) === '3 missing', reason(s4));
  check('at-risk: last 3 results 35/40/50 → "Avg 42%"', reason(s2) === 'Avg 42%', reason(s2));
  check('at-risk: 1 missing and 1 strong student are not listed', !reason(s3) && !reason(s1));

  // ---- API: scope
  const ov = await call(headOrg, '/head/overview?days=30');
  const ids = (ov.json?.cohorts ?? []).map((c: any) => c.id);
  check('org head (demo): sees demo cohorts of every domain', ov.status === 200 && ids.includes(tda) && ids.includes(tfsd));
  check('demo head never sees real (non-demo) cohorts', !ids.includes(treal));
  check('demo head: real cohort progress → 404', (await call(headOrg, `/cohorts/${treal}/progress`)).status === 404);
  const apiRow = ov.json.cohorts.find((c: any) => c.id === tda);
  check('API cohort row matches the module (rate, pending, late, average, status)', apiRow.submission_rate === 75 && apiRow.pending === 1 && apiRow.late === 1 && apiRow.average === 61.3 && apiRow.status === 'watch');
  const fsdOnly = await call(headOrg, '/head/overview?days=30&domain=FSD');
  check('org head domain filter: FSD only', fsdOnly.json.cohorts.length > 0 && fsdOnly.json.cohorts.every((c: any) => c.domain === 'FSD'));
  const da = await call(headDa, '/head/overview?days=30&domain=FSD');
  check('domain head (DA): only DA cohorts, even when asking for FSD', da.status === 200 && da.json.cohorts.length > 0 && da.json.cohorts.every((c: any) => c.domain === 'DA') && !da.json.cohorts.some((c: any) => c.id === tfsd));
  check('domain head: another domain\'s cohort progress → 404', (await call(headDa, `/cohorts/${tfsd}/progress`)).status === 404);
  check('domain head: own-domain cohort progress → 200 (read-only)', (await call(headDa, `/cohorts/${tda}/progress`)).status === 200);
  check('student: head API → 403', (await call(st, '/head/overview')).status === 403);
  check('days must be 7, 30 or 90 → 400', (await call(headOrg, '/head/overview?days=13')).status === 400);
  const ar = await call(headOrg, '/head/at-risk');
  const names: string[] = (ar.json?.items ?? []).map((x: any) => x.name);
  check('at-risk list (demo org head) includes the fixture students with reasons', ar.status === 200 && (ar.json.items as any[]).some((x) => x.student_id === s4 && x.reasons[0] === '3 missing'));
  check('POSITIVE_ONLY_NAMES never appear in the at-risk list', !names.some((n) => POSITIVE_ONLY_NAMES.includes(n)), names.filter((n) => POSITIVE_ONLY_NAMES.includes(n)).join());
  const late = await call(headOrg, '/head/list?kind=late_missing&days=30');
  check('KPI drill-down: late or missing list has the fixture rows', late.status === 200 && (late.json.items as any[]).filter((x) => x.cohort === '[test-head] DA').length === 3);
  check('KPI drill-down: unknown list → 400', (await call(headOrg, '/head/list?kind=everything')).status === 400);

  // ---- Faculty cohort progress
  check('faculty of another cohort: progress → 404', (await call(fb, `/cohorts/${tda}/progress`)).status === 404);
  const p = await call(fa, `/cohorts/${tda}/progress`);
  const stu = (id: string) => p.json?.students.find((x: any) => x.id === id);
  check('faculty: own cohort progress → 200 with 4 assignments in deadline order', p.status === 200 && p.json.assignments.map((x: any) => x.title).join() === '[test-head] A0,[test-head] A1,[test-head] A2,[test-head] A3');
  check('grid cells: released score, in review, submitted, missing, open',
    stu(s1).cells[a1.id].state === 'released' && stu(s1).cells[a1.id].score === 8 && stu(s3).cells[a2.id].state === 'in_review' && stu(s1).cells[a3.id].state === 'submitted' && stu(s4).cells[a1.id].state === 'missing' && stu(s4).cells[a3.id].state === 'open');
  check('grid: late flag and the student average (released only)', stu(s2).cells[a1.id].late === true && stu(s2).average === 41.7, String(stu(s2).average));
  check('grid: at-risk badges with reasons, count 2', stu(s2).at_risk[0] === 'Avg 42%' && stu(s4).at_risk[0] === '3 missing' && p.json.at_risk_count === 2);
  const glance = await call(fa, '/faculty/cohorts-glance');
  const g = glance.json?.items.find((x: any) => x.id === tda);
  check('Today at a glance: average 59.2%, 2 at risk, 2 weakest categories (Correctness first)', g?.average === 59.2 && g.at_risk_count === 2 && g.weakest.length === 2 && g.weakest[0].category === 'correctness', JSON.stringify(g));
  check('Today at a glance: faculty B does not get this cohort', !((await call(fb, '/faculty/cohorts-glance')).json?.items ?? []).some((x: any) => x.id === tda));
}

async function cleanup() {
  if (assignments.length) await (await import('./testCleanup.js')).deleteTestAssignments(assignments);
  if (cohorts.length) await pool.query(`delete from public.cohorts where id = any($1)`, [cohorts]);
}

try {
  await main();
} catch (e) {
  failures++;
  console.error(e);
} finally {
  await cleanup().catch((e) => console.error('cleanup:', e.message));
  await pool.end();
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll head checks passed');
process.exit(failures ? 1 : 0);
