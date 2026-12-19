// Step 9 checks: the SQL runner (engines/sql/runner.ts) and the assignment self-check.
// Run: npm run test:sql-runner -w server [-- http://localhost:4000]
// Part 1 needs nothing; part 2 needs the API running (no AI calls are made). Cleans up what it creates.
import { createClient } from '@supabase/supabase-js';
import { env } from '../env.js';
import { pool } from '../lib/db.js';
import { friendlyError, runSql } from '../engines/sql/runner.js';
import { samplePairChecks, SAMPLE_PAIRS } from '../submissions/checks.js';
import { findTemplate } from '../assignments/templates.js';

const API = (process.argv[2] || `http://localhost:${env.PORT}`).replace(/\/$/, '');
let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}

const schema = `CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT, city TEXT);
CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER, amount REAL);`;
const seed = `INSERT INTO customers VALUES (1, 'Asha', 'Pune'), (2, 'Bilal', 'Lucknow'), (3, 'Chitra', 'Pune');
INSERT INTO orders VALUES (1, 1, 100), (2, 1, 250.5), (3, 2, 80), (4, 3, 40);`;
const run = (query: string, extra: object = {}) => runSql({ schema, seed, query, ...extra });

async function runnerChecks() {
  const ok = await run('SELECT c.name, SUM(o.amount) AS total\nFROM orders o JOIN customers c ON c.id = o.customer_id\nGROUP BY c.name ORDER BY total DESC;');
  check(
    'correct SELECT returns columns, rows, rowCount, ms',
    ok.ok && ok.columns.join() === 'name,total' && ok.rowCount === 3 && JSON.stringify(ok.rows[0]) === '["Asha",350.5]' && typeof ok.ms === 'number',
    JSON.stringify(ok),
  );

  const cte = await run("WITH pune AS (SELECT id FROM customers WHERE city = 'Pune') SELECT COUNT(*) AS n FROM orders WHERE customer_id IN (SELECT id FROM pune)");
  check('WITH … SELECT is allowed', cte.ok && cte.rows[0][0] === 3);

  const semiInString = await run("SELECT name FROM customers WHERE name <> 'a;b' -- trailing comment; with semicolon\n;");
  check("';' inside a string or comment, and one trailing ';', are fine", semiInString.ok && semiInString.rowCount === 3, JSON.stringify(semiInString));

  for (const [label, q] of [
    ['DELETE', 'DELETE FROM orders'],
    ['INSERT', "INSERT INTO customers VALUES (9, 'x', 'y')"],
    ['DROP', 'DROP TABLE orders'],
    ['UPDATE inside WITH', 'WITH x AS (SELECT 1) UPDATE orders SET amount = 0'],
    ['PRAGMA', 'PRAGMA table_info(orders)'],
    ['ATTACH', "ATTACH DATABASE 'x.db' AS x"],
  ] as const) {
    const r = await run(q);
    check(`write/admin query rejected: ${label}`, !r.ok && r.kind === 'rejected', !r.ok ? r.error : 'ran');
  }

  const multi = await run('SELECT 1; SELECT 2');
  check('multiple statements rejected with a clear reason', !multi.ok && multi.kind === 'rejected' && /one statement/.test(multi.error), !multi.ok ? multi.error : '');

  const t0 = Date.now();
  const slow = await run('WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT COUNT(*) FROM c');
  const took = Date.now() - t0;
  check('infinite query stopped by the 2 s timeout', !slow.ok && slow.kind === 'timeout' && took < 4000, `${took} ms`);
  const after = await run('SELECT COUNT(*) FROM customers');
  check('server keeps working after a timeout', after.ok && after.rows[0][0] === 3);

  const syntax = await run('SELECT name\nFORM customers');
  check('syntax error message has the line number', !syntax.ok && syntax.kind === 'sql' && syntax.line === 2 && /^Line 2: syntax error near "FORM"\. Did you mean FROM\?/.test(syntax.error), !syntax.ok ? syntax.error : '');

  const typoless = await run('SELECT name,\n  FROM customers');
  check('plain syntax error names the token and line', !typoless.ok && /^Line 2: syntax error near "FROM"/.test(typoless.error), !typoless.ok ? typoless.error : '');

  const noTable = await run('SELECT * FROM order_items');
  check('unknown table lists the real tables', !noTable.ok && /order_items/.test(noTable.error) && /customers, orders/.test(noTable.error), !noTable.ok ? noTable.error : '');

  const mysql = await run('SELECT YEAR(amount) FROM orders');
  check('non-SQLite function explained', !mysql.ok && /does not exist in SQLite/.test(mysql.error), !mysql.ok ? mysql.error : '');

  const many = await run('WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 5000) SELECT x FROM c');
  check('row limit (1000) enforced', !many.ok && many.kind === 'too_many_rows', !many.ok ? many.error : 'ran');
  const fits = await run('WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 1000) SELECT x FROM c');
  check('exactly 1000 rows is fine', fits.ok && fits.rowCount === 1000);

  const big = await run("SELECT hex(zeroblob(600000)) AS big");
  check('output size limit enforced', !big.ok && big.kind === 'too_large', !big.ok ? big.error : 'ran');

  const badSetup = await runSql({ schema: 'CREATE TABLE t (', seed: '', query: 'SELECT 1' });
  check('broken schema reported as a setup error', !badSetup.ok && badSetup.kind === 'setup', !badSetup.ok ? badSetup.error : '');

  const isolated = await run('SELECT COUNT(*) FROM orders');
  check('every run starts from a fresh database', isolated.ok && isolated.rows[0][0] === 4);
}

async function tokenFor(email: string) {
  const anon = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const { data, error } = await anon.auth.signInWithPassword({ email, password: env.DEMO_PASSWORD });
  if (error || !data.session) throw new Error(`sign in ${email}: ${error?.message}`);
  return data.session.access_token;
}

async function apiChecks(startedAt: Date) {
  const token = await tokenFor('faculty.a@parakh.demo');
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${API}/api${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };

  const created = await call('POST', '/faculty/assignments/drafts', { source: 'template', template_id: 'sql-joins-groupby' });
  const id = created.body.id;
  const got = await call('GET', `/faculty/assignments/${id}`);
  const auto = got.body.sql_check?.results ?? [];
  check(
    'self-check runs automatically on a new SQL draft',
    auto.length === 5 && auto.every((r: any) => r.status === 'verified'),
    auto.map((r: any) => `${r.status}:${r.row_count}`).join(' '),
  );
  check('SQL task description says "Write queries in SQLite syntax."', /Write queries in SQLite syntax\./.test(got.body.draft.problem_statement));

  // Break Q2, add a 1-row question, then check.
  const draft = got.body.draft;
  draft.questions[1].reference_query = 'SELECT customer_name FROM customer';
  draft.questions.push({ prompt: 'How many regions?', reference_query: 'SELECT COUNT(*) AS n FROM regions', order_matters: false });
  draft.questions.push({ prompt: 'Revenue per region in 2023', reference_query: "SELECT r.region_name, SUM(o.amount) FROM orders o JOIN customers c ON c.customer_id = o.customer_id JOIN regions r ON r.region_id = c.region_id WHERE o.order_date LIKE '2023-01-0%' AND r.region_id = 1 GROUP BY r.region_name", order_matters: false });
  await call('PUT', `/faculty/assignments/${id}/draft`, draft);
  const chk = await call('POST', `/faculty/assignments/${id}/check-sql`);
  const st = (chk.body.results ?? []).map((r: any) => r.status);
  check('"Check queries" marks a failing query as an error', chk.status === 200 && st[1] === 'error' && /customer/.test(chk.body.results[1].message), chk.body.results?.[1]?.message);
  check('a single-value answer (COUNT, 1 row) is not a weak check', st[5] === 'verified', `${st[5]} ${chk.body.results?.[5]?.message ?? ''}`);
  check('a GROUP BY list that returns 1 row (or 0) is a warning', st[6] === 'warning', `${st[6]} ${chk.body.results?.[6]?.message ?? ''}`);
  draft.questions.pop();
  await call('PUT', `/faculty/assignments/${id}/draft`, draft);

  const cohorts = (await call('GET', '/faculty/cohorts')).body as any[];
  const da = cohorts.find((c) => c.domain === 'DA');
  const pubBody = { cohort_ids: [da.id], deadline: new Date(Date.now() + 86400_000).toISOString(), late_policy: 'penalty' };
  const blocked = await call('POST', `/faculty/assignments/${id}/publish`, pubBody);
  check('publish blocked while a reference query fails (400)', blocked.status === 400 && /Q2's reference query fails/.test(blocked.body.error), blocked.body.error);

  // Fix Q2 (keep the 1-row warning: warnings do not block publishing).
  draft.questions[1].reference_query = findTemplate('sql-joins-groupby')!.draft.questions[1].reference_query;
  await call('PUT', `/faculty/assignments/${id}/draft`, draft);
  const pub = await call('POST', `/faculty/assignments/${id}/publish`, pubBody);
  check('publish allowed with only warnings', pub.status === 200, pub.body.error);

  const { rows } = await pool.query(
    `select label, order_matters, expected_output from public.sql_questions where assignment_id = $1 order by position`,
    [id],
  );
  const q1 = rows[0]?.expected_output;
  check(
    'expected output (columns + rows) saved for every question',
    rows.length === 6 && rows.every((r) => Array.isArray(r.expected_output?.columns) && Array.isArray(r.expected_output?.rows)),
    `questions=${rows.length}`,
  );
  check(
    'Q1 expected output matches the reference query',
    q1?.columns?.join() === 'region_name,total_revenue' && q1?.row_count === 4 && q1.rows.length === 4,
    JSON.stringify(q1).slice(0, 160),
  );
  check('Q6 expected output is the single count', rows[5]?.expected_output?.row_count === 1 && rows[5].expected_output.rows[0][0] === 4);

}

/** Only rows this test process made (is_test), so a live user's work in the same minutes is never touched. */
async function cleanup(startedAt: Date) {
  await pool.query(`delete from public.notifications where is_test and type = 'assignment_published' and created_at >= $1`, [startedAt]);
  const del = await pool.query(
    `delete from public.assignments where is_test and created_at >= $1 and created_by = (select id from public.profiles where email = 'faculty.a@parakh.demo')`,
    [startedAt],
  );
  console.log(`      cleaned up ${del.rowCount} test assignment(s)`);
}

/** Audit P1-10 (an error line only when certain) and P1-11 (one sample-pair count). */
async function errorLineChecks() {
  const q3 = 'SELECT region,\n  SUM(amount) AS revenue\nFROM orders\nGROUP region\nORDER BY revenue DESC';
  const real = await runSql({ schema: 'CREATE TABLE orders (region TEXT, amount REAL);', seed: "INSERT INTO orders VALUES ('East', 1);", query: q3 });
  check('GROUP without BY: named, on the line where it is (4), not line 1', !real.ok && real.line === 4 && /GROUP needs BY/.test(real.error), JSON.stringify(real));
  check('the line label appears once in the error text (P1-9)', !real.ok && (real.error.match(/Line \d+/g) ?? []).length === 1, JSON.stringify(real));
  const { readFileSync } = await import('node:fs');
  const clientSql = readFileSync(new URL('../../../client/src/pages/student/submit/SqlAnswers.tsx', import.meta.url), 'utf8');
  check('the submit form does not add a second "Line N:" in front of the server error', !/Line \$\{result\.line\}/.test(clientSql));
  const amb = friendlyError('no such column: amount', 'SELECT amount\nFROM t\nWHERE amount > 2');
  check('a word that appears twice: no line number, only the error', amb.line === undefined && !/^Line/.test(amb.error), JSON.stringify(amb));
  const once = friendlyError('no such column: regon', "SELECT region\nFROM orders\nWHERE regon = 'East'");
  check('a word that appears once: its line', once.line === 3 && once.error.startsWith('Line 3:'), JSON.stringify(once));
  const sub = friendlyError('no such column: amount', 'SELECT amountx\nFROM t\nWHERE amount > 2');
  check('whole words only: "amountx" does not count as "amount"', sub.line === 3, JSON.stringify(sub));
  const two = samplePairChecks([{ input: 'a', output: 'b' }, { input: 'c', output: 'd' }], 0).checks;
  check(`GenAI samples: 2 of ${SAMPLE_PAIRS} → asks for 1 more and says README examples don't count`, SAMPLE_PAIRS === 3 && two.length === 1 && two[0].level === 'warning' && /Add 1 more/.test(two[0].text) && /README/.test(two[0].text), JSON.stringify(two));
  const three = samplePairChecks([{ input: 'a', output: 'b' }, { input: 'c', output: 'd' }, { input: 'e', output: 'f' }], 0).checks;
  check('GenAI samples: 3 → ok', three.length === 1 && three[0].level === 'ok');
  const rag = findTemplate('github-genai-rag');
  const texts = rag ? [rag.draft.problem_statement, rag.draft.questions.map((x) => x.prompt).join(' '), rag.draft.rubric.map((c) => `${c.description} ${JSON.stringify(c.levels)}`).join(' ')] : [];
  check('RAG template: task, questions and rubric all say 3 and that README examples do not count', texts.length === 3 && texts.every((t) => /\b3\b/.test(t) && /README/.test(t)) && !texts.some((t) => /2–3|2-3/.test(t)), rag ? '' : 'template not found');
}

async function main() {
  const startedAt = new Date(Date.now() - 1000);
  await runnerChecks();
  await errorLineChecks();
  const reachable = await fetch(`${API}/api/health`).then((r) => r.ok).catch(() => false);
  if (reachable) {
    try {
      await apiChecks(startedAt);
    } finally {
      await cleanup(startedAt);
    }
  }
  else {
    failures++;
    console.log(`FAIL  API not reachable at ${API}; start it to run the publish checks`);
  }
  await pool.end();
  console.log(failures ? `\n${failures} check(s) failed.` : '\nAll SQL runner checks passed.');
  process.exit(failures ? 1 : 0);
}

main().catch(async (e) => {
  console.error(e);
  await pool.end().catch(() => {});
  process.exit(1);
});
