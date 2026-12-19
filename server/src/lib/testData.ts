// Test data stays out of the live product (audit P0-1).
// A test process is a test script (src/scripts/test-*.ts, eval/golden), a server started with TEST_DATA=1,
// or a mock-AI server (AI_MOCK=1, the local server the suites call; refused on Render). Its database sessions set app.is_test = 'on', so every
// assignment, cohort and notification it creates is marked is_test (column default, migration 017).
// Every other process (the live server on Render) hides is_test rows from its lists.
const script = (process.argv[1] ?? '').replace(/\\/g, '/');
export const TEST_PROCESS =
  process.env.TEST_DATA === '1' || process.env.AI_MOCK === '1' || /\/scripts\/test-[\w-]+\.ts$/.test(script) || /\/eval\/golden\.ts$/.test(script);

if (TEST_PROCESS && process.env.RENDER) {
  console.error('TEST_DATA=1 is for local tests only and is refused on Render.');
  process.exit(1);
}

/** SQL fragment that hides test rows (" and not a.is_test"), or nothing inside a test process. */
export const hideTest = (alias: string) => (TEST_PROCESS ? '' : ` and not ${alias}.is_test`);
