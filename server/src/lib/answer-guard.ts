/**
 * Before the deadline, a released result must not hand out answers to students who have not submitted yet
 * (audit P0-3a). The expected rows and KPI values are already hidden; this also hides them inside the words:
 * a sentence that quotes an expected value ("shows 5350 instead of 3540", "misses the 'Machine Learning Basics' row")
 * is replaced whole with a clean sentence (final audit P1). The approach and SQL keywords are not touched.
 * After the deadline the full text is shown. Pure functions, unit-tested in test:release.
 */

export interface AnswerSecrets {
  numbers: number[];
  words: string[];
  /** SQL questions the student got wrong: a sentence about one of these may not spell out the fix */
  failing?: string[];
}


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
/** A number token, not part of a word or label ("Q4", "sk-2", "v1.2"): "3540", "3,540", "₹1,15,85,000", "54389.67". */
const NUMBER = /(?:(?:₹|\$|Rs\.?|INR)\s?)?(?<![\w.])-?\d[\d,]*(?:\.\d+)?(?![\w])/g;

/** True when the sentence names an expected value the student must not see yet. */
function leaks(sentence: string, s: AnswerSecrets): boolean {
  if (s.numbers.length) {
    for (const m of sentence.matchAll(NUMBER)) {
      const n = toNumber(m[0].replace(/^(?:₹|\$|Rs\.?|INR)\s?/, '').replace(/,+$/, ''));
      if (s.numbers.some((x) => Math.abs(x - n) < 0.005)) return true;
    }
  }
  return s.words.some((w) => new RegExp(`(?<![\\w])${escape(w)}(?![\\w])`, 'i').test(sentence));
}

const LEVEL = /^((?:[-•*]\s+)?(?:(?:Full|Partial|Missing|Partly met|Met|Not met)\s*[:.]\s*)?)/i;
const list = (xs: string[]) => (xs.length < 2 ? xs[0] : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/**
 * One clean sentence in place of a sentence that names an expected value (final audit P1): never a patched sentence
 * like "instead of a the right clause" or "misses the 'the expected value' row".
 */
function cleanSentence(sentence: string, sql = true): string {
  const prefix = sentence.match(LEVEL)?.[1] ?? '';
  const qs = [...new Set([...sentence.matchAll(/\bQ\d+\b/g)].map((m) => m[0]))];
  const who = qs.length ? list(qs) : '';
  // Round 3 P2-11: workbooks and dashboards have values, not rows.
  if (!sql && /\b(miss(?:es|ing)?|drops?|dropped|omits?|omitted|lacks?|leaves? out|left out|excluded?|excludes|instead of|should (?:be|return|show|give)|expected|differs?|different|wrong|incorrect|does(?:n't| not) match|mismatch|off by|rather than)\b/i.test(sentence)) {
    return `${prefix}${who ? `${who}: one` : 'One'} or more expected values differ; the exact values open after the deadline.`;
  }
  if (/\b(miss(?:es|ing)?|drops?|dropped|omits?|omitted|lacks?|leaves? out|left out|excluded?|excludes)\b/i.test(sentence)) {
    return `${prefix}${who || 'Your answer'} ${qs.length > 1 ? 'miss' : 'misses'} one or more expected rows; the exact rows open after the deadline.`;
  }
  if (/\b(instead of|should (?:be|return|show|give)|expected|differs?|different|wrong|incorrect|does(?:n't| not) match|mismatch|off by|rather than)\b/i.test(sentence)) {
    return `${prefix}${who ? `${who}${qs.length > 1 ? "'" : "'s"} output` : 'One value'} ${qs.length > 1 ? 'differ' : 'differs'} from the expected result; the exact values open after the deadline.`;
  }
  return `${prefix}${who ? `${who}: the` : 'The'} exact expected values open after the deadline.`;
}

/**
 * Hides expected values in one piece of text, sentence by sentence: a sentence that names one is replaced whole
 * by a clean sentence; every other sentence (SQL keywords, the approach, the student's own numbers) stays as written.
 * `_sql` is kept for callers; SQL text is no longer rewritten.
 */
export function hideAnswers(text: string, s: AnswerSecrets, sql = false): string {
  if (!text || (!s.numbers.length && !s.words.length)) return text;
  return text
    .split(/\n/)
    .map((line) => {
      // Round 2 P1: a bracketed aside that names an expected value goes whole ("(e.g. it returns 4970)"), so a
      // sentence is never replaced from inside a bracket and the bracket is never left open.
      let bare = line.replace(/\s*\(([^()]*)\)/g, (m, inner: string) => (leaks(inner, s) ? '' : m));
      // A bracket opened and never closed whose tail names a value: the aside goes to the end of the line.
      const lastOpen = bare.lastIndexOf('(');
      if (lastOpen > -1 && !bare.slice(lastOpen).includes(')') && leaks(bare.slice(lastOpen), s)) {
        const head = bare.slice(0, lastOpen).trimEnd();
        bare = /[.!?:;]$/.test(head) ? head : `${head}.`;
      }
      const out: string[] = [];
      // Round 3 P2-10: the same sentence twice in a row (also with a different level prefix) is said once, and a
      // sentence a removal left starting in lower case gets its capital back.
      const same = (x: string, y: string | undefined) => y !== undefined && x.replace(LEVEL, '').trim().toLowerCase() === y.replace(LEVEL, '').trim().toLowerCase();
      for (const sentence of bare.split(/(?<=[.!?])\s+(?=[A-Z0-9("'`•*-])/)) {
        let next = leaks(sentence, s) ? cleanSentence(sentence, sql) : sentence;
        if (bare !== line || next !== sentence) next = next.replace(/^(\s*)([a-z])(?=[a-z]*\b(?![._]))/, (_m, sp: string, ch: string) => sp + ch.toUpperCase());
        if (!same(next, out[out.length - 1])) out.push(next);
      }
      const joined = out.join(' ');
      // Only text we changed is tidied; a line that names no expected value comes back exactly as written.
      if (bare === line && joined === line) return line;
      return balanceBrackets(bare === line ? joined : joined.replace(/\s+([.,;:!?])/g, '$1').replace(/^\s+/, line.match(/^\s*/)![0]));
    })
    .join('\n');
}

/** Drops any bracket left without its partner (a last guard: redacted text never shows "(" or ")" alone). */
export function balanceBrackets(t: string): string {
  const open: number[] = [];
  const drop = new Set<number>();
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '(') open.push(i);
    else if (t[i] === ')') {
      if (open.length) open.pop();
      else drop.add(i);
    }
  }
  for (const i of open) drop.add(i);
  if (!drop.size) return t;
  return [...t].filter((_, i) => !drop.has(i)).join('').replace(/\s{2,}/g, ' ');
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
