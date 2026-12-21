// Round 12B Playwright fixture (round12b.spec): see round12b-data.ts for what it makes.
// Run from server/: npx tsx src/scripts/e2e-round12b-fixture.ts create <run> | drop <run>
process.env.JOB_QUEUE = 'test-inproc';
const { create, drop, pool } = await import('./round12b-data.js');
try {
  if (process.argv[2] === 'create' && process.argv[3]) console.log(JSON.stringify(await create(process.argv[3])));
  else if (process.argv[2] === 'drop' && process.argv[3]) console.log(JSON.stringify(await drop(process.argv[3])));
  else throw new Error('Use: create <run> | drop <run>');
} finally {
  await pool.end();
}
