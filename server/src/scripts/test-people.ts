// Round 10 phase 2: People, CSV import, permissions and deactivation, against a running API (mock AI is fine).
// Run: ALLOW_SHARED_DB_TESTS=1 npm run test:people -w server [-- http://localhost:4011]
// Creates its own throwaway batches ([test-r10-…], is_test) and people (@r10test.parakh.dev) as the demo admin and
// removes all of them at the end. It never touches existing demo assignments, submissions or users.
import { createClient } from '@supabase/supabase-js';
import { env } from '../env.js';
import { pool } from '../lib/db.js';
import { supabaseAdmin } from '../lib/supabase.js';
import { MAX_IMPORT_ROWS } from '../lib/csvImport.js';

const API = (process.argv[2] || `http://localhost:${env.PORT}`).replace(/\/$/, '');
const RUN = Date.now().toString(36);
const MAIL = (n: string) => `${n}.${RUN}@r10test.parakh.dev`;

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}

async function token(email: string): Promise<string | null> {
  const anon = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const { data } = await anon.auth.signInWithPassword({ email, password: env.DEMO_PASSWORD });
  return data.session?.access_token ?? null;
}

async function call(tok: string | null, method: string, path: string, body?: unknown) {
  const res = await fetch(`${API}/api${path}`, {
    method,
    headers: { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const json: any = await res.json().catch(() => ({}));
  return { status: res.status, body: json };
}

const batchIds: string[] = [];

async function cleanup() {
  const { rows } = await pool.query<{ id: string }>(`select id from public.profiles where email like $1`, [`%.${RUN}@r10test.parakh.dev`]);
  const ids = rows.map((r) => r.id);
  if (ids.length) {
    await pool.query(`delete from public.notifications where user_id = any($1::uuid[])`, [ids]);
    await pool.query(`delete from public.profiles where id = any($1::uuid[])`, [ids]); // memberships cascade
    for (const id of ids) await supabaseAdmin.auth.admin.deleteUser(id).catch(() => undefined);
  }
  if (batchIds.length) {
    await pool.query(`delete from public.cohort_students where cohort_id = any($1::uuid[])`, [batchIds]);
    await pool.query(`delete from public.cohort_faculty where cohort_id = any($1::uuid[])`, [batchIds]);
    await pool.query(`delete from public.cohorts where id = any($1::uuid[]) and name like '[test-r10-%'`, [batchIds]);
  }
  console.log(`cleanup: ${ids.length} test people, ${batchIds.length} test batches removed`);
}

async function main() {
  const up = await fetch(`${API}/api/health`).then((r) => r.ok).catch(() => false);
  check(`API reachable at ${API}`, up);
  if (!up) return;

  const admin = await token('admin@parakh.demo');
  const student = await token('student1@parakh.demo');
  const faculty = await token('faculty.a@parakh.demo');
  check('demo admin, faculty and student sign in', !!admin && !!student && !!faculty);
  if (!admin || !student || !faculty) return;

  // ---- Permissions: every admin and people endpoint refuses non-admins on the server --------------------------
  const adminOnly: [string, string, unknown?][] = [
    ['GET', '/admin/overview'],
    ['GET', '/admin/reports/batches'],
    ['GET', '/admin/reports/faculty'],
    ['GET', '/admin/people/students'],
    ['GET', '/admin/people/faculty'],
    ['GET', '/admin/people/batches'],
    ['POST', '/admin/people', { role: 'student', name: 'X', email: 'x@example.com' }],
    ['POST', '/admin/people/import/preview', { csv: 'name,email,batch\n' }],
    ['POST', '/admin/people/import', { csv: 'name,email,batch\n' }],
    ['GET', '/admin/students/00000000-0000-0000-0000-000000000000'],
    ['POST', '/admin/cohorts', { name: 'x', domain: 'DA', program: 'ioi' }],
  ];
  for (const [m, path, body] of adminOnly) {
    const s = await call(student, m, path, body);
    const f = await call(faculty, m, path, body);
    const n = await call(null, m, path, body);
    check(`${m} ${path}: student ${s.status}, faculty ${f.status}, no token ${n.status}`, s.status === 403 && f.status === 403 && n.status === 401);
  }

  // ---- Batches: unique name per domain, archive ---------------------------------------------------------------
  const name = `[test-r10-${RUN}] Alpha`;
  const a = await call(admin, 'POST', '/admin/cohorts', { name, domain: 'DA', program: 'ioi', start_date: '2026-01-01' });
  const b = await call(admin, 'POST', '/admin/cohorts', { name, domain: 'DS', program: 'ioi', start_date: '2026-01-01' });
  if (a.body.id) batchIds.push(a.body.id);
  if (b.body.id) batchIds.push(b.body.id);
  check('create batch (DA) and same name in DS', a.status === 201 && b.status === 201, `${a.status}/${b.status}`);
  const dup = await call(admin, 'POST', '/admin/cohorts', { name: `  ${name.toUpperCase()} `, domain: 'DA', program: 'ioi' });
  check('same name, same domain (case/space) → 409 on name', dup.status === 409 && dup.body.details?.field === 'name', `${dup.status} ${dup.body.error}`);
  if (dup.body.id) batchIds.push(dup.body.id);
  const z = await call(admin, 'POST', '/admin/cohorts', { name: `[test-r10-${RUN}] Zeta`, domain: 'FSD', program: 'skills' });
  if (z.body.id) batchIds.push(z.body.id);
  const A = a.body.id as string;
  const B = b.body.id as string;

  // ---- People: create, validation ------------------------------------------------------------------------------
  const s1 = await call(admin, 'POST', '/admin/people', { role: 'student', name: 'Test Student One', email: MAIL('one'), cohort_ids: [A] });
  check('add student in batch A → 201, demo account', s1.status === 201 && s1.body.demo === true && s1.body.temp_password === null, `${s1.status} ${s1.body.error ?? ''}`);
  const again = await call(admin, 'POST', '/admin/people', { role: 'student', name: 'Again', email: MAIL('one').toUpperCase() });
  check('same email in capitals → 409 on email', again.status === 409 && again.body.details?.field === 'email', `${again.status}`);
  const bad = await call(admin, 'POST', '/admin/people', { role: 'student', name: 'Bad', email: 'not-an-email' });
  check('invalid email → 400 on email', bad.status === 400 && bad.body.details?.field === 'email', `${bad.status}`);
  const noName = await call(admin, 'POST', '/admin/people', { role: 'student', name: '', email: MAIL('noname') });
  check('missing name → 400 on name', noName.status === 400 && noName.body.details?.field === 'name', `${noName.status}`);
  const fac = await call(admin, 'POST', '/admin/people', { role: 'faculty', name: 'Test Faculty', email: MAIL('fac'), domains: ['DA'], cohort_ids: [A] });
  check('add faculty with domain and batch → 201', fac.status === 201, `${fac.status} ${fac.body.error ?? ''}`);
  const s1Id = s1.body.id as string;

  // ---- Deactivate: the next request is 401; switcher hides them; reactivate works -----------------------------
  const t1 = await token(MAIL('one'));
  check('new student signs in with the demo password', !!t1);
  const me1 = await call(t1, 'GET', '/me');
  check('new student /me → 200, sees batch A', me1.status === 200 && me1.body.cohorts?.some((c: { id: string }) => c.id === A), `${me1.status}`);
  let personas = await call(admin, 'GET', '/demo/personas');
  check('switcher lists the new active demo student', personas.body.items?.some((p: { id: string }) => p.id === s1Id));
  check('switcher has no head accounts', !personas.body.items?.some((p: { role: string }) => p.role === 'head'));
  const de = await call(admin, 'POST', `/admin/people/${s1Id}/deactivate`);
  check('deactivate → 200', de.status === 200);
  const after = await call(t1, 'GET', '/me');
  check('deactivated user, same token → 401', after.status === 401, `${after.status} ${after.body.error}`);
  personas = await call(admin, 'GET', '/demo/personas');
  check('switcher hides the deactivated student', !personas.body.items?.some((p: { id: string }) => p.id === s1Id));
  const self = await call(admin, 'GET', '/me');
  const selfDe = await call(admin, 'POST', `/admin/people/${self.body.profile?.id}/deactivate`);
  check('admin cannot deactivate themselves', selfDe.status === 400 || selfDe.status === 403, `${selfDe.status}`);

  // ---- CSV ----------------------------------------------------------------------------------------------------
  // s1 is inactive now; s2 is active in A; s3 is active, in no batch.
  const s2 = await call(admin, 'POST', '/admin/people', { role: 'student', name: 'Test Student Two', email: MAIL('two'), cohort_ids: [A] });
  const s3 = await call(admin, 'POST', '/admin/people', { role: 'student', name: 'Test Student Three', email: MAIL('three') });
  check('two more students for the CSV cases', s2.status === 201 && s3.status === 201);
  const csv = [
    'name,email,batch,domain',
    `New Person,${MAIL('new')},${name},DA`, // 2 new
    `Bad Mail,not-an-email,${name},DA`, // 3 invalid email
    `New Person,${MAIL('new').toUpperCase()},${name},DA`, // 4 duplicate in file
    `Nobody,${MAIL('nb')},No such batch,DA`, // 5 unknown batch
    `Ambig,${MAIL('amb')},${name},`, // 6 ambiguous batch
    `Prof,faculty.a@parakh.demo,${name},DA`, // 7 faculty email
    `Inactive,${MAIL('one')},${name},DA`, // 8 inactive
    `Two,${MAIL('two')},${name},DA`, // 9 already enrolled
    `Three,${MAIL('three')},${name},DS`, // 10 existing → add to batch B
    `"=HYPERLINK(""http://x"")",=bad@,${name},DA`, // 11 formula, invalid email → skipped
    `New Person,${MAIL('new')},${name},DS`, // 12 same new person, other batch → add to batch
  ].join('\n');
  const pv = await call(admin, 'POST', '/admin/people/import/preview', { csv });
  const st = (line: number) => pv.body.rows?.find((r: { line: number }) => r.line === line) as { status: string; label: string } | undefined;
  check('preview → 200', pv.status === 200, `${pv.status} ${pv.body.error ?? ''}`);
  const expect: [number, string, RegExp][] = [
    [2, 'new', /^New$/],
    [3, 'error', /invalid email/],
    [4, 'error', /duplicate in file/],
    [5, 'error', /unknown batch/],
    [6, 'error', /ambiguous batch/],
    [7, 'error', /faculty account/],
    [8, 'error', /inactive — reactivate first/],
    [9, 'already_enrolled', /Already enrolled/],
    [10, 'add_to_batch', /will add to batch/],
    [11, 'error', /invalid email/],
    [12, 'add_to_batch', /will add to batch/],
  ];
  for (const [line, status, label] of expect) {
    const r = st(line);
    check(`preview row ${line}: ${status} ${label}`, r?.status === status && label.test(r?.label ?? ''), `${r?.status} "${r?.label}"`);
  }
  const { rows: beforeImport } = await pool.query(`select count(*)::int as n from public.profiles where email = $1`, [MAIL('new')]);
  check('preview saved nothing', beforeImport[0].n === 0);

  const im = await call(admin, 'POST', '/admin/people/import', { csv });
  check('import: 3 added, 1 unchanged, 7 skipped', im.body.added === 3 && im.body.unchanged === 1 && im.body.skipped === 7, `${im.status} ${JSON.stringify({ a: im.body.added, u: im.body.unchanged, s: im.body.skipped, e: im.body.error })}`);
  const skippedCsv: string = im.body.skipped_csv ?? '';
  check("skipped rows CSV escapes formulas ('=HYPERLINK, '=bad@)", skippedCsv.includes(`"'=HYPERLINK(""http://x"")"`) && skippedCsv.includes(`'=bad@`), skippedCsv.split('\n')[10]);
  const { rows: newRows } = await pool.query(
    `select p.is_demo, p.demo_login, array_agg(cs.cohort_id::text order by cs.cohort_id) as batches
       from public.profiles p join public.cohort_students cs on cs.student_id = p.id where p.email = $1 group by p.id`,
    [MAIL('new')],
  );
  check('the new person exists once, demo, in both batches', newRows.length === 1 && newRows[0].is_demo && newRows[0].demo_login && newRows[0].batches.length === 2);
  const { rows: s3Rows } = await pool.query(`select count(*)::int as n from public.cohort_students where student_id = $1 and cohort_id = $2 and removed_at is null`, [s3.body.id, B]);
  check('existing student added to batch B', s3Rows[0].n === 1);
  const { rows: inactiveRows } = await pool.query(`select count(*)::int as n from public.cohort_students where student_id = $1`, [s1Id]);
  check('inactive student was not enrolled anywhere new', inactiveRows[0].n === 1);

  const im2 = await call(admin, 'POST', '/admin/people/import', { csv });
  check('same file again: 0 added, 4 unchanged, no duplicates', im2.body.added === 0 && im2.body.unchanged === 4, JSON.stringify({ a: im2.body.added, u: im2.body.unchanged }));
  const { rows: dupRows } = await pool.query(`select count(*)::int as n from public.profiles where lower(email) = lower($1)`, [MAIL('new')]);
  check('still one profile for the repeated email', dupRows[0].n === 1);

  const big = ['name,email,batch', ...Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `P${i},p${i}.${RUN}@r10test.parakh.dev,${name}`)].join('\n');
  const tooBig = await call(admin, 'POST', '/admin/people/import/preview', { csv: big });
  check(`${MAX_IMPORT_ROWS + 1} rows → 400 with a clear message`, tooBig.status === 400 && /2001 rows; the most is 2000/.test(tooBig.body.error ?? ''), tooBig.body.error);
  const exact = ['name,email,batch', ...Array.from({ length: MAX_IMPORT_ROWS }, (_, i) => `P${i},p${i}.${RUN}@r10test.parakh.dev,${name}`)].join('\n');
  const okBig = await call(admin, 'POST', '/admin/people/import/preview', { csv: exact });
  check(`${MAX_IMPORT_ROWS} rows → preview works`, okBig.status === 200 && okBig.body.rows?.length === MAX_IMPORT_ROWS, `${okBig.status}`);

  // ---- Remove from batch keeps history; archive --------------------------------------------------------------
  const rm = await call(admin, 'DELETE', `/admin/cohorts/${A}/members/${s2.body.id}`);
  const { rows: rmRows } = await pool.query(`select removed_at from public.cohort_students where student_id = $1 and cohort_id = $2`, [s2.body.id, A]);
  check('remove from batch → row kept with removed_at', rm.status === 200 && rmRows.length === 1 && rmRows[0].removed_at !== null);
  const back = await call(admin, 'POST', `/admin/cohorts/${A}/members`, { role: 'student', user_ids: [s2.body.id] });
  const { rows: backRows } = await pool.query(`select removed_at from public.cohort_students where student_id = $1 and cohort_id = $2`, [s2.body.id, A]);
  check('add back → same row, active again', back.status === 200 && back.body.added === 1 && backRows.length === 1 && backRows[0].removed_at === null);
  const ar = await call(admin, 'POST', `/admin/cohorts/${z.body.id}/archive`);
  const addArchived = await call(admin, 'POST', `/admin/cohorts/${z.body.id}/members`, { role: 'student', user_ids: [s2.body.id] });
  const reportList = await call(admin, 'GET', '/admin/reports/batches');
  check('archive → adding people refused, batch leaves the reports', ar.status === 200 && addArchived.status === 400 && !JSON.stringify(reportList.body).includes(z.body.id));

  // ---- Student profile ------------------------------------------------------------------------------------------
  const prof = await call(admin, 'GET', `/admin/students/${s2.body.id}`);
  check('student profile → 200 with batches and counts', prof.status === 200 && prof.body.student?.id === s2.body.id && Array.isArray(prof.body.history) && typeof prof.body.counts?.eligible === 'number', `${prof.status} ${prof.body.error ?? ''}`);
  const profFac = await call(admin, 'GET', `/admin/students/${fac.body.id}`);
  check('profile of a faculty id → 404', profFac.status === 404);
}

main()
  .catch((err) => {
    console.error(err);
    failures++;
  })
  .finally(async () => {
    await cleanup().catch((e) => {
      console.error('cleanup failed:', e.message);
      failures++;
    });
    console.log(failures === 0 ? '\nAll people checks passed.' : `\n${failures} check(s) FAILED.`);
    await pool.end();
    process.exit(failures === 0 ? 0 : 1);
  });
