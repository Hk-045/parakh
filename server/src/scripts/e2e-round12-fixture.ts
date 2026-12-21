// Round 12A Playwright fixture (round12.spec): test rows only, and the people it makes (emails *.<run>@r12test.parakh.dev).
// create <run> → prints {"run","batchA","batchA_name","batchB","batchB_name","batchC","batchC_name","archived","archived_name",
//   "s1","s1_name","s2","s2_name","multi","multi_name","faculty","faculty_name","oldest_assignment","oldest_title","failed_title"}
//   batchA      active DA batch (faculty A + the test faculty), students s1, s2, s3 (s3 has no work: removed and added back)
//   batchB      active DA batch with a long name; the multi-batch student is in A and B, and missed two closed
//               assignments in B only (so the Overview item must link to B, not A)
//   archived    an archived batch with faculty A in it (Add faculty / Remove are off)
//   faculty     a test faculty member with one closed assignment in A; s1's AI draft has waited 8 days (oldest review),
//               s2's evaluation failed (a long assignment title, for the failed-evaluations modal)
// drop <run> → deletes all of it. Run from server/: npx tsx src/scripts/e2e-round12-fixture.ts create <run> | drop <run>
process.env.JOB_QUEUE = 'test-inproc';
process.env.TEST_DATA = '1';

const { pool } = await import('../lib/db.js');
const { supabaseAdmin } = await import('../lib/supabase.js');
const { env } = await import('../env.js');
const { findTemplate } = await import('../assignments/templates.js');
const { deleteTestAssignments } = await import('./testCleanup.js');

const one = async (sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows[0];
const mail = (n: string, run: string) => `${n}.${run}@r12test.parakh.dev`;

async function person(role: 'student' | 'faculty', name: string, email: string) {
  const { data, error } = await supabaseAdmin.auth.admin.createUser({ email, password: env.DEMO_PASSWORD, email_confirm: true, user_metadata: { name, is_demo: true } });
  if (error || !data.user) throw new Error(`createUser ${email}: ${error?.message}`);
  // is_demo so the demo admin sees them; demo_login false keeps them out of the persona switcher.
  await pool.query(`insert into public.profiles (id, name, email, role, is_demo, demo_login, domains) values ($1, $2, $3, $4, true, false, $5)`, [
    data.user.id, name, email, role, role === 'faculty' ? ['DA'] : [],
  ]);
  return data.user.id as string;
}

async function batch(name: string, archived = false) {
  return (
    await one(
      `insert into public.cohorts (name, domain, program, start_date, is_demo, is_test, archived_at) values ($1, 'DA', 'ioi', current_date - 60, true, true, $2) returning id`,
      [name, archived ? new Date() : null],
    )
  ).id as string;
}

async function assignment(title: string, faculty: string, cohort: string, deadlineDays: number) {
  const t = findTemplate('sql-joins-groupby')!;
  const a = await one(
    `insert into public.assignments (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks,
        status, deadline, late_policy, late_penalty_pct_per_day, concern_window_days, type_config, sql_schema, sql_seed, published_at, is_demo, is_test)
     values ($1, $2, $3, 'DA', 'sql', 'template', $4, $5, 'published', now() + ($8 || ' days')::interval, 'allow', 10, 7, '{}', $6, $7, now() - interval '20 days', true, true) returning id`,
    [faculty, title, t.draft.problem_statement, t.draft, t.draft.total_marks, t.draft.sql_schema ?? '', t.draft.sql_seed ?? '', String(deadlineDays)],
  );
  for (const [i, c] of t.draft.rubric.entries()) {
    await pool.query(`insert into public.rubric_criteria (assignment_id, name, description, max_marks, levels, position) values ($1,$2,$3,$4,$5,$6)`, [
      a.id, c.name, c.description, c.max_marks, JSON.stringify(c.levels), i,
    ]);
  }
  await pool.query(`insert into public.assignment_cohorts (assignment_id, cohort_id) values ($1, $2)`, [a.id, cohort]);
  return a.id as string;
}

async function submission(assignmentId: string, student: string, cohort: string, status: string, daysAgo: number) {
  const s = await one(
    `insert into public.submissions (assignment_id, student_id, cohort_id, type, file_paths, sql_answers, status, is_latest, is_late, late_penalty_pct, receipt_code, checks, submitted_at)
     values ($1, $2, $3, 'sql', '[]', $4, $5, true, false, 0, 'PK-T' || substr(md5(random()::text), 1, 6), '[]', now() - ($6 || ' days')::interval) returning id`,
    [assignmentId, student, cohort, JSON.stringify([{ label: 'Q1', query: 'select 1' }]), status, String(daysAgo)],
  );
  if (status === 'ai_draft_ready') {
    await pool.query(`insert into public.evaluations (submission_id, ai_result, total_ai, confidence, badge, flags, model, created_at) values ($1, '{}', 0, 'high', 'verified', '[]', 'mock', now() - ($2 || ' days')::interval)`, [
      s.id, String(daysAgo),
    ]);
  }
  return s.id as string;
}

async function create(run: string) {
  const fa = (await one(`select id from public.profiles where email = 'faculty.a@parakh.demo'`)).id as string;
  const out: Record<string, string> = { run };
  out.batchA_name = `[test-r12-${run}] DA batch`;
  out.batchB_name = `[test-r12-${run}] IOI Data Analytics with a very long batch name – Batch February 2026`;
  out.archived_name = `[test-r12-${run}] Archived batch`;
  out.batchA = await batch(out.batchA_name);
  out.batchB = await batch(out.batchB_name);
  out.archived = await batch(out.archived_name, true);

  out.faculty_name = `R12 Faculty ${run}`;
  out.faculty = await person('faculty', out.faculty_name, mail('faculty', run));
  out.s1_name = `R12 Student One ${run}`;
  out.s2_name = `R12 Student Two ${run}`;
  out.multi_name = `R12 Multi ${run}`;
  out.s3_name = `R12 Student Three ${run}`;
  out.s1 = await person('student', out.s1_name, mail('s1', run));
  out.s2 = await person('student', out.s2_name, mail('s2', run));
  out.multi = await person('student', out.multi_name, mail('multi', run));
  out.s3 = await person('student', out.s3_name, mail('s3', run));

  for (const [c, f] of [[out.batchA, fa], [out.batchA, out.faculty], [out.batchB, fa], [out.archived, fa]]) {
    await pool.query(`insert into public.cohort_faculty (cohort_id, faculty_id) values ($1, $2)`, [c, f]);
  }
  const enrol = (c: string, s: string) => pool.query(`insert into public.cohort_students (cohort_id, student_id, enrolled_at) values ($1, $2, now() - interval '50 days')`, [c, s]);
  await enrol(out.batchA, out.s1);
  await enrol(out.batchA, out.s2);
  await enrol(out.batchA, out.multi);
  await enrol(out.batchA, out.s3);
  await enrol(out.batchB, out.multi);
  await enrol(out.archived, out.s2);

  // The test faculty's closed assignment in A: s1 waiting 8 days (oldest review), s2 failed, multi submitted and waiting 1 day.
  out.failed_title = `[test-r12-${run}] Customer churn prediction with a long title that has to wrap inside the modal`;
  out.oldest_title = out.failed_title;
  out.oldest_assignment = await assignment(out.failed_title, out.faculty, out.batchA, -9);
  await submission(out.oldest_assignment, out.s1, out.batchA, 'ai_draft_ready', 8);
  const failedSub = await submission(out.oldest_assignment, out.s2, out.batchA, 'needs_manual_review', 3);
  // Round 12C: the reason the worker stores when it gives up (jobs/worker.ts), shown instead of a generic line.
  out.failed_reason = "We couldn't read this submission after 3 tries because of a problem on our side.";
  await pool.query(`update public.submissions set manual_review_reason = $2 where id = $1`, [failedSub, out.failed_reason]);
  await submission(out.oldest_assignment, out.multi, out.batchA, 'ai_draft_ready', 1);

  // Two closed assignments in B that the multi-batch student missed (the issue is in B).
  await assignment(`[test-r12-${run}] B closed one`, fa, out.batchB, -5);
  await assignment(`[test-r12-${run}] B closed two`, fa, out.batchB, -4);
  return out;
}

async function drop(run: string) {
  const { rows: cs } = await pool.query<{ id: string }>(`select id from public.cohorts where is_test and name like $1`, [`[test-r12-${run}]%`]);
  const cohortIds = cs.map((c) => c.id);
  const { rows: as } = await pool.query<{ id: string }>(`select id from public.assignments where is_test and title like $1`, [`[test-r12-${run}]%`]);
  await deleteTestAssignments(as.map((a) => a.id));
  const { rows: people } = await pool.query<{ id: string }>(`select id from public.profiles where email like $1`, [`%.${run}@r12test.parakh.dev`]);
  const ids = people.map((p) => p.id);
  if (ids.length) {
    await pool.query(`delete from public.notifications where user_id = any($1::uuid[])`, [ids]);
    await pool.query(`delete from public.cohort_students where student_id = any($1::uuid[])`, [ids]);
    await pool.query(`delete from public.cohort_faculty where faculty_id = any($1::uuid[])`, [ids]);
    await pool.query(`delete from public.profiles where id = any($1::uuid[])`, [ids]);
    for (const id of ids) await supabaseAdmin.auth.admin.deleteUser(id).catch(() => undefined);
  }
  if (cohortIds.length) {
    await pool.query(`delete from public.cohort_students where cohort_id = any($1::uuid[])`, [cohortIds]);
    await pool.query(`delete from public.cohort_faculty where cohort_id = any($1::uuid[])`, [cohortIds]);
    await pool.query(`delete from public.cohorts where id = any($1::uuid[]) and is_test`, [cohortIds]);
  }
  console.log(JSON.stringify({ batches: cohortIds.length, assignments: as.length, people: ids.length }));
}

try {
  if (process.argv[2] === 'create' && process.argv[3]) console.log(JSON.stringify(await create(process.argv[3])));
  else if (process.argv[2] === 'drop' && process.argv[3]) await drop(process.argv[3]);
  else throw new Error('Use: create <run> | drop <run>');
} finally {
  await pool.end();
}
