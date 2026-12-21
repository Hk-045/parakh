// Round 13 Playwright fixture (round13.spec): the Round 12B test world (round12b-data.ts: test batches, test faculty
// F1/F2 and test students, all is_test / *.<run>@r12btest.parakh.dev). Nothing else is made here; drop(run) removes
// everything it made, also the submissions the spec adds to its own test assignments.
// Run from server/: npx tsx src/scripts/e2e-round13-fixture.ts create <run> | drop <run> | sub-status <submission id>
process.env.JOB_QUEUE = 'e2e-r13';
const { create, drop, pool } = await import('./round12b-data.js');
const { findTemplate } = await import('../assignments/templates.js');
try {
  if (process.argv[2] === 'create' && process.argv[3]) {
    const out = await create(process.argv[3]);
    // The open assignment gets the template's SQL questions (the Round 12B world has none), as in Round 12D.
    const qs = findTemplate('sql-joins-groupby')!.draft.questions ?? [];
    for (const [i, q] of qs.entries()) {
      await pool.query(`insert into public.sql_questions (assignment_id, label, prompt, reference_query, order_matters, position) values ($1,$2,$3,$4,$5,$6)`, [
        out.open, `Q${i + 1}`, q.prompt, q.reference_query ?? '', !!q.order_matters, i,
      ]);
    }
    out.open_questions = qs.map((_, i) => `Q${i + 1}`);
    console.log(JSON.stringify(out));
  } else if (process.argv[2] === 'drop' && process.argv[3]) console.log(JSON.stringify(await drop(process.argv[3])));
  else throw new Error('Use: create <run> | drop <run>');
} finally {
  await pool.end();
}
