// Round 10 Playwright fixture (admin10.spec): a throwaway demo batch taught by faculty A, with one OPEN and one
// CLOSED assignment. create → prints {"batch","batch_name","open","closed"}; drop <batch id> <run> → deletes the
// batch, its two assignments, and the people the spec created (emails *.<run>@r10test.parakh.dev).
// Run from server/: npx tsx src/scripts/e2e-admin10-fixture.ts create <run> | drop <batch id> <run>
process.env.JOB_QUEUE = 'test-inproc';
// Test rows (is_test): hidden from the live product, and the only rows drop may delete.
process.env.TEST_DATA = '1';

const { pool } = await import('../lib/db.js');
const { supabaseAdmin } = await import('../lib/supabase.js');
const { findTemplate } = await import('../assignments/templates.js');
const { deleteTestAssignments } = await import('./testCleanup.js');

const one = async (sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows[0];

async function assignment(title: string, deadlineHours: number, faculty: string, batch: string) {
  const t = findTemplate('sql-joins-groupby')!;
  const a = await one(
    `insert into public.assignments (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks,
        status, deadline, late_policy, late_penalty_pct_per_day, concern_window_days, type_config, sql_schema, sql_seed, published_at, is_demo, is_test)
     values ($1, $2, $3, 'DA', 'sql', 'template', $4, $5, 'published', now() + ($8 || ' hours')::interval, 'allow', 10, 7, '{}', $6, $7, now() - interval '5 days', true, true) returning id`,
    [faculty, title, t.draft.problem_statement, t.draft, t.draft.total_marks, t.draft.sql_schema ?? '', t.draft.sql_seed ?? '', String(deadlineHours)],
  );
  for (const [i, c] of t.draft.rubric.entries()) {
    await pool.query(`insert into public.rubric_criteria (assignment_id, name, description, max_marks, levels, position) values ($1,$2,$3,$4,$5,$6)`, [
      a.id, c.name, c.description, c.max_marks, JSON.stringify(c.levels), i,
    ]);
  }
  for (const [i, q] of (t.draft.questions ?? []).entries()) {
    await pool.query(`insert into public.sql_questions (assignment_id, label, prompt, reference_query, order_matters, position) values ($1,$2,$3,$4,$5,$6)`, [
      a.id, `Q${i + 1}`, q.prompt, q.reference_query ?? '', !!q.order_matters, i,
    ]).catch(() => undefined);
  }
  await pool.query(`insert into public.assignment_cohorts (assignment_id, cohort_id) values ($1, $2)`, [a.id, batch]);
  return a.id as string;
}

async function create(run: string) {
  const fa = (await one(`select id from public.profiles where email = 'faculty.a@parakh.demo'`)).id;
  const name = `[test-r10-e2e-${run}] DA batch`;
  const b = await one(`insert into public.cohorts (name, domain, program, start_date, is_demo, is_test) values ($1, 'DA', 'skills', current_date - 30, true, true) returning id`, [name]);
  await pool.query(`insert into public.cohort_faculty (cohort_id, faculty_id) values ($1, $2)`, [b.id, fa]);
  const open = await assignment(`[test-r10-e2e-${run}] Open task`, 72, fa, b.id);
  const closed = await assignment(`[test-r10-e2e-${run}] Closed task`, -48, fa, b.id);
  return { batch: b.id as string, batch_name: name, open, closed };
}

async function drop(batch: string, run: string) {
  const { rows: as } = await pool.query<{ id: string }>(
    `select a.id from public.assignments a join public.assignment_cohorts ac on ac.assignment_id = a.id where ac.cohort_id = $1 and a.is_test`,
    [batch],
  );
  await deleteTestAssignments(as.map((a) => a.id));
  const { rows: people } = await pool.query<{ id: string }>(`select id from public.profiles where email like $1`, [`%.${run}@r10test.parakh.dev`]);
  const ids = people.map((p) => p.id);
  if (ids.length) {
    await pool.query(`delete from public.notifications where user_id = any($1::uuid[])`, [ids]);
    await pool.query(`delete from public.profiles where id = any($1::uuid[])`, [ids]);
    for (const id of ids) await supabaseAdmin.auth.admin.deleteUser(id).catch(() => undefined);
  }
  await pool.query(`delete from public.cohort_students where cohort_id = $1`, [batch]);
  await pool.query(`delete from public.cohort_faculty where cohort_id = $1`, [batch]);
  await pool.query(`delete from public.cohorts where id = $1 and is_test and name like '[test-r10-e2e-%'`, [batch]);
  console.log(JSON.stringify({ assignments: as.length, people: ids.length }));
}

try {
  if (process.argv[2] === 'create' && process.argv[3]) console.log(JSON.stringify(await create(process.argv[3])));
  else if (process.argv[2] === 'drop' && process.argv[3] && process.argv[4]) await drop(process.argv[3], process.argv[4]);
  else throw new Error('Use: create <run> | drop <batch id> <run>');
} finally {
  await pool.end();
}
