// Step 8 checks: draft schema and rules, then the faculty assignments API.
// Run: npm run test:assignments -w server [-- http://localhost:4000]
// The server under test must run with AI_MOCK=1 (no real AI calls, no cost). Cleans up what it creates.
import { createClient } from '@supabase/supabase-js';
import { env } from '../env.js';
import { pool } from '../lib/db.js';
import { aiDraftSchema, draftProblems, type DraftDoc } from '../assignments/draft.js';
import { TEMPLATES, findTemplate } from '../assignments/templates.js';
import { runSql } from '../engines/sql/runner.js';

const API = (process.argv[2] || `http://localhost:${env.PORT}`).replace(/\/$/, '');
let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}

async function tokenFor(email: string) {
  const anon = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const { data, error } = await anon.auth.signInWithPassword({ email, password: env.DEMO_PASSWORD });
  if (error || !data.session) throw new Error(`sign in ${email}: ${error?.message}`);
  return data.session.access_token;
}

function client(token: string) {
  return async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${API}/api${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
}

function unitChecks() {
  const sqlT = findTemplate('sql-joins-groupby')!.draft;

  const missing = aiDraftSchema.safeParse({ ...sqlT, rubric: undefined });
  check('zod: AI draft without a rubric is rejected', !missing.success);
  const wrongType = aiDraftSchema.safeParse({ ...sqlT, rubric: [{ name: 'x', description: '', max_marks: '4', levels: [] }] });
  check('zod: marks given as text are rejected', !wrongType.success);
  check('zod: a complete draft is accepted', aiDraftSchema.safeParse(sqlT).success);

  for (const t of TEMPLATES) {
    const p = draftProblems(t.draft);
    check(`template "${t.id}" passes the publish rules`, p.length === 0, p.join(' '));
  }

  const bad: DraftDoc = structuredClone(sqlT);
  bad.rubric[0].max_marks = 5;
  const p = draftProblems(bad);
  check('rubric total mismatch is reported', p.some((m) => m.includes('add up to 11') && m.includes('total is 10')), p.join(' '));

  const noRef: DraftDoc = structuredClone(sqlT);
  noRef.questions[1].reference_query = '';
  check('SQL question without a reference query is reported', draftProblems(noRef).some((m) => m.startsWith('Q2')));

}

async function templateSqlCheck() {
  // The SQL template's reference queries run on its schema + sample data.
  const t = findTemplate('sql-joins-groupby')!.draft;
  const counts = await Promise.all(
    t.questions.map(async (q) => {
      const r = await runSql({ schema: t.sql_schema, seed: t.sql_seed, query: q.reference_query });
      return r.ok ? r.rowCount : -1;
    }),
  );
  check('SQL template: every reference query runs and returns rows', counts.every((n) => n > 0), `rows=${counts.join(',')}`);
}

async function apiChecks(startedAt: Date) {
  const health = await fetch(`${API}/api/health`).then((r) => r.json() as any);
  if (health.ai !== 'mock') {
    console.log('FAIL  the server under test must run with AI_MOCK=1 (it reports ai=' + health.ai + '); skipping API checks to avoid real AI cost');
    failures++;
    return;
  }

  const fa = client(await tokenFor('faculty.a@parakh.demo'));
  const fb = client(await tokenFor('faculty.b@parakh.demo'));
  const st = client(await tokenFor('student1@parakh.demo'));

  check('student cannot create an assignment (403)', (await st('POST', '/faculty/assignments/drafts', { source: 'template', template_id: 'sql-joins-groupby' })).status === 403);
  check('student cannot list faculty assignments (403)', (await st('GET', '/faculty/assignments')).status === 403);

  const created = await fa('POST', '/faculty/assignments/drafts', { source: 'template', template_id: 'sql-joins-groupby' });
  check('create draft from template', created.status === 201 && !!created.body.id, JSON.stringify(created.body));
  const id = created.body.id;

  const got = await fa('GET', `/faculty/assignments/${id}`);
  check('draft loads with no problems', got.status === 200 && got.body.status === 'draft' && got.body.problems.length === 0);

  const draft: DraftDoc = got.body.draft;
  const broken = structuredClone(draft);
  broken.rubric[0].max_marks = 5;
  const saved = await fa('PUT', `/faculty/assignments/${id}/draft`, broken);
  check('autosave accepts a mid-edit draft and reports the mismatch', saved.status === 200 && saved.body.rubric_total === 11 && saved.body.problems.length > 0);

  const myCohorts = (await fa('GET', '/faculty/cohorts')).body as any[];
  const da = myCohorts.find((c) => c.domain === 'DA');
  const otherCohort = ((await fb('GET', '/faculty/cohorts')).body as any[]).find((c) => c.domain === 'FSD');
  const future = new Date(Date.now() + 3 * 86400_000).toISOString();

  const mismatch = await fa('POST', `/faculty/assignments/${id}/publish`, { cohort_ids: [da.id], deadline: future, late_policy: 'penalty' });
  check('publish refused while the rubric does not add up (400)', mismatch.status === 400 && /add up to 11/.test(mismatch.body.error), mismatch.body.error);

  const fixed = await fa('PUT', `/faculty/assignments/${id}/draft`, draft);
  check('fixed draft saves with no problems', fixed.status === 200 && fixed.body.problems.length === 0);

  const foreign = await fa('POST', `/faculty/assignments/${id}/publish`, { cohort_ids: [otherCohort.id], deadline: future, late_policy: 'penalty' });
  check("faculty cannot publish to another faculty's cohort (403)", foreign.status === 403, foreign.body.error);

  const past = await fa('POST', `/faculty/assignments/${id}/publish`, { cohort_ids: [da.id], deadline: new Date(Date.now() - 3600_000).toISOString(), late_policy: 'none' });
  check('deadline in the past is refused (400)', past.status === 400);

  const pub = await fa('POST', `/faculty/assignments/${id}/publish`, { cohort_ids: [da.id], deadline: future, late_policy: 'penalty' });
  check('publish to own cohort', pub.status === 200 && pub.body.students === da.student_ids.length, `students=${pub.body.students}`);

  const rows = await pool.query(
    `select a.status, a.late_policy, a.late_penalty_pct_per_day::float as pct,
            (select count(*) from public.rubric_criteria where assignment_id = a.id)::int as criteria,
            (select count(*) from public.sql_questions where assignment_id = a.id)::int as questions,
            (select count(*) from public.assignment_cohorts where assignment_id = a.id)::int as cohorts
       from public.assignments a where a.id = $1`,
    [id],
  );
  const r = rows.rows[0];
  check('published rows written (rubric, SQL questions, cohort, late policy)', r.status === 'published' && r.criteria === 4 && r.questions === 5 && r.cohorts === 1 && r.late_policy === 'allow' && r.pct === 10, JSON.stringify(r));

  check('published assignment can no longer be edited (409)', (await fa('PUT', `/faculty/assignments/${id}/draft`, draft)).status === 409);

  const list = await fa('GET', '/faculty/assignments');
  const item = (list.body as any[]).find((x) => x.id === id);
  check('list shows it with 0 / N submitted', !!item && item.submitted === 0 && item.students === da.student_ids.length && item.cohorts[0].id === da.id);

  check("other faculty can't open it (404)", (await fb('GET', `/faculty/assignments/${id}`)).status === 404);

  const gen = await fa('POST', '/faculty/assignments/drafts', { source: 'prompt', prompt: 'SQL on joins and GROUP BY, 5 questions', submission_type: 'sql', total_marks: 20, domain: 'DA' });
  check('AI generate (mocked) creates a valid draft', gen.status === 201 && gen.body.ai?.mock === true, JSON.stringify(gen.body).slice(0, 200));
  const genGot = await fa('GET', `/faculty/assignments/${gen.body.id}`);
  check('generated draft adds up to the requested total', genGot.body.problems?.length === 0 && genGot.body.draft.total_marks === 20);

  const before = (await pool.query(`select count(*)::int n from public.assignments where created_by = (select id from public.profiles where email = 'faculty.a@parakh.demo')`)).rows[0].n;
  const badTotal = await fa('POST', '/faculty/assignments/drafts', { source: 'prompt', prompt: 'SQL practice [mock:bad-total]', submission_type: 'sql', total_marks: 10, domain: 'DA' });
  check('AI draft whose marks do not add up: clear error after one retry (422)', badTotal.status === 422 && /add up/.test(badTotal.body.error), badTotal.body.error);
  const badJson = await fa('POST', '/faculty/assignments/drafts', { source: 'prompt', prompt: 'SQL practice [mock:bad-json]', submission_type: 'sql', total_marks: 10, domain: 'DA' });
  check('AI answer that is not valid JSON: clear error (422)', badJson.status === 422 && /JSON/.test(badJson.body.error), badJson.body.error);
  const after = (await pool.query(`select count(*)::int n from public.assignments where created_by = (select id from public.profiles where email = 'faculty.a@parakh.demo')`)).rows[0].n;
  check('failed generations save nothing', before === after);

  const short = await fa('POST', '/faculty/assignments/drafts', { source: 'prompt', prompt: 'sql', submission_type: 'sql', total_marks: 10, domain: 'DA' });
  check('too-short prompt gives a readable 400', short.status === 400 && /^Describe the assignment in at least 15 characters/.test(short.body.error), short.body.error);

  // Cleanup: everything faculty A/B created during this run.
  await pool.query(
    `delete from public.notifications where type = 'assignment_published' and created_at >= $1`,
    [startedAt],
  );
  const del = await pool.query(
    `delete from public.assignments where created_at >= $1
        and created_by in (select id from public.profiles where email in ('faculty.a@parakh.demo', 'faculty.b@parakh.demo'))`,
    [startedAt],
  );
  console.log(`      cleaned up ${del.rowCount} test assignment(s)`);
}

async function main() {
  const startedAt = new Date(Date.now() - 1000);
  unitChecks();
  await templateSqlCheck();
  await apiChecks(startedAt);
  await pool.end();
  console.log(failures ? `\n${failures} check(s) failed.` : '\nAll assignment checks passed.');
  process.exit(failures ? 1 : 0);
}

main().catch(async (e) => {
  console.error(e);
  await pool.end().catch(() => {});
  process.exit(1);
});
