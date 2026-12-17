import { runSql, type SqlRunResult } from '../engines/sql/runner.js';

/**
 * Self-check of an SQL assignment: run every reference query on the sample database.
 * A result stays valid while its query text and the schema + sample data are unchanged;
 * the editor uses `query` and `db_hash` to show "Not checked" after an edit.
 */

export type CheckStatus = 'verified' | 'warning' | 'error';

export interface QueryCheck {
  query: string;
  db_hash: string;
  status: CheckStatus;
  row_count?: number;
  columns?: string[];
  /** First rows, for the preview */
  sample_rows?: unknown[][];
  message?: string;
  line?: number;
  ms?: number;
}

export interface SqlCheck {
  checked_at: string;
  results: QueryCheck[];
}

/** FNV-1a over UTF-16 code units; the client has the same function (lib/assignments.ts). */
export function dbHash(schema: string, seed: string): string {
  const s = `${schema}\u0000${seed}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function toCheck(query: string, hash: string, r: SqlRunResult): QueryCheck {
  if (!r.ok) return { query, db_hash: hash, status: 'error', message: r.error, line: r.line };
  const base = { query, db_hash: hash, row_count: r.rowCount, columns: r.columns, sample_rows: r.rows.slice(0, 5), ms: r.ms };
  if (r.rowCount === 0) {
    return { ...base, status: 'warning', message: 'Returns 0 rows, so an empty answer would also match. Add sample data this query returns.' };
  }
  if (r.rowCount === 1) {
    return { ...base, status: 'warning', message: 'Returns only 1 row: a weak check. Add more sample data so different answers give different results.' };
  }
  return { ...base, status: 'verified' };
}

export interface FullRun {
  check: SqlCheck;
  /** Full outputs, in question order (saved as expected output on publish) */
  outputs: SqlRunResult[];
}

export async function checkReferenceQueries(schema: string, seed: string, queries: string[]): Promise<FullRun> {
  const hash = dbHash(schema, seed);
  const outputs = await Promise.all(queries.map((query) => runSql({ schema, seed, query })));
  return {
    check: { checked_at: new Date().toISOString(), results: outputs.map((r, i) => toCheck(queries[i], hash, r)) },
    outputs,
  };
}
