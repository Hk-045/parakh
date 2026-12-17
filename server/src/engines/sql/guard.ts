/**
 * Static checks before a query runs: exactly one read-only statement (SELECT or WITH … SELECT).
 * Works on a copy with comments removed and string/identifier contents blanked out, so a ';' or
 * "DELETE" inside a string literal does not count.
 */

export type GuardResult = { ok: true } | { ok: false; error: string; line?: number };

/** Comments become spaces; quoted text becomes same-length placeholders. Offsets stay aligned. */
export function maskSql(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') {
        out += ' ';
        i++;
      }
    } else if (ch === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      const stop = end === -1 ? sql.length : end + 2;
      for (; i < stop; i++) out += sql[i] === '\n' ? '\n' : ' ';
    } else if (ch === "'" || ch === '"' || ch === '`' || ch === '[') {
      const close = ch === '[' ? ']' : ch;
      out += ch;
      i++;
      while (i < sql.length) {
        if (sql[i] === close) {
          // '' inside a string is an escaped quote
          if (close !== ']' && sql[i + 1] === close) {
            out += 'xx';
            i += 2;
            continue;
          }
          break;
        }
        out += sql[i] === '\n' ? '\n' : 'x';
        i++;
      }
      if (i < sql.length) {
        out += close;
        i++;
      }
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

export const lineAt = (sql: string, index: number) => sql.slice(0, Math.max(0, index)).split('\n').length;

const WRITE_WORDS = [
  'INSERT', 'UPDATE', 'DELETE', 'DROP', 'CREATE', 'ALTER', 'ATTACH', 'DETACH', 'PRAGMA', 'VACUUM',
  'REINDEX', 'ANALYZE', 'BEGIN', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'TRUNCATE',
];

export function guardQuery(sql: string): GuardResult {
  const masked = maskSql(sql);
  const body = masked.replace(/[\s;]+$/, '');
  if (!body.trim()) return { ok: false, error: 'The query is empty.' };

  const semi = body.indexOf(';');
  if (semi !== -1) {
    return {
      ok: false,
      error: "Only one statement is allowed. Remove the ';' and everything after it.",
      line: lineAt(sql, semi),
    };
  }

  const first = body.trim().match(/^[A-Za-z]+/)?.[0]?.toUpperCase() ?? '';
  if (first === 'PRAGMA') return { ok: false, error: 'PRAGMA statements are not allowed. Write a SELECT query.' };
  if (first === 'ATTACH' || first === 'DETACH') return { ok: false, error: 'ATTACH and DETACH are not allowed. Use only the tables given.' };
  if (first !== 'SELECT' && first !== 'WITH') {
    return { ok: false, error: `Only SELECT queries are allowed (or WITH … SELECT). This one starts with ${first || 'something else'}.` };
  }

  for (const word of WRITE_WORDS) {
    const m = new RegExp(`\\b${word}\\b`, 'i').exec(body);
    if (m) {
      return {
        ok: false,
        error: `Only read queries are allowed. ${word} is not permitted.`,
        line: lineAt(sql, m.index),
      };
    }
  }
  const replaceInto = /\bREPLACE\s+INTO\b/i.exec(body);
  if (replaceInto) return { ok: false, error: 'Only read queries are allowed. REPLACE INTO is not permitted.', line: lineAt(sql, replaceInto.index) };
  if (first === 'WITH' && !/\bSELECT\b/i.test(body)) return { ok: false, error: 'A WITH query must end in a SELECT.' };
  return { ok: true };
}
