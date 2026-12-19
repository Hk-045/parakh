import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { guardQuery, lineAt, maskSql } from './guard.js';

/**
 * Reusable SQL runner (assignment self-check now, student submissions on Day 3).
 *
 * Every run: a fresh in-memory SQLite database inside a worker thread, the assignment's schema and
 * sample data loaded, then one read-only query. Engine: sql.js (SQLite compiled to WebAssembly):
 * no native build step (safe on Render's free plan), and worker.terminate() really stops a runaway
 * query, because WebAssembly checks for termination while it runs (a native SQLite call would not).
 */

export interface SqlRunInput {
  schema: string;
  seed: string;
  query: string;
  /** Query time limit, default 2000 ms (loading the schema is not counted). */
  timeoutMs?: number;
  /** Default 1000 */
  maxRows?: number;
  /** Max size of the result as JSON, default 1 MB */
  maxBytes?: number;
}

export type SqlErrorKind = 'rejected' | 'setup' | 'sql' | 'timeout' | 'too_many_rows' | 'too_large' | 'internal';

export type SqlRunResult =
  | { ok: true; columns: string[]; rows: unknown[][]; rowCount: number; ms: number }
  | { ok: false; kind: SqlErrorKind; error: string; line?: number };

const sqlJsPath = createRequire(import.meta.url).resolve('sql.js');
const SETUP_TIMEOUT_MS = 10_000;
const MAX_WORKERS = 4;

// Plain JS that works whether Node evaluates it as CommonJS (tsx) or as an ES module (compiled,
// "type": "module"): only dynamic import() and createRequire, no top-level require/await.
const WORKER_CODE = `
(async () => {
  const { parentPort, workerData } = await import('node:worker_threads');
  const { createRequire } = await import('node:module');
  const { sqlJsPath, schema, seed, query, maxRows, maxBytes } = workerData;
  const post = (result) => parentPort.postMessage({ type: 'result', result });
  let SQL;
  try { SQL = await createRequire(sqlJsPath)(sqlJsPath)(); } catch (e) { return post({ ok: false, kind: 'internal', error: 'The SQL engine failed to start.' }); }
  const db = new SQL.Database();
  try {
    if (schema) db.exec(schema);
    if (seed) db.exec(seed);
  } catch (e) {
    db.close();
    return post({ ok: false, kind: 'setup', raw: String(e && e.message || e) });
  }
  let tables = [];
  try { tables = (db.exec("select name from sqlite_master where type in ('table','view') order by name")[0] || { values: [] }).values.map((v) => v[0]); } catch (e) {}
  parentPort.postMessage({ type: 'ready' });
  const t0 = performance.now();
  let stmt;
  try {
    stmt = db.prepare(query);
    const columns = stmt.getColumnNames();
    const rows = [];
    let bytes = 0;
    while (stmt.step()) {
      if (rows.length >= maxRows) return post({ ok: false, kind: 'too_many_rows' });
      const row = stmt.get().map((v) => (v instanceof Uint8Array ? '[blob ' + v.length + ' bytes]' : v));
      bytes += JSON.stringify(row).length;
      if (bytes > maxBytes) return post({ ok: false, kind: 'too_large' });
      rows.push(row);
    }
    post({ ok: true, columns, rows, rowCount: rows.length, ms: Math.round((performance.now() - t0) * 10) / 10 });
  } catch (e) {
    post({ ok: false, kind: 'sql', raw: String(e && e.message || e), tables });
  } finally {
    try { stmt && stmt.free(); db.close(); } catch (e) {}
  }
})();
`;

// Tiny semaphore so a burst of checks cannot start dozens of workers.
let active = 0;
const waiting: (() => void)[] = [];
async function acquire() {
  if (active < MAX_WORKERS) {
    active++;
    return;
  }
  await new Promise<void>((resolve) => waiting.push(resolve));
  active++;
}
function release() {
  active--;
  waiting.shift()?.();
}

const TYPO_FIX: Record<string, string> = {
  FORM: 'FROM', FRMO: 'FROM', FRM: 'FROM', FOM: 'FROM', WHRE: 'WHERE', WEHRE: 'WHERE', WHER: 'WHERE',
  GROPU: 'GROUP', GRUOP: 'GROUP', GRUP: 'GROUP', ODER: 'ORDER', ORDR: 'ORDER', SELET: 'SELECT', SELCT: 'SELECT',
  JION: 'JOIN', 'JOIN ON': 'JOIN <table> ON', HAVNG: 'HAVING', LIMT: 'LIMIT',
};

/** Turn SQLite's message into one that tells a student or faculty member what to fix. */
export function friendlyError(raw: string, query: string, tables: string[] = []): { error: string; line?: number } {
  const msg = raw.replace(/^Error:\s*/, '').trim();
  const masked = maskSql(query);
  // A line number only when it is certain: the word SQLite names appears exactly once in the query.
  // ("near region" with region in the SELECT list and in the GROUP BY would otherwise point at line 1.)
  const find = (token: string) => {
    const esc = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const hits = [...masked.matchAll(new RegExp(`(?<![\\w])${esc}(?![\\w])`, 'gi'))];
    return hits.length === 1 ? lineAt(query, hits[0].index!) : undefined;
  };
  const tableList = tables.length ? ` Tables: ${tables.join(', ')}.` : '';
  const withLine = (line: number | undefined, text: string) => ({ error: line ? `Line ${line}: ${text}` : text, line });

  let m = msg.match(/near "(.+?)": syntax error/);
  // GROUP / ORDER without BY: name the real mistake, at the line where it is.
  const noBy = m && /\b(GROUP|ORDER)\b(?!\s+BY\b)/i.exec(masked);
  if (m && noBy) return withLine(lineAt(query, noBy.index), `${noBy[1].toUpperCase()} needs BY: write ${noBy[1].toUpperCase()} BY.`);
  if (m) {
    // SQLite often reports the word after a misspelled keyword ("SELECT a FORM t" -> near "t"); name the typo.
    const typo = /\b(FORM|FRMO|FRM|FOM|WHRE|WEHRE|WHER|GROPU|GRUOP|GRUP|ODER|ORDR|SELET|SELCT|JION|JOIN\s+ON|HAVNG|LIMT)\b/i.exec(masked);
    const hint = typo ? ` Did you mean ${TYPO_FIX[typo[1].toUpperCase().replace(/\s+/g, ' ')] ?? typo[1]}?` : '';
    return withLine(typo ? lineAt(query, typo.index) : find(m[1]), `syntax error near "${typo ? typo[1] : m[1]}".${hint}`);
  }
  if (/incomplete input/.test(msg)) return { error: 'The query ends too early. Check for a missing bracket, quote or keyword.' };
  m = msg.match(/no such table: (\S+)/);
  if (m) return withLine(find(m[1].split('.').pop()!), `table "${m[1]}" does not exist.${tableList}`);
  m = msg.match(/no such column: (\S+)/);
  if (m) return withLine(find(m[1].split('.').pop()!), `column "${m[1]}" does not exist.`);
  m = msg.match(/ambiguous column name: (\S+)/);
  if (m) return withLine(find(m[1]), `column "${m[1]}" is in more than one table. Prefix it with the table name or alias.`);
  m = msg.match(/no such function: (\S+)/);
  if (m) return withLine(find(m[1]), `function ${m[1]}() does not exist in SQLite. Use SQLite functions (for dates, strftime()).`);
  if (/misuse of aggregate/.test(msg)) return { error: `${msg}. Check GROUP BY and HAVING.` };
  return { error: `SQLite error: ${msg}.` };
}

export async function runSql(input: SqlRunInput): Promise<SqlRunResult> {
  const guard = guardQuery(input.query);
  if (!guard.ok) return { ok: false, kind: 'rejected', error: guard.error, line: guard.line };

  const timeoutMs = input.timeoutMs ?? 2000;
  const maxRows = input.maxRows ?? 1000;
  await acquire();
  try {
    return await new Promise<SqlRunResult>((resolve) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      const worker = new Worker(WORKER_CODE, {
        eval: true,
        workerData: {
          sqlJsPath,
          schema: input.schema,
          seed: input.seed,
          query: input.query,
          maxRows,
          maxBytes: input.maxBytes ?? 1_000_000,
        },
        resourceLimits: { maxOldGenerationSizeMb: 256 },
      });
      const finish = (r: SqlRunResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        void worker.terminate();
        resolve(r);
      };
      timer = setTimeout(
        () => finish({ ok: false, kind: 'internal', error: 'The sample database took too long to load.' }),
        SETUP_TIMEOUT_MS,
      );
      worker.on('message', (m: any) => {
        if (m.type === 'ready') {
          clearTimeout(timer);
          timer = setTimeout(
            () =>
              finish({
                ok: false,
                kind: 'timeout',
                error: `The query took longer than ${timeoutMs / 1000} seconds and was stopped. Check for a missing join condition or a recursive query that never ends.`,
              }),
            timeoutMs,
          );
          return;
        }
        const r = m.result;
        if (r.ok) return finish(r);
        if (r.kind === 'setup') return finish({ ok: false, kind: 'setup', error: `The sample database failed to load: ${friendlyError(r.raw, '').error}` });
        if (r.kind === 'sql') return finish({ ok: false, kind: 'sql', ...friendlyError(r.raw, input.query, r.tables) });
        if (r.kind === 'too_many_rows')
          return finish({ ok: false, kind: 'too_many_rows', error: `The query returns more than ${maxRows} rows. Add a filter, a GROUP BY or a LIMIT.` });
        if (r.kind === 'too_large') return finish({ ok: false, kind: 'too_large', error: 'The result is too large to show. Select fewer or shorter columns.' });
        finish({ ok: false, kind: 'internal', error: r.error ?? 'The SQL engine failed.' });
      });
      worker.on('error', (e) => {
        console.error('[sql] worker error', e);
        finish({ ok: false, kind: 'internal', error: 'The SQL engine stopped unexpectedly. Try again.' });
      });
      worker.on('exit', () => finish({ ok: false, kind: 'internal', error: 'The SQL engine stopped unexpectedly. Try again.' }));
    });
  } finally {
    release();
  }
}
