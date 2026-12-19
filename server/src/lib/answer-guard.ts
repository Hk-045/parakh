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
    // A currency sign or unit in front goes with the number, so the text never reads "₹the expected value".
    out = out.replace(/(?:(?:₹|\$|Rs\.?|INR)\s?)?(?<![\w.])-?\d[\d,]*(?:\.\d+)?(?![\w])/g, (m) => {
      const num = m.replace(/^(?:₹|\$|Rs\.?|INR)\s?/, '');
      const trail = num.match(/,+$/)?.[0] ?? '';
      const core = trail ? num.slice(0, -trail.length) : num;
      const n = toNumber(core);
      return s.numbers.some((x) => Math.abs(x - n) < 0.005) ? HIDDEN + trail : m;
    });
  }
  for (const w of s.words) out = out.replace(new RegExp(`(?<![\\w])${escape(w)}(?![\\w])`, 'gi'), HIDDEN);
  return tidy(out);
}

/** One plain phrase, never a stutter: "the expected value (the expected value)" or "the expected value and the expected value". */
function tidy(t: string): string {
  if (!t.includes(HIDDEN)) return t;
  const h = escape(HIDDEN);
  return t
    .replace(new RegExp(`${h}\\s*\\(\\s*${h}\\s*\\)`, 'g'), HIDDEN)
    .replace(new RegExp(`${h}(?:\\s*(?:,|/|and|or|-|–)\\s*${h})+`, 'g'), 'the expected values')
    .replace(/the expected values?\s*%/g, (m) => m.replace(/\s*%$/, ''))
    // "expected 4970" → not "expected the expected value"
    .replace(/\b(e)xpected:?\s+(?=the expected value)/gi, (_m, e: string) => (e === 'E' ? '\u0000' : ''))
    .replace(/\u0000the/g, 'The');
}

/** Keys that hold an expected answer: before the deadline they never reach a student, whatever object they sit in. */
const ANSWER_KEYS = new Set(['expected', 'expected_rows', 'expected_preview', 'expected_output', 'expected_value', 'reference_query', 'model_answer', 'first_diff', 'missing']);

/**
 * The whole student response, made safe before the deadline (audit P0-3): every string is passed through
 * hideAnswers (criterion reasons, evidence quotes and tooltips, chips, feedback, check details, notes) and every
 * answer-holding key is emptied. `keep` names keys whose text is the student's own (their output, their message).
 */
export function guardDeep<T>(value: T, s: AnswerSecrets, sql: boolean, keep: ReadonlySet<string> = new Set()): T {
  const walk = (v: unknown, key?: string): unknown => {
    // Ids and timestamps are never answer text, and a UUID segment or "18:29" must not be touched.
    if (key && (keep.has(key) || /(?:^id|_id|_at|_until)$/.test(key))) return v;
    if (key && ANSWER_KEYS.has(key)) return v === null || v === undefined ? v : null;
    if (typeof v === 'string') return hideAnswers(v, s, sql);
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x, k)]));
    }
    return v;
  };
  return walk(value) as T;
}
