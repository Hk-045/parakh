/**
 * Before the deadline, a released result must not hand out answers to students who have not submitted yet
 * (audit P0-3a). The expected rows and KPI values are already hidden; this also hides them inside the words:
 * criterion reasons and feedback that quote an expected value ("shows 5350 instead of 3540") or spell out the
 * exact SQL fix. After the deadline the full text is shown. Pure functions, unit-tested in test:release.
 */

export interface AnswerSecrets {
  numbers: number[];
  words: string[];
  /** SQL questions the student got wrong: a sentence about one of these may not spell out the fix */
  failing?: string[];
}

const HIDDEN = 'the expected value';
const HIDDEN_FIX = 'the right clause (shown after the deadline)';

const isNumeric = (v: unknown) => typeof v === 'number' || (typeof v === 'string' && /^\s*-?[\d,]+(\.\d+)?\s*$/.test(v));
const toNumber = (v: unknown) => Number(String(v).replace(/,/g, ''));
/** Numbers too common to hide: small counts, years and question numbers would make the text unreadable. */
const tooCommon = (n: number) => (Number.isInteger(n) && Math.abs(n) < 10) || (Number.isInteger(n) && n >= 1900 && n <= 2100);

/** The answer values that a student who got them wrong must not see before the deadline. */
export function answerSecrets(checks: any, crossCheck: any): AnswerSecrets {
  const nums = new Set<number>();
  const words = new Set<string>();
  const mine = new Set<string>();
  const failing: string[] = [];
  const add = (v: unknown) => {
    if (v === null || v === undefined || v === '') return;
    if (isNumeric(v)) {
      const n = toNumber(v);
      if (Number.isFinite(n) && !tooCommon(n)) nums.add(n);
    } else if (typeof v === 'string' && v.trim().length >= 3) words.add(v.trim());
  };
  for (const r of (checks?.sql?.results ?? []) as any[]) {
    for (const row of (r.got_preview?.rows ?? []) as unknown[][]) for (const cell of row) mine.add(String(cell).toLowerCase());
    if (r.status === 'match') continue;
    failing.push(r.label);
    for (const row of (r.expected_preview?.rows ?? []) as unknown[][]) row.forEach(add);
    for (const row of (r.missing ?? []) as unknown[][]) row.forEach(add);
    (r.first_diff?.expected ?? []).forEach(add);
  }
  for (const c of (checks?.excel?.checks ?? []) as any[]) if (c.status === 'fail') add(c.expected);
  for (const r of (crossCheck?.results ?? []) as any[]) if (r.status !== 'match') add(r.expected);
  // What the student's own output already shows is theirs to see.
  const numbers = [...nums].filter((n) => !mine.has(String(n)) && !mine.has(n.toFixed(1)) && !mine.has(n.toFixed(2)));
  return { numbers, words: [...words].filter((w) => !mine.has(w.toLowerCase())), failing };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SQL_FIX =
  /\b(?:WHERE|(?:LEFT |RIGHT |INNER |FULL )?(?:OUTER )?JOIN|GROUP BY|ORDER BY|HAVING|BETWEEN)\b(?:\s*(?:[A-Z]{2,}\b|\w+\.\w+|'[^']*'|\d[\d.]*|[=<>!]+|,|[A-Za-z_]*\([^)]*\)|\w+_\w+|\*))+/g;

/** Hides the secrets in one piece of text. `sql`: also hide spelled-out SQL clauses (the exact fix). */
export function hideAnswers(text: string, s: AnswerSecrets, sql = false): string {
  if (!text) return text;
  let out = text;
  if (sql && s.failing?.length) {
    // Only in sentences about a question the student got wrong: "Q3 uses HAVING COUNT(...) = 0" on a right answer stays.
    const wrong = new RegExp(`\\b(?:${s.failing.map(escape).join('|')})\\b`);
    out = out
      .split(/(?<=[.!?])\s+/)
      .map((sentence) =>
        wrong.test(sentence)
          ? sentence.replace(SQL_FIX, HIDDEN_FIX).replace(/`[^`]*\b(?:SELECT|WHERE|JOIN|GROUP BY|HAVING|ORDER BY)\b[^`]*`/gi, HIDDEN_FIX)
          : sentence,
      )
      .join(' ');
  }
  if (s.numbers.length) {
    // A number token, not part of a word or label ("Q4", "sk-2", "v1.2"): "3540", "3,540", "₹1,15,85,000", "54389.67".
    out = out.replace(/(?<![\w.])-?\d[\d,]*(?:\.\d+)?(?![\w])/g, (m) => {
      const trail = m.match(/,+$/)?.[0] ?? '';
      const core = trail ? m.slice(0, -trail.length) : m;
      const n = toNumber(core);
      return s.numbers.some((x) => Math.abs(x - n) < 0.005) ? HIDDEN + trail : m;
    });
  }
  for (const w of s.words) out = out.replace(new RegExp(`(?<![\\w])${escape(w)}(?![\\w])`, 'gi'), HIDDEN);
  return out;
}
