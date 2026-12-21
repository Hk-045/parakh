// Round 13 #2: admin totals count only batches that are not archived, on isolated test rows (no server, no AI).
// Everything here is is_test, in batches made here, with people made here (emails *.<run>@r13test.parakh.dev),
// and it is deleted at the end, also when a check throws. Demo and live rows are never read into the numbers:
// the reports are called with the ids of the test batches only.
// Run: ALLOW_SHARED_DB_TESTS=1 npm run test:round13-db -w server
process.env.TEST_DATA = '1';

const { pool } = await import('../lib/db.js');
const { supabaseAdmin } = await import('../lib/supabase.js');
const { env } = await import('../env.js');
const { overview, facultyList, facultyReport, batchList } = await import('../lib/reports.js');
const { deleteTestAssignments } = await import('./testCleanup.js');

const RUN = Date.now().toString(36);
const TAG = `[test-r13-${RUN}]`;
const mail = (n: string) => `${n}.${RUN}@r13test.parakh.dev`;
let failures = 0;
let passes = 0;
function check(label: string, ok: boolean, detail: unknown = '') {
  if (ok) passes++;
  else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail !== '' ? `  (${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 300)})` : ''}`);
}
const one = async (sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows[0];

async function person(role: 'student' | 'faculty', name: string) {
  const email = mail(name.toLowerCase().replace(/\s+/g, '-'));
  const { data, error } = await supabaseAdmin.auth.admin.createUser({ email, password: env.DEMO_PASSWORD, email_confirm: true, user_metadata: { name, is_demo: true } });
  if (error || !data.user) throw new Error(`createUser ${email}: ${error?.message}`);
  await pool.query(`insert into public.profiles (id, name, email, role, is_demo, demo_login, domains) values ($1, $2, $3, $4, true, false, $5)`, [data.user.id, name, email, role, role === 'faculty' ? ['DA'] : []]);
  return data.user.id as string;
}
const batch = async (name: string) =>
  (await one(`insert into public.cohorts (name, domain, program, start_date, is_demo, is_test) values ($1, 'DA', 'ioi', current_date - 60, true, true) returning id`, [`${TAG} ${name}`])).id as string;
async function assignment(title: string, faculty: string, cohorts: string[], deadlineDays: number) {
  const a = await one(
    `insert into public.assignments (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks, status, deadline,
        late_policy, late_penalty_pct_per_day, concern_window_days, type_config, published_at, is_demo, is_test)
     values ($1, $2, 'Test task', 'DA', 'code', 'manual', '{}', 10, 'published', now() + ($3 || ' days')::interval, 'allow', 10, 7, '{}', now() - interval '20 days', true, true) returning id`,
    [faculty, `${TAG} ${title}`, String(deadlineDays)],
  );
  for (const c of cohorts) await pool.query(`insert into public.assignment_cohorts (assignment_id, cohort_id) values ($1, $2)`, [a.id, c]);
  return a.id as string;
}
const enrol = (cohort: string, student: string) => pool.query(`insert into public.cohort_students (cohort_id, student_id, enrolled_at) values ($1, $2, now() - interval '50 days')`, [cohort, student]);
const teach = (cohort: string, faculty: string) => pool.query(`insert into public.cohort_faculty (cohort_id, faculty_id) values ($1, $2)`, [cohort, faculty]);
async function submit(assignmentId: string, student: string, cohort: string, status: string, releaseAt: string | null = null) {
  const s = await one(
    `insert into public.submissions (assignment_id, student_id, cohort_id, type, file_paths, status, is_latest, is_late, late_penalty_pct, receipt_code, checks, submitted_at)
     values ($1, $2, $3, 'code', '[]', $4, true, false, 0, 'PK-T' || substr(md5(random()::text), 1, 6), '[]', now() - interval '6 days') returning id`,
    [assignmentId, student, cohort, status],
  );
  const result = { criteria: [{ criterion_id: 'c1', name: 'Work', marks: 7, max_marks: 10, reason: 'ok', evidence: [] }], total: 7, confidence: 'high', flags: [], strengths: [], improvements: [] };
  await pool.query(
    `insert into public.evaluations (submission_id, ai_result, final_result, total_ai, total_final, confidence, badge, flags, model, released_at, release_at)
     values ($1, $2, $2, 7, 7, 'high', 'ai_read', '[]', 'mock', $3, $4)`,
    [s.id, JSON.stringify(result), status === 'released' ? new Date(Date.now() - 2 * 86_400_000).toISOString() : null, releaseAt],
  );
}

async function drop() {
  const { rows: as } = await pool.query<{ id: string }>(`select id from public.assignments where is_test and title like $1`, [`${TAG}%`]);
  await deleteTestAssignments(as.map((a) => a.id));
  const { rows: people } = await pool.query<{ id: string }>(`select id from public.profiles where email like $1`, [`%.${RUN}@r13test.parakh.dev`]);
  const ids = people.map((p) => p.id);
  const { rows: cs } = await pool.query<{ id: string }>(`select id from public.cohorts where is_test and name like $1`, [`${TAG}%`]);
  const cohortIds = cs.map((c) => c.id);
  if (cohortIds.length) {
    await pool.query(`delete from public.cohort_students where cohort_id = any($1::uuid[])`, [cohortIds]);
    await pool.query(`delete from public.cohort_faculty where cohort_id = any($1::uuid[])`, [cohortIds]);
    await pool.query(`delete from public.cohorts where id = any($1::uuid[]) and is_test`, [cohortIds]);
  }
  if (ids.length) {
    await pool.query(`delete from public.notifications where user_id = any($1::uuid[])`, [ids]);
    await pool.query(`delete from public.profiles where id = any($1::uuid[])`, [ids]);
    for (const id of ids) await supabaseAdmin.auth.admin.deleteUser(id).catch(() => undefined);
  }
  return { assignments: as.length, people: ids.length, batches: cohortIds.length };
}

try {
  // Active batch A (faculty Neha-test, 3 students) and batch T (the one that gets archived: faculty Tara-test, 2 students).
  const neha = await person('faculty', 'Neha Test');
  const tara = await person('faculty', 'Tara Test');
  const s1 = await person('student', 'Student One');
  const s2 = await person('student', 'Student Two');
  const s3 = await person('student', 'Student Three');
  const t1 = await person('student', 'Archived One');
  const A = await batch('Active batch');
  const T = await batch('To archive');
  await teach(A, neha);
  await teach(T, tara);
  for (const s of [s1, s2, s3]) await enrol(A, s);
  for (const s of [t1, s1]) await enrol(T, s);
  // A: 2 assignments (one open, one closed). T: 3 assignments (open, closed with a waiting review, closed released).
  // Shared: one assignment given to A and T.
  const aOpen = await assignment('A open', neha, [A], 5);
  const aClosed = await assignment('A closed', neha, [A], -3);
  await submit(aClosed, s1, A, 'released');
  await submit(aClosed, s2, A, 'ai_draft_ready');
  await submit(aClosed, s3, A, 'reviewed', new Date(Date.now() + 2 * 86_400_000).toISOString());
  await assignment('T open', tara, [T], 5);
  const tClosed = await assignment('T closed', tara, [T], -4);
  await submit(tClosed, t1, T, 'ai_draft_ready');
  await assignment('T released', tara, [T], -10);
  const shared = await assignment('Shared', neha, [A, T], -2);
  await submit(shared, t1, T, 'ai_draft_ready');
  void aOpen;

  const ids = [A, T];
  const before = await overview(ids, true);
  {
    // Round 13 #19: one attention row per faculty member, with every reason (reviews waiting, results overdue, requests).
    const fac = before.attention.filter((x: any) => x.kind !== 'batch');
    const idsSeen = fac.map((x: any) => x.id);
    check('attention: one row per faculty member, never two', new Set(idsSeen).size === idsSeen.length, fac);
    check('attention: a grouped row names every kind and keeps one link', fac.every((x: any) => Array.isArray(x.kinds) && x.kinds.length >= 1 && x.kinds[0] === x.kind && x.reason.split('; ').length >= x.kinds.length && /^\/admin\/faculty\//.test(x.to)), fac);
  }
  check('before archive: 6 assignments, 2 open (A open, T open)', before.tiles.assignments === 6 && before.tiles.open_assignments === 2, before.tiles);
  check('before archive: waiting counts both batches (s2 in A, t1 twice in T)', before.tiles.waiting === 3, before.tiles);

  await pool.query(`update public.cohorts set archived_at = now() where id = $1`, [T]);
  const after = await overview(ids, true);
  check('archived: T-only assignments leave the totals (6 → 3: A open, A closed, Shared)', after.tiles.assignments === 3, after.tiles);
  check('archived: open count drops T open (2 → 1)', after.tiles.open_assignments === 1, after.tiles);
  check('archived: the shared assignment counts once, through the active batch', after.tiles.assignments === 3);
  check('archived: batches tile = 1, students tile = active batch students (3)', after.tiles.batches === 1 && after.tiles.students === 3, after.tiles);
  check('archived: active-batch reviews still count (s2 waiting), scheduled (s3) is not waiting', after.tiles.waiting === 1, after.tiles);
  const fl = await facultyList(ids, true);
  const sum = fl.items.reduce((n, f) => n + f.assignments, 0);
  check('faculty reports agree with Overview (sum of active faculty = Overview total here)', sum === after.tiles.assignments, { sum, items: fl.items.map((f) => [f.name, f.assignments]) });
  const taraRow = fl.items.find((f) => f.id === tara);
  check('faculty of only the archived batch: 0 assignments now', taraRow?.assignments === 0, taraRow);
  const taraReport = await facultyReport(ids, true, tara);
  check('faculty report of the archived batch faculty: no assignments listed', !!taraReport && taraReport.assignments.length === 0, taraReport?.assignments);
  const bl = await batchList(ids);
  check('batch list hides the archived batch (unchanged rule)', bl.items.length === 1 && bl.items[0].id === A);

  // Deactivating a faculty member keeps their active-batch work in Overview (outstanding reviews stay visible).
  await pool.query(`update public.profiles set deactivated_at = now() where id = $1`, [neha]);
  const deact = await overview(ids, true);
  check('deactivated faculty: Overview still counts their assignments and waiting reviews', deact.tiles.assignments === 3 && deact.tiles.waiting === 1, deact.tiles);
  check('deactivated faculty: not in the faculty list', !(await facultyList(ids, true)).items.some((f) => f.id === neha));
  await pool.query(`update public.profiles set deactivated_at = null where id = $1`, [neha]);

  // Removing a faculty member from an active batch keeps the batch's numbers.
  await pool.query(`delete from public.cohort_faculty where cohort_id = $1 and faculty_id = $2`, [A, neha]);
  const removed = await overview(ids, true);
  check('faculty removed from the active batch: Overview totals unchanged', removed.tiles.assignments === 3 && removed.tiles.open_assignments === 1 && removed.tiles.waiting === 1, removed.tiles);
  await teach(A, neha);

  await pool.query(`update public.cohorts set archived_at = null where id = $1`, [T]);
  const restored = await overview(ids, true);
  check('restore: totals come back exactly (6 · 2 open · 3 waiting)', JSON.stringify(restored.tiles) === JSON.stringify(before.tiles), { before: before.tiles, restored: restored.tiles });
} catch (e) {
  failures++;
  console.log('FAIL  threw:', (e as Error).stack);
} finally {
  const d = await drop().catch((e) => ({ error: (e as Error).message }));
  console.log('cleanup:', JSON.stringify(d));
  const left = await pool.query(`select count(*)::int as n from public.cohorts where name like $1`, [`${TAG}%`]);
  check('cleanup: no test batch left', left.rows[0].n === 0);
  await pool.end();
}
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
