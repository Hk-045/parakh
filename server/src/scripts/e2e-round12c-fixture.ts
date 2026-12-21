// Round 12C Playwright fixture (round12c.spec): the Round 12B test world (round12b-data.ts: test batches, test faculty
// F1 and test students, all is_test / *.<run>@r12btest.parakh.dev), plus two changes on its own rows only:
//   hari   released result whose review window closed 2 days ago (released 9 days ago)
//   multi  released result whose open review request (concern) was raised 4 days ago (waited 3+ days)
// Run from server/: npx tsx src/scripts/e2e-round12c-fixture.ts create <run> | drop <run>
process.env.JOB_QUEUE = 'test-inproc';
const { create, drop, pool } = await import('./round12b-data.js');
try {
  if (process.argv[2] === 'create' && process.argv[3]) {
    const out = await create(process.argv[3]);
    await pool.query(
      `update public.evaluations set released_at = now() - interval '9 days', concerns_close_at = now() - interval '2 days' where submission_id = $1`,
      [out.subs.hari],
    );
    await pool.query(`update public.concerns set created_at = now() - interval '4 days' where id = $1`, [out.concern]);
    console.log(JSON.stringify(out));
  } else if (process.argv[2] === 'drop' && process.argv[3]) console.log(JSON.stringify(await drop(process.argv[3])));
  else throw new Error('Use: create <run> | drop <run>');
} finally {
  await pool.end();
}
