// Step 15 checks: SQL verification (compare a student's output with the expected output). No AI, no DB.
// Run: npm run test:sql-compare -w server
import { checkSqlAnswers, compareOutputs, eventLine, hasOuterOrderBy, isDialectError, normValue, readsNoTable, schemaTables } from '../engines/sql/compare.js';
import { findTemplate } from '../assignments/templates.js';

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}

const out = (columns: string[], rows: unknown[][]) => ({ columns, rows });
const E = out(['region', 'revenue'], [
  ['North', 100.5],
  ['South', 80],
  ['East', null],
]);

function pure() {
  // aliases / column names ignored
  check('column names and aliases are ignored', compareOutputs(E, out(['r', 'total'], E.rows), false).status === 'match');
  check('a different column count is a mismatch', compareOutputs(E, out(['region'], E.rows.map((r) => [r[0]])), false).status === 'mismatch');

  // order
  const shuffled = out(['a', 'b'], [E.rows[2], E.rows[0], E.rows[1]]);
  check('order_matters off: any row order matches', compareOutputs(E, shuffled, false).status === 'match');
  const ordered = compareOutputs(E, shuffled, true);
  check('order_matters on: a different order is a mismatch ("wrong order")', ordered.status === 'mismatch' && ordered.chip === '× wrong order' && /different order/.test(ordered.summary), ordered.summary);
  check('order_matters on: the same order matches', compareOutputs(E, out(['x', 'y'], E.rows), true).status === 'match');

  // numbers
  check('numeric tolerance: 100.5 = 100.501 = 100.50', compareOutputs(E, out(['a', 'b'], [['North', 100.501], ['South', 80.0], ['East', null]]), false).status === 'match');
  check('numeric tolerance: 100.5 vs 100.52 differ', compareOutputs(E, out(['a', 'b'], [['North', 100.52], ['South', 80], ['East', null]]), false).status === 'mismatch');
  check('"10" and 10 are equal', normValue('10') === normValue(10) && normValue(' 10.00 ') === normValue(10) && normValue('10a') !== normValue(10));
  check('text that is not a number stays text ("North" ≠ north)', normValue('North') !== normValue('north'));

  // NULL
  check('NULL equals NULL', compareOutputs(E, out(['a', 'b'], E.rows), false).status === 'match');
  check('NULL is not 0 or "" or "NULL"', normValue(null) !== normValue(0) && normValue(null) !== normValue('') && normValue(null) !== normValue('NULL'));

  // duplicates (multiset)
  const D = out(['n'], [[1], [1], [2]]);
  const dup = compareOutputs(D, out(['n'], [[1], [2], [2]]), false);
  check('duplicate rows are counted (1,1,2 ≠ 1,2,2)', dup.status === 'mismatch' && dup.missing?.length === 1 && dup.extra?.length === 1, JSON.stringify([dup.missing, dup.extra]));
  check('duplicate rows: 1,1,2 = 2,1,1', compareOutputs(D, out(['n'], [[2], [1], [1]]), false).status === 'match');

  // mismatch details
  const totals = compareOutputs(E, out(['a', 'b'], [['North', 90], ['South', 70], ['East', 5]]), false);
  check('mismatch names the column that differs: "values in revenue differ in 3 of 3 rows"', /values in revenue differ in 3 of 3 rows/.test(totals.summary) && totals.expected_rows === 3 && totals.got_rows === 3, totals.summary);
  const fewer = compareOutputs(E, out(['a', 'b'], [['North', 100.5]]), false);
  check('mismatch: expected vs got row count, missing rows (max 5), first difference', /expected 3 rows, got 1/.test(fewer.summary) && fewer.missing?.length === 2 && !!fewer.first_diff && /First difference/.test(fewer.summary), fewer.summary);
  const many = compareOutputs(out(['n'], Array.from({ length: 20 }, (_, i) => [i])), out(['n'], []), false);
  check('missing / extra lists are capped at 5 rows', many.missing?.length === 5);

  // outer ORDER BY
  check('ORDER BY at the end → order matters by default', hasOuterOrderBy('SELECT a FROM t ORDER BY a DESC LIMIT 3'));
  check('ORDER BY only inside a subquery / CTE / string / comment → not', !hasOuterOrderBy("WITH x AS (SELECT a FROM t ORDER BY a) SELECT * FROM x WHERE b = 'order by' -- order by a"));

  // dialect
  check('YEAR() is a dialect error', isDialectError('SELECT YEAR(order_date) FROM orders', 'Line 1: function YEAR() does not exist in SQLite. Use SQLite functions (for dates, strftime()).'));
  check('SELECT TOP 3 is a dialect error', isDialectError('SELECT TOP 3 * FROM orders', 'Line 1: syntax error near "3".'));
  check('a misspelt column is not a dialect error', !isDialectError('SELECT amout FROM orders', 'Line 1: column "amout" does not exist.'));
}

async function runner() {
  const t = findTemplate('sql-joins-groupby')!;
  const d = t.draft;
  const questions = d.questions.map((q, i) => ({ label: `Q${i + 1}`, reference_query: q.reference_query, order_matters: q.order_matters, expected_output: null }));
  const good = await checkSqlAnswers(d.sql_schema, d.sql_seed, questions, t.samples!.good.sql_answers!.map((query, i) => ({ label: `Q${i + 1}`, query })));
  check('sample "Good answer": every question matches', good.matched === good.total && good.total === 5, good.results.map(eventLine).join(' '));
  const bad = await checkSqlAnswers(d.sql_schema, d.sql_seed, questions, t.samples!.mistakes.sql_answers!.map((query, i) => ({ label: `Q${i + 1}`, query })));
  const q4 = bad.results.find((r) => r.label === 'Q4')!;
  check('sample "Answer with mistakes": Q4 output differs (no 2024 filter)', q4.status === 'mismatch' && bad.matched === 4, `${eventLine(q4)} · ${q4.summary}`);
  check('mismatch keeps both previews (first 5 rows) for the side-by-side view', q4.expected_preview.rows.length > 0 && (q4.got_preview?.rows.length ?? 0) > 0 && q4.expected_preview.rows.length <= 5);

  const answers = [
    { label: 'Q1', query: '' },
    { label: 'Q2', query: "SELECT YEAR(order_date) AS y, COUNT(*) FROM orders GROUP BY YEAR(order_date)" },
    { label: 'Q3', query: 'SELECT amout FROM orders' },
    { label: 'Q4', query: 'DELETE FROM orders' },
  ];
  const odd = await checkSqlAnswers(d.sql_schema, d.sql_seed, questions.slice(0, 4), answers);
  const st = Object.fromEntries(odd.results.map((r) => [r.label, r]));
  check('empty answer → "empty"', st.Q1.status === 'empty' && st.Q1.got_preview === null);
  check('YEAR() → "error (dialect)", logic left to the AI', st.Q2.status === 'dialect_error' && /^error \(dialect\)/.test(st.Q2.summary) && eventLine(st.Q2) === 'Q2 × dialect error', st.Q2.summary);
  check('unknown column → "error" with the message', st.Q3.status === 'error' && /amout/.test(st.Q3.error ?? ''), st.Q3.summary);
  check('a write query is refused (error), never run', st.Q4.status === 'error');
  // Round 14 A5: a blank question is "not answered" (not a failure).
  check('event lines: "Q1 · not answered", "Q3 × error"', eventLine(st.Q1) === 'Q1 · not answered' && eventLine(st.Q3) === 'Q3 × error');

  const expected = { columns: ['region_name', 'total'], rows: [['North', '10'], ['South', 20]] };
  const stored = await checkSqlAnswers(d.sql_schema, d.sql_seed, [{ label: 'Q1', reference_query: 'x', order_matters: false, expected_output: expected }], [
    { label: 'Q1', query: "SELECT r, v FROM (SELECT 'South' AS r, 20.001 AS v UNION ALL SELECT 'North', 10) CROSS JOIN (SELECT 1 FROM orders LIMIT 1)" },
  ]);
  check('the stored expected_output is used (no reference re-run); "10" = 10, 20 = 20.001', stored.results[0].status === 'match', stored.results[0].summary);

  // Part B: typed-in values earn no correctness credit, even when they match.
  check('schema tables are read from CREATE TABLE', JSON.stringify(schemaTables(d.sql_schema)) === JSON.stringify(schemaTables(d.sql_schema).map((t) => t.toLowerCase())) && schemaTables(d.sql_schema).includes('orders'), schemaTables(d.sql_schema).join(','));
  check('readsNoTable: SELECT literals / VALUES yes; a real FROM no; a table name inside a string still counts as no read',
    readsNoTable("SELECT 'East', 4970 UNION ALL SELECT 'West', 3000", ['orders']) &&
    readsNoTable("WITH t(r, v) AS (VALUES ('East', 4970)) SELECT * FROM t", ['orders']) &&
    readsNoTable("SELECT 'orders', 1", ['orders']) &&
    !readsNoTable('SELECT region, SUM(amount) FROM orders GROUP BY region', ['orders']));
  const ref = questions[0];
  const refRun = await checkSqlAnswers(d.sql_schema, d.sql_seed, [ref], [{ label: ref.label, query: ref.reference_query }]);
  const literal = (refRun.results[0].expected_preview.rows.length ? refRun.results[0] : null);
  if (literal) {
    // Build a typed-in copy of the whole expected output.
    const full = await checkSqlAnswers(d.sql_schema, d.sql_seed, [{ ...ref, expected_output: null }], [{ label: ref.label, query: ref.reference_query }]);
    const exp = full.results[0].expected_preview;
    const lit = (v: unknown) => (typeof v === 'number' ? String(v) : v === null ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
    const typedIn = exp.rows.map((r) => `SELECT ${r.map(lit).join(', ')}`).join(' UNION ALL ');
    if (full.results[0].expected_rows <= 5) {
      const h = await checkSqlAnswers(d.sql_schema, d.sql_seed, [{ ...ref, order_matters: false }], [{ label: ref.label, query: typedIn }]);
      check('hardcoded answer that matches the expected output → mismatch, "× hardcoded", no correctness credit',
        h.results[0].status === 'mismatch' && h.results[0].hardcoded === true && h.results[0].chip === '× hardcoded' && h.matched === 0, `${h.results[0].status} ${h.results[0].summary}`);
    }
  }
}

pure();
await runner();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll SQL compare checks passed');
process.exit(failures ? 1 : 0);
