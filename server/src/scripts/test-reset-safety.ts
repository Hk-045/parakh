// Proves that "Reset demo data" never touches real users or real data.
// Run: npm run test:reset-safety -w server   (creates its own test rows and removes them afterwards)
import { randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { env } from '../env.js';
import { pool } from '../lib/db.js';
import { supabaseAdmin } from '../lib/supabase.js';
import { resetDemoData } from '../seed/seed.js';

let failures = 0;
function check(label: string, ok: boolean) {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
}

async function createAuthUser(email: string) {
  const { data, error } = await supabaseAdmin.auth.admin.createUser({
    email,
    password: randomBytes(18).toString('base64url'),
    email_confirm: true,
  });
  if (error || !data.user) throw new Error(`createUser ${email}: ${error?.message}`);
  return data.user.id;
}

async function main() {
  const tag = randomBytes(3).toString('hex');
  const realEmail = `reset-safety-${tag}@example.com`;
  const extraDemoEmail = `extra-${tag}@parakh.demo`;

  // --- Arrange: one real user in a real cohort AND in a demo cohort, plus one extra demo user.
  const realId = await createAuthUser(realEmail);
  await pool.query(`insert into public.profiles (id, name, email, role, is_demo) values ($1, 'Real Test User', $2, 'student', false)`, [realId, realEmail]);
  const { rows: rc } = await pool.query<{ id: string }>(
    `insert into public.cohorts (name, domain, program, is_demo, is_test) values ($1, 'DA', 'ioi', false, false) returning id`,
    [`Real cohort ${tag}`],
  );
  const realCohortId = rc[0].id;
  await pool.query(`insert into public.cohort_students (cohort_id, student_id) values ($1, $2)`, [realCohortId, realId]);
  const { rows: dc } = await pool.query<{ id: string }>(`select id from public.cohorts where is_demo limit 1`);
  await pool.query(`insert into public.cohort_students (cohort_id, student_id) values ($1, $2)`, [dc[0].id, realId]);

  const extraId = await createAuthUser(extraDemoEmail);
  await pool.query(`insert into public.profiles (id, name, email, role, is_demo) values ($1, 'Extra Demo', $2, 'student', true)`, [extraId, extraDemoEmail]);

  try {
    // --- Act
    const summary = await resetDemoData();
    console.log('reset summary:', summary);

    // --- Assert: real data untouched
    const realAuth = await supabaseAdmin.auth.admin.getUserById(realId);
    check('real auth user still exists', !!realAuth.data.user && !realAuth.error);
    const { rows: rp } = await pool.query(`select name, is_demo from public.profiles where id = $1`, [realId]);
    check('real profile unchanged', rp.length === 1 && rp[0].name === 'Real Test User' && rp[0].is_demo === false);
    const { rows: rcm } = await pool.query(`select 1 from public.cohort_students where cohort_id = $1 and student_id = $2`, [realCohortId, realId]);
    check('real cohort + membership still exist', rcm.length === 1);

    // --- Assert: demo data restored, extra demo user removed
    const extraAuth = await supabaseAdmin.auth.admin.getUserById(extraId);
    check('extra demo user removed', !extraAuth.data.user);
    const { rows: counts } = await pool.query(
      `select (select count(*) from public.cohorts where is_demo)::int as cohorts,
              (select count(*) from public.profiles where is_demo)::int as profiles`,
    );
    check(`demo data restored (cohorts=${counts[0].cohorts}, profiles=${counts[0].profiles})`, counts[0].cohorts === 5 && counts[0].profiles === 69);

    // --- Assert: demo login works with the demo password
    const anon = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
    const login = await anon.auth.signInWithPassword({ email: 'student1@parakh.demo', password: env.DEMO_PASSWORD });
    check('student1 can log in with DEMO_PASSWORD', !login.error && !!login.data.session);

    // --- Assert: guard stops the reset if a seed email belongs to a real profile
    await pool.query(`update public.profiles set is_demo = false where email = 'student3@parakh.demo'`);
    let stopped = false;
    try {
      await resetDemoData();
    } catch (e) {
      stopped = (e as Error).message.startsWith('Reset stopped');
    }
    await pool.query(`update public.profiles set is_demo = true where email = 'student3@parakh.demo'`);
    check('reset refuses to run when a seed email belongs to a real user', stopped);

    // --- Audit P0-1: test data never reaches the live product.
    const demoCohort = (await pool.query(`select id from public.cohorts where is_demo order by start_date limit 1`)).rows[0].id;
    const faculty = (await pool.query(`select id from public.profiles where email = 'faculty.a@parakh.demo'`)).rows[0].id;
    const t = await pool.query<{ id: string; is_test: boolean }>(
      `insert into public.assignments (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks, status, is_demo)
       values ($1, '[test-reset] leftover', 'x', 'DA', 'sql', 'manual', '{}', 10, 'published', true) returning id, is_test`,
      [faculty],
    );
    await pool.query(`insert into public.assignment_cohorts (assignment_id, cohort_id) values ($1, $2)`, [t.rows[0].id, demoCohort]);
    check('a row a test process creates is marked is_test', t.rows[0].is_test === true);
    const { rows: demoAfter } = await pool.query(`select count(*)::int as n from public.cohorts where is_demo and is_test`);
    const { rows: notes } = await pool.query(`select count(*)::int as n from public.notifications where is_test and user_id in (select id from public.profiles where is_demo)`);
    check('the seed writes demo rows as real (not test) even from a test process', demoAfter[0].n === 0 && notes[0].n === 0);
    const { execFileSync } = await import('node:child_process');
    const childEnv = { ...process.env, AI_MOCK: '0', TEST_DATA: '' };
    const live = execFileSync(process.execPath, [
      '--import', 'tsx', '-e', "import('./src/lib/testData.ts').then((m) => process.stdout.write(m.hideTest('a')))",
    ], { env: childEnv, encoding: 'utf8' });
    check('a live (non-test) server hides test rows from its lists', live.trim() === 'and not a.is_test');
    await resetDemoData();
    const { rows: gone } = await pool.query(`select count(*)::int as n from public.assignments where id = $1`, [t.rows[0].id]);
    check('Reset demo data removes test leftovers', gone[0].n === 0);
  } finally {
    // --- Clean up our test rows
    await pool.query(`delete from public.cohorts where id = $1`, [realCohortId]);
    await supabaseAdmin.auth.admin.deleteUser(realId);
    await supabaseAdmin.auth.admin.deleteUser(extraId).catch(() => {});
  }

  console.log(failures === 0 ? '\nAll reset-safety checks passed.' : `\n${failures} check(s) FAILED.`);
}

main()
  .catch((err) => {
    console.error(err.message);
    failures++;
  })
  .finally(async () => {
    await pool.end();
    process.exit(failures === 0 ? 0 : 1);
  });
