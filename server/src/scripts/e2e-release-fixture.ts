// A throwaway SQL assignment with one AI draft for the Playwright release spec (round 3 P1-3).
// create → prints {"assignment","submission"}; drop <assignment id> → deletes it and everything hanging off it.
// The deadline has passed (no "before the deadline" dialog). Same shape as test-release's fixture.
// Run from server/: npx tsx src/scripts/e2e-release-fixture.ts create | drop <id>
process.env.JOB_QUEUE = 'test-inproc';
// Test rows (is_test): hidden from the live product, and the only rows drop may delete.
process.env.TEST_DATA = '1';

const { pool } = await import('../lib/db.js');
const { findTemplate } = await import('../assignments/templates.js');

const one = async (sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows[0];

async function create(future = false) {
  const t = findTemplate('sql-joins-groupby')!;
  const fa = (await one(`select id from public.profiles where email = 'faculty.a@parakh.demo'`)).id;
  const s3 = (await one(`select id from public.profiles where email = 'student3@parakh.demo'`)).id;
  const cohort = (await one(`select id from public.cohorts where is_demo and domain = 'DA' order by start_date limit 1`)).id;
  const a = await one(
    `insert into public.assignments (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks,
        status, deadline, late_policy, late_penalty_pct_per_day, concern_window_days, type_config, sql_schema, sql_seed, published_at, is_demo, is_test)
     values ($1, '[e2e-release] Sales SQL', $2, 'DA', 'sql', 'template', $3, $4, 'published', now() + ($7 || ' hours')::interval, 'allow', 10, 7, '{}', $5, $6, now() - interval '2 days', true, true) returning id`,
    // Round 5: --future puts the deadline 3 days ahead (for "Release after the deadline").
    [fa, t.draft.problem_statement, t.draft, t.draft.total_marks, t.draft.sql_schema ?? '', t.draft.sql_seed ?? '', future ? '72' : '-1'],
  );
  const rubric: { id: string; name: string; max_marks: number }[] = [];
  for (const [i, c] of t.draft.rubric.entries()) {
    const r = await one(`insert into public.rubric_criteria (assignment_id, name, description, max_marks, levels, position) values ($1,$2,$3,$4,$5,$6) returning id`, [
      a.id, c.name, c.description, c.max_marks, JSON.stringify(c.levels), i,
    ]);
    rubric.push({ id: r.id, name: c.name, max_marks: c.max_marks });
  }
  await pool.query(`insert into public.assignment_cohorts (assignment_id, cohort_id) values ($1, $2)`, [a.id, cohort]);
  const ai = {
    relevance: 'relevant',
    requirements: [],
    relevance_note: '',
    criteria: rubric.map((r) => ({ criterion_id: r.id, name: r.name, marks: Math.max(r.max_marks - 1, 0), max_marks: r.max_marks, reason: `The work meets most of ${r.name}.`, evidence: [], confidence: 'high', notes: [] })),
    total: rubric.reduce((s, r) => s + Math.max(r.max_marks - 1, 0), 0),
    max_total: rubric.reduce((s, r) => s + r.max_marks, 0),
    strengths: ['Clean joins.'],
    improvements: ['Name the columns.'],
    confidence: 'high',
    confidence_reasons: [],
    flags: [],
    badge: 'verified',
  };
  const s = await one(
    `insert into public.submissions (assignment_id, student_id, cohort_id, type, file_paths, sql_answers, status, is_latest, is_late, late_penalty_pct, receipt_code, checks, submitted_at)
     values ($1, $2, $3, 'sql', '[]', $4, 'ai_draft_ready', true, false, 0, 'PK-E' || substr(md5(random()::text), 1, 6), '[]', now() - interval '1 day') returning id`,
    [a.id, s3, cohort, JSON.stringify([{ label: 'Q1', query: 'select 1' }])],
  );
  await pool.query(`insert into public.evaluations (submission_id, ai_result, total_ai, confidence, badge, flags, model) values ($1, $2, $3, 'high', 'verified', '[]', 'mock')`, [
    s.id, JSON.stringify(ai), ai.total,
  ]);
  return { assignment: a.id as string, submission: s.id as string, first_criterion: rubric[0].name, first_max: rubric[0].max_marks };
}

try {
  if (process.argv[2] === 'create') console.log(JSON.stringify(await create(process.argv.includes('--future'))));
  else if (process.argv[2] === 'drop' && process.argv[3]) await (await import('./testCleanup.js')).deleteTestAssignments([process.argv[3]]);
  else throw new Error('Use: create | drop <assignment id>');
} finally {
  await pool.end();
}
