// End-to-end check of the admin API against a running server.
// Run: npm run test:admin -w server [-- http://localhost:4000]
// Uses the demo admin, then runs a demo reset at the end so nothing it created is left behind.
import { createClient } from '@supabase/supabase-js';
import { env } from '../env.js';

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

async function main() {
  const admin = client(await tokenFor('admin@parakh.demo'));
  const faculty = client(await tokenFor('faculty.a@parakh.demo'));

  const forbidden = await faculty('GET', '/admin/cohorts');
  check('faculty cannot use admin API (403)', forbidden.status === 403);

  const ov = await admin('GET', '/admin/overview');
  check('overview', ov.status === 200 && ov.body.cohorts === 4 && ov.body.students === 58, JSON.stringify(ov.body));

  const created = await admin('POST', '/admin/cohorts', { name: 'Test cohort E2E', domain: 'DA', program: 'ioi', start_date: '2026-06-01' });
  check('create cohort (marked demo)', created.status === 201 && created.body.is_demo === true);
  const cohortId = created.body.id;

  const bad = await admin('POST', '/admin/cohorts', { name: 'x', domain: 'DA', program: 'ioi' });
  check('validation error is readable (400)', bad.status === 400 && /^Name/.test(bad.body.error), bad.body.error);

  const edited = await admin('PATCH', `/admin/cohorts/${cohortId}`, { name: 'Test cohort E2E (edited)', domain: 'DS', program: 'skills', start_date: null });
  check('edit cohort', edited.status === 200 && edited.body.domain === 'DS');

  const users = await admin('GET', '/admin/users');
  const someStudents = users.body.filter((u: any) => u.role === 'student').slice(0, 3).map((u: any) => u.id);
  const someFaculty = users.body.filter((u: any) => u.role === 'faculty').slice(0, 1).map((u: any) => u.id);
  check('list users', users.status === 200 && users.body.length === 66, `count=${users.body.length}`);

  const addS = await admin('POST', `/admin/cohorts/${cohortId}/members`, { role: 'student', user_ids: someStudents });
  check('add 3 students', addS.status === 200 && addS.body.added === 3);
  const addF = await admin('POST', `/admin/cohorts/${cohortId}/members`, { role: 'faculty', user_ids: someFaculty });
  check('add 1 faculty', addF.status === 200 && addF.body.added === 1);
  const wrongRole = await admin('POST', `/admin/cohorts/${cohortId}/members`, { role: 'faculty', user_ids: someStudents });
  check('adding a student as faculty is refused (400)', wrongRole.status === 400);

  const detail = await admin('GET', `/admin/cohorts/${cohortId}`);
  check('cohort detail', detail.status === 200 && detail.body.students.length === 3 && detail.body.faculty.length === 1);

  const removed = await admin('DELETE', `/admin/cohorts/${cohortId}/members/${someStudents[0]}`);
  check('remove a student', removed.status === 200);

  const newUser = await admin('POST', '/admin/users', {
    name: 'Test Student E2E',
    email: 'e2e.student@parakh.demo',
    role: 'student',
    cohort_ids: [cohortId],
  });
  check('create user with cohort (one-time password returned)', newUser.status === 201 && typeof newUser.body.temp_password === 'string');
  const dupe = await admin('POST', '/admin/users', { name: 'Dupe', email: 'student1@parakh.demo', role: 'student' });
  check('duplicate email refused (409)', dupe.status === 409);
  const headNoScope = await admin('POST', '/admin/users', { name: 'Head X', email: 'headx@parakh.demo', role: 'head' });
  check('Round 10: the retired head role is refused (400)', headNoScope.status === 400);

  const reset = await admin('POST', '/admin/reset-demo', { confirm: 'RESET' });
  check('reset demo data', reset.status === 200 && reset.body.extraDemoUsersRemoved === 1, JSON.stringify(reset.body));
  const after = await admin('GET', '/admin/cohorts');
  check('demo-created cohort removed by reset', after.body.length === 4 && !after.body.some((c: any) => c.id === cohortId));
}

main()
  .catch((err) => {
    console.error(err.message);
    failures++;
  })
  .finally(() => {
    console.log(failures === 0 ? '\nAll admin checks passed.' : `\n${failures} check(s) FAILED.`);
    process.exit(failures === 0 ? 0 : 1);
  });
