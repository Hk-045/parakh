import { maskSql } from './guard.js';
import { runSql } from './runner.js';

/**
 * SQL verification (CLAUDE.md §8 sql): each student query is run on the assignment's sample
 * database and its output is compared with the expected output. Deterministic, no AI.
 * Column names/aliases are ignored (column count + values only); row order counts only when the
 * question says so; numbers are equal to 2 decimals ("10" = 10 = 10.001); NULL equals NULL;
 * rows are a multiset (duplicates are counted).
 */

export type CheckStatus = 'match' | 'mismatch' | 'error' | 'dialect_error' | 'empty';

export interface Output {
  columns: string[];
  rows: unknown[][];
}

export interface QuestionCheck {
  label: string;
  status: CheckStatus;
  /** One line for faculty and the AI, e.g. "output differs: expected 4 rows, got 4; values in revenue_2024 differ in 4 of 4 rows" */
  summary: string;
  /** Short chip text: "✓", "× output differs", "× error", "× dialect", "empty" */
  chip: string;
  expected_rows: number;
  got_rows: number | null;
  error?: string;
  /** Up to 5 rows each (mismatch only) */
  missing?: unknown[][];
  extra?: unknown[][];
  first_diff?: { index: number; expected: unknown[] | null; got: unknown[] | null };
  /** First 5 rows of each side, for the side-by-side view */
  expected_preview: Output;
  got_preview: Output | null;
  order_matters: boolean;
  /** The query reads no table of the assignment: its values are typed in (SELECT 'East', 4970 UNION ...). */
  hardcoded?: boolean;
  /** Round 14 B1: the question asks for rounding but the matching query has no ROUND/printf. A fact only, no deduction. */
  rounding_missing?: boolean;
}

const ASKS_ROUNDING = /\b(?:round(?:ed|ing)?\b[^.?!\n]{0,40}?\b(?:\d+|one|two|three|four)\s+decimal|(?:\d+|one|two|three|four)\s+decimal (?:places?|points?|digits?))/i;
const ROUNDS = /\b(?:round|printf|format)\s*\(/i;
/** "Rounding asked for, not found in Q3." when the question asks to round and the query never does. */
export function roundingMissing(prompt: string | null | undefined, query: string): boolean {
  return !!prompt && ASKS_ROUNDING.test(prompt) && !ROUNDS.test(query);
}
export const roundingFact = (label: string) => `Rounding asked for, not found in ${label}.`;

export interface SqlCheckReport {
  checked_at: string;
  total: number;
  matched: number;
  results: QuestionCheck[];
}

const PREVIEW = 5;

/** Table names created by the assignment's schema. */
export function schemaTables(schema: string): string[] {
  return [...maskSql(schema).matchAll(/\bcreate\s+(?:temp(?:orary)?\s+)?(?:table|view)\s+(?:if\s+not\s+exists\s+)?["`[]?(\w+)/gi)].map((m) => m[1].toLowerCase());
}

/**
 * true when a query reads none of the assignment's tables, so any rows it returns are typed into the query
 * itself (SELECT 'East', 4970 UNION ALL ..., or VALUES (...)). Strings and comments don't count as a read.
 */
export function readsNoTable(query: string, tables: string[]): boolean {
  if (!tables.length) return false;
  const words = new Set((maskSql(query).replace(/'[^']*'/g, "''").toLowerCase().match(/\b\w+\b/g) ?? []));
  return !tables.some((t) => words.has(t));
}

/** true when the reference query ends with an ORDER BY at the outermost level (not inside a subquery/CTE). */
export function hasOuterOrderBy(sql: string): boolean {
  const m = maskSql(sql);
  let depth = 0;
  let last = -1;
  const re = /[()]|\border\s+by\b/gi;
  for (let x = re.exec(m); x; x = re.exec(m)) {
    if (x[0] === '(') depth++;
    else if (x[0] === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0) last = x.index;
  }
  return last !== -1;
}

const NUMERIC = /^\s*[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?\s*$/;

/** Canonical form of one value: null, a number rounded to 2 decimals, or a string. */
export function normValue(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number' || typeof v === 'bigint' || (typeof v === 'string' && NUMERIC.test(v))) {
    const n = Number(v);
    if (Number.isFinite(n)) {
      const r = Math.round(n * 100) / 100;
      return `n:${(Object.is(r, -0) ? 0 : r).toFixed(2)}`;
    }
  }
  if (typeof v === 'boolean') return `n:${v ? '1.00' : '0.00'}`;
  return `s:${String(v)}`;
}
const rowKey = (r: unknown[]) => JSON.stringify(r.map(normValue));

function counts(rows: unknown[][]) {
  const m = new Map<string, { row: unknown[]; n: number }>();
  for (const r of rows) {
    const k = rowKey(r);
    const e = m.get(k);
    if (e) e.n++;
    else m.set(k, { row: r, n: 1 });
  }
  return m;
}

/** Rows of `a` not matched in `b` (multiset difference), as original rows. */
function minus(a: unknown[][], b: unknown[][]): unknown[][] {
  const cb = counts(b);
  const out: unknown[][] = [];
  for (const r of a) {
    const e = cb.get(rowKey(r));
    if (e && e.n > 0) e.n--;
    else out.push(r);
  }
  return out;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const show = (r: unknown[] | null) => (r ? `(${r.map((v) => (v === null ? 'NULL' : typeof v === 'string' ? `'${v}'` : String(v))).join(', ')})` : '(none)');

/**
 * When rows can be lined up by their text columns (e.g. region name), say which value columns
 * differ: "values in revenue_2024 differ in 4 of 4 rows".
 */
function columnDiffs(expected: Output, got: Output): { text: string; first: { expected: unknown[]; got: unknown[] } } | null {
  const n = expected.columns.length;
  const isText = (i: number) => expected.rows.every((r) => typeof r[i] === 'string' && !NUMERIC.test(r[i] as string));
  const textCols = [...Array(n).keys()].filter(isText);
  if (!textCols.length || textCols.length === n) return null;
  const keyOf = (r: unknown[]) => JSON.stringify(textCols.map((i) => normValue(r[i])));
  const ek = new Map(expected.rows.map((r) => [keyOf(r), r]));
  const gk = new Map(got.rows.map((r) => [keyOf(r), r]));
  if (ek.size !== expected.rows.length || gk.size !== got.rows.length || ek.size !== gk.size) return null;
  if (![...ek.keys()].every((k) => gk.has(k))) return null;
  const parts: string[] = [];
  for (let i = 0; i < n; i++) {
    if (textCols.includes(i)) continue;
    let diff = 0;
    for (const [k, er] of ek) if (normValue(er[i]) !== normValue(gk.get(k)![i])) diff++;
    if (diff) parts.push(`values in ${expected.columns[i] || `column ${i + 1}`} differ in ${diff} of ${ek.size} rows`);
  }
  if (!parts.length) return null;
  // First differing pair, lined up by the text columns, in expected order.
  const er = expected.rows.find((r) => rowKey(r) !== rowKey(gk.get(keyOf(r))!))!;
  return { text: parts.join('; '), first: { expected: er, got: gk.get(keyOf(er))! } };
}

/** Pure comparison of a query's output with the expected output. */
export function compareOutputs(expected: Output, got: Output, orderMatters: boolean): Omit<QuestionCheck, 'label' | 'expected_preview' | 'got_preview' | 'order_matters'> {
  const base = { expected_rows: expected.rows.length, got_rows: got.rows.length };
  const differs = (detail: string, extra: Partial<QuestionCheck> = {}) => ({ ...base, status: 'mismatch' as const, chip: '× output differs', summary: `output differs: ${detail}`, ...extra });

  if (expected.columns.length !== got.columns.length) {
    return differs(`expected ${plural(expected.columns.length, 'column')}, got ${got.columns.length}.`);
  }
  const missing = minus(expected.rows, got.rows);
  const extra = minus(got.rows, expected.rows);
  if (!missing.length && !extra.length) {
    if (!orderMatters) return { ...base, status: 'match', chip: '✓', summary: `matches the expected output (${plural(expected.rows.length, 'row')}).` };
    const i = expected.rows.findIndex((r, k) => rowKey(r) !== rowKey(got.rows[k]));
    if (i === -1) return { ...base, status: 'match', chip: '✓', summary: `matches the expected output (${plural(expected.rows.length, 'row')}, in order).` };
    return differs(`the right rows, but in a different order (first at row ${i + 1}: expected ${show(expected.rows[i])}, got ${show(got.rows[i])}).`, {
      chip: '× wrong order',
      first_diff: { index: i, expected: expected.rows[i], got: got.rows[i] },
    });
  }
  // First differing row, by position when order matters, else after sorting both sides.
  const a = orderMatters ? expected.rows : [...expected.rows].sort((x, y) => rowKey(x).localeCompare(rowKey(y)));
  const b = orderMatters ? got.rows : [...got.rows].sort((x, y) => rowKey(x).localeCompare(rowKey(y)));
  let i = 0;
  while (i < Math.max(a.length, b.length) && a[i] && b[i] && rowKey(a[i]) === rowKey(b[i])) i++;
  const cols = columnDiffs(expected, got);
  const fe = cols ? cols.first.expected : (a[i] ?? null);
  const fg = cols ? cols.first.got : (b[i] ?? null);
  const detail =
    `expected ${plural(expected.rows.length, 'row')}, got ${got.rows.length}; ` +
    (cols ? cols.text : `${plural(missing.length, 'expected row')} missing, ${plural(extra.length, 'extra row')}`) +
    `. First difference: expected ${show(fe)}, got ${show(fg)}.`;
  return differs(detail, {
    missing: missing.slice(0, PREVIEW),
    extra: extra.slice(0, PREVIEW),
    first_diff: { index: cols ? expected.rows.indexOf(fe as unknown[]) : i, expected: fe, got: fg },
  });
}

// Things other databases accept that SQLite does not: the logic may still be right.
const DIALECT_FUNCS = /function (YEAR|MONTH|DAY|DATE_FORMAT|DATEPART|DATEDIFF|DATEADD|DATE_TRUNC|EXTRACT|NOW|GETDATE|CURDATE|TO_CHAR|TO_DATE|CONCAT_WS|ISNULL|LEN|CHARINDEX|STR_TO_DATE|IF|NVL|SUBSTRING_INDEX)\(\)/i;
const DIALECT_SYNTAX = /\bSELECT\s+(DISTINCT\s+)?TOP\s+\d+|\bINTERVAL\s+'?\d|\bILIKE\b|::\s*[a-z]+|\bFETCH\s+(FIRST|NEXT)\b|\bEXTRACT\s*\(|`[^`]+`|\bDATE_FORMAT\s*\(/i;

export function isDialectError(query: string, error: string): boolean {
  return DIALECT_FUNCS.test(error) || DIALECT_SYNTAX.test(maskSql(query).replace(/'[^']*'/g, "''")) || DIALECT_SYNTAX.test(query.replace(/'[^']*'/g, "''"));
}

export interface CompareQuestion {
  label: string;
  reference_query: string;
  order_matters: boolean;
  /** The question text (used only for the rounding fact). */
  prompt?: string | null;
  expected_output: { columns: string[]; rows: unknown[][] } | null;
}

/** Runs every answer and compares it. A missing expected output is rebuilt from the reference query. */
export async function checkSqlAnswers(
  schema: string,
  seed: string,
  questions: CompareQuestion[],
  answers: { label: string; query: string }[],
): Promise<SqlCheckReport> {
  const tables = schemaTables(schema);
  const results = await Promise.all(
    questions.map(async (q): Promise<QuestionCheck> => {
      let expected = q.expected_output;
      if (!expected) {
        const ref = await runSql({ schema, seed, query: q.reference_query });
        if (!ref.ok) throw new Error(`The reference query of ${q.label} fails: ${ref.error}`);
        expected = { columns: ref.columns, rows: ref.rows };
      }
      const expected_preview = { columns: expected.columns, rows: expected.rows.slice(0, PREVIEW) };
      const common = { label: q.label, expected_preview, order_matters: q.order_matters, expected_rows: expected.rows.length };
      const query = answers.find((a) => a.label === q.label)?.query?.trim() ?? '';
      // Round 14 A5: a blank question is not run and is not a failure: "Not answered" (no marks in any criterion).
      if (!query) return { ...common, status: 'empty', chip: 'not answered', summary: 'not answered (left blank), so it was not run and gets no marks.', got_rows: null, got_preview: null };
      const run = await runSql({ schema, seed, query });
      if (!run.ok) {
        const dialect = isDialectError(query, run.error);
        return {
          ...common,
          status: dialect ? 'dialect_error' : 'error',
          chip: dialect ? '× dialect' : '× error',
          summary: dialect ? `error (dialect): ${run.error} The query uses syntax SQLite does not support; judge its logic.` : `error: ${run.error}`,
          error: run.error,
          got_rows: null,
          got_preview: null,
        };
      }
      const got = { columns: run.columns, rows: run.rows };
      const got_preview = { columns: got.columns, rows: got.rows.slice(0, PREVIEW) };
      const compared = compareOutputs(expected, got, q.order_matters);
      if (readsNoTable(query, tables)) {
        // Typed-in values are not a query result: even a matching output earns no correctness credit.
        return {
          ...common, ...compared, got_preview, hardcoded: true, status: 'mismatch', chip: '× hardcoded',
          summary: `hardcoded output: the query reads none of the tables (${tables.join(', ')}), so its values are typed in${compared.status === 'match' ? ', even though they match the expected output' : ''}. No correctness credit.`,
        };
      }
      if (compared.status === 'match' && roundingMissing(q.prompt, query)) {
        // The output matches (values are compared to 2 decimals), so no deduction here: the fact goes to the AI and faculty.
        return { ...common, ...compared, got_preview, rounding_missing: true, summary: `${compared.summary} ${roundingFact(q.label)} No marks were taken for this by code.` };
      }
      return { ...common, ...compared, got_preview };
    }),
  );
  return { checked_at: new Date().toISOString(), total: results.length, matched: results.filter((r) => r.status === 'match').length, results };
}

/** One pipeline event line per question (faculty only before release): "Q1 ✓", "Q4 × revenue_2024 differs" */
export function eventLine(r: QuestionCheck): string {
  if (r.status === 'match') return `${r.label} ✓`;
  if (r.status === 'empty') return `${r.label} · not answered`;
  if (r.status === 'error') return `${r.label} × error`;
  if (r.status === 'dialect_error') return `${r.label} × dialect error`;
  return `${r.label} × ${shortReason(r)}`;
}
function shortReason(r: QuestionCheck) {
  if (r.hardcoded) return 'hardcoded values (reads no table)';
  if (r.chip === '× wrong order') return 'rows in a different order';
  if (r.expected_rows !== r.got_rows) return `${r.got_rows} rows instead of ${r.expected_rows}`;
  const m = r.summary.match(/values in (.+?) differ/);
  return m ? `${m[1]} differs` : 'different values';
}
