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
  /**
   * Round 12D #4: what each protected value is (the value check's label: "Total revenue 2024"), so a sentence that
   * praised a correct value can say so without the value ("Your submitted Total revenue 2024 matches …").
   */
  labels?: { value: number | string; label: string }[];
  /** Round 12D #4: conditions of the reference solution (normalised, spaces removed) the student's own query lacks */
  clauses?: { label: string; frag: string }[];
  /**
   * Round 14 A3: numbers that give the answer away with the student's own value: the difference ("too high by
   * 221,400" next to their 11,806,400) and the ratio or percentage gap. A phrase with one is cut out of the sentence;
   * the rest of the sentence stays.
   */
  derived?: number[];
}

/**
 * Round 12D #4: where the protected answers come from (provenance): what the assignment itself stores. Value checks
 * (Excel and dashboards, computed by code from the dataset), the SQL reference queries, and the student's own SQL
 * answers (a condition already in their query is theirs to read). Text the task itself shows is never protected.
 */
export interface ProtectSource {
  value_checks?: { label: string; expected: string; percent?: boolean }[];
  reference_queries?: { label: string; query: string }[];
  own_sql?: { label: string; query: string }[];
  /** Problem statement and question text: values students are given are not secrets */
  public_text?: string;
}


const isNumeric = (v: unknown) => typeof v === 'number' || (typeof v === 'string' && /^\s*-?[\d,]+(\.\d+)?\s*$/.test(v));
const toNumber = (v: unknown) => Number(String(v).replace(/,/g, ''));
/** Numbers too common to hide: small counts, years and question numbers would make the text unreadable. */
const tooCommon = (n: number) => (Number.isInteger(n) && Math.abs(n) < 10) || (Number.isInteger(n) && n >= 1900 && n <= 2100);

/**
 * The answer values a student must not see before the deadline. SQL: the expected rows of the questions they got
 * wrong (their own output is on their screen anyway). Round 12D #4: Excel and dashboard values are protected whether
 * the student got them right or not (the result page says "Expected values open after the deadline", so the words
 * must not confirm them either), and the SQL reference's conditions are protected when the student's query lacks them.
 */
export function answerSecrets(checks: any, crossCheck: any, src: ProtectSource = {}): AnswerSecrets {
  const nums = new Set<number>();
  const words = new Set<string>();
  const mine = new Set<string>();
  const failing: string[] = [];
  const labels: { value: number | string; label: string }[] = [];
  const add = (v: unknown, label?: string) => {
    if (v === null || v === undefined || v === '') return;
    if (isNumeric(v)) {
      const n = toNumber(v);
      if (Number.isFinite(n) && !tooCommon(n)) {
        nums.add(n);
        if (label) labels.push({ value: n, label });
      }
    } else if (typeof v === 'string' && v.trim().length >= 3) {
      words.add(v.trim());
      if (label) labels.push({ value: v.trim(), label });
    }
  };
  for (const r of (checks?.sql?.results ?? []) as any[]) {
    for (const row of (r.got_preview?.rows ?? []) as unknown[][]) for (const cell of row) mine.add(String(cell).toLowerCase());
    if (r.status === 'match') continue;
    failing.push(r.label);
    for (const row of (r.expected_preview?.rows ?? []) as unknown[][]) row.forEach((v) => add(v));
    for (const row of (r.missing ?? []) as unknown[][]) row.forEach((v) => add(v));
    (r.first_diff?.expected ?? []).forEach((v: unknown) => add(v));
  }
  const derived = new Set<number>();
  // Round 14 A3: the gap between the student's value and the expected one, which gives the answer away with their own number.
  const gap = (got: unknown, expected: unknown) => {
    if (!isNumeric(expected)) return;
    const g = typeof got === 'string' ? got.replace(/^(?:₹|\$|Rs\.?|INR)\s?/, '').trim() : got;
    if (!isNumeric(g)) return;
    const a = toNumber(g);
    const e = toNumber(expected);
    if (!Number.isFinite(a) || !Number.isFinite(e) || Math.abs(a - e) < 1e-9) return;
    for (const d of [Math.abs(a - e)]) if (!tooCommon(Math.round(d * 100) / 100)) derived.add(Math.round(d * 100) / 100);
    if (e !== 0) derived.add(Math.round((Math.abs(a - e) / Math.abs(e)) * 100 * 100) / 100); // percentage gap
    if (e !== 0 && a !== 0) for (const r of [a / e, e / a]) if (r > 0 && Math.abs(r - 1) > 1e-6) derived.add(Math.round(r * 10000) / 10000);
  };
  for (const c of (checks?.excel?.checks ?? []) as any[]) {
    if (c.kind === 'value' || c.expected !== undefined) add(c.expected, c.label);
    if (c.kind === 'value' && c.found?.value !== undefined) gap(c.found.value, c.expected);
  }
  for (const r of (crossCheck?.results ?? []) as any[]) {
    add(r.expected, r.label);
    if (r.shown) gap(r.shown, r.expected);
  }
  for (const v of src.value_checks ?? []) {
    add(v.expected, v.label);
    // A share stored as 0.6 is also written 60 or 60%.
    if (v.percent && isNumeric(v.expected)) add(Math.round(toNumber(v.expected) * 100 * 100) / 100, v.label);
  }
  // Values the task itself gives students (a threshold, a year, a city) are not secrets.
  const pub = publicTokens(src.public_text ?? '');
  // What the student's own SQL output already shows is theirs to see.
  const numbers = [...nums].filter((n) => !mine.has(String(n)) && !mine.has(n.toFixed(1)) && !mine.has(n.toFixed(2)) && !pub.numbers.has(n));
  const wordList = [...words].filter((w) => !mine.has(w.toLowerCase()) && !pub.words.has(w.toLowerCase()));
  return {
    numbers,
    words: wordList,
    failing,
    labels: labels.filter((l) => (typeof l.value === 'number' ? numbers.includes(l.value) : wordList.includes(l.value))),
    clauses: referenceClauses(src.reference_queries ?? [], src.own_sql ?? []),
    derived: [...derived].filter((n) => !pub.numbers.has(n)),
  };
}

/** A derived number as written: "221,400", "₹2.2 lakh" is not attempted; "1.9%" matches within its own rounding. */
function isDerived(token: string, derived: number[]): boolean {
  const digits = token.replace(/^(?:₹|\$|Rs\.?|INR)\s?/, '').replace(/,+$/, '').replace(/,/g, '');
  const n = Number(digits);
  if (!Number.isFinite(n)) return false;
  const decimals = digits.includes('.') ? digits.split('.')[1].length : 0;
  const half = Math.max(0.005, Math.pow(10, -decimals) / 2);
  return derived.some((d) => Math.abs(d - n) <= half + 1e-9 && !(Number.isInteger(n) && Math.abs(n) < 10));
}

const DERIVED_PHRASE = /\s*(?:\b(?:by|of|about|around|roughly|nearly|approximately|approx\.?|some|an extra|extra)\s+|~\s*)?((?:₹|\$|Rs\.?|INR)?\s?(?<![\w.])-?\d[\d,]*(?:\.\d+)?)(?![\w])(\s*(?:%|percent|x|times))?(\s+(?:too high|too low|too many|too few|more|less|extra|higher|lower|over|under)\b)?/gi;

/** Round 14 A3: the sentence with every phrase that states a derived number cut out ("inflating revenue by 221,400" → "inflating revenue"). */
export function withoutDerived(sentence: string, derived: number[] | undefined): string {
  if (!derived?.length) return sentence;
  const out = sentence.replace(DERIVED_PHRASE, (m, num: string, unit: string | undefined, tail: string | undefined) => {
    if (!isDerived(num, derived)) return m;
    // "2% too high" keeps its direction ("too high"); "by 221,400" goes whole.
    return tail ? ` ${tail.trim()}` : '';
  });
  return out === sentence ? sentence : out.replace(/\s+([.,;:!?)])/g, '$1').replace(/\(\s*\)/g, '').replace(/\s{2,}/g, ' ');
}

function publicTokens(text: string): { numbers: Set<number>; words: { has(w: string): boolean } } {
  const numbers = new Set<number>();
  for (const m of text.matchAll(NUMBER)) {
    const n = toNumber(m[0].replace(/^(?:₹|\$|Rs\.?|INR)\s?/, '').replace(/,+$/, ''));
    if (Number.isFinite(n)) numbers.add(n);
  }
  const low = text.toLowerCase();
  // A word value counts as public when the task text contains it as a whole word.
  return { numbers, words: new PublicWords(low) };
}

/** Word values the task shows (checked lazily against the lower-cased task text). */
class PublicWords {
  constructor(private text: string) {}
  has(w: string) {
    return !!this.text && new RegExp(`(?<![\\w])${escape(w)}(?![\\w])`, 'i').test(this.text);
  }
}

// ---------------------------------------------------------------------------
// SQL reference conditions (Round 12D #4): "HAVING COUNT(*) >= 3" spelled out before the deadline hands over the fix.
// ---------------------------------------------------------------------------
/** Lower case, no comments, no table qualifiers ("o.amount" → "amount"), one kind of quote, no spaces. */
export function sqlKey(t: string): string {
  return t
    .toLowerCase()
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/[`"‘’“”]/g, "'")
    .replace(/\b[a-z_][a-z0-9_]*\.(?=[a-z_*])/g, '')
    .replace(/\s+/g, '')
    .replace(/;+$/, '');
}

const CLAUSE_START = /\b(where|having|limit|on|and|or|when|order\s+by|group\s+by|select|from|join|left\s+join|inner\s+join|right\s+join|union|then|else|end)\b/gi;
/** A condition that decides the answer: a comparison, a range, a list, a pattern or a row limit. */
const DECIDES = /(<=|>=|<>|!=|=|<|>|\bbetween\b|\bin\s*\(|\blike\b|^limit\b)/i;

/** The conditions of each reference query that the student's own answer (any question) does not already contain. */
export function referenceClauses(refs: { label: string; query: string }[], own: { label: string; query: string }[]): { label: string; frag: string }[] {
  const mineAll = own.map((o) => sqlKey(o.query ?? '')).join('|');
  const out: { label: string; frag: string }[] = [];
  for (const r of refs) {
    const q = (r.query ?? '').replace(/--[^\n]*/g, ' ');
    const parts: string[] = [];
    let last = 0;
    let lastKw = '';
    for (const m of q.matchAll(CLAUSE_START)) {
      parts.push(`${lastKw} ${q.slice(last, m.index)}`.trim());
      lastKw = /^(and|or|when|on|where|having|then|else|end)$/i.test(m[1]) ? '' : m[1];
      last = m.index! + m[0].length;
    }
    parts.push(`${lastKw} ${q.slice(last)}`.trim());
    for (const part of parts) {
      const p = part.replace(/^\(+|\)+$/g, '').trim();
      if (!DECIDES.test(p)) continue;
      const frag = sqlKey(p);
      // Too short to be a give-away ("x=1"), or already in the student's own query: not protected.
      if (frag.length < 6 || mineAll.includes(frag)) continue;
      if (!out.some((o) => o.frag === frag)) out.push({ label: r.label, frag });
    }
  }
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A number token, not part of a word or label ("Q4", "sk-2", "v1.2"): "3540", "3,540", "₹1,15,85,000", "54389.67". */
const NUMBER = /(?:(?:₹|\$|Rs\.?|INR)\s?)?(?<![\w.])-?\d[\d,]*(?:\.\d+)?(?![\w])/g;

/** Dates, times and marks are never answers ("2024-03-15", "18:29", "8/10", "2 of 4 marks"): they are blanked before the scan. */
const NOT_ANSWERS = /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b|\b\d{1,2}:\d{2}(?::\d{2})?\b|\b\d+(?:\.\d+)?\s*(?:\/|of|out of)\s*\d+(?:\.\d+)?\s*marks?\b|\b\d+(?:\.\d+)?\s*\/\s*\d+(?:\.\d+)?\b(?!\s*(?:%|\d))/gi;

/** Indian and short scales: "1.16 Cr", "11.6 lakh", "54.4K". The display rounds, so a match within half a step counts. */
const SCALED = /(?:(?:₹|\$|Rs\.?|INR)\s?)?(?<![\w.])(\d[\d,]*(?:\.\d+)?)\s?(crores?|cr|lakhs?|lacs?|l|k|mn|million|bn|billion)\b/gi;
const SCALE: Record<string, number> = { cr: 1e7, crore: 1e7, crores: 1e7, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, l: 1e5, k: 1e3, mn: 1e6, million: 1e6, bn: 1e9, billion: 1e9 };

/** The protected values a sentence names (Round 12D #4: also used to say which value it was about). */
function namedValues(sentence: string, s: AnswerSecrets): (number | string)[] {
  const found: (number | string)[] = [];
  const text = sentence.replace(NOT_ANSWERS, ' ');
  if (s.numbers.length) {
    for (const m of text.matchAll(NUMBER)) {
      const n = toNumber(m[0].replace(/^(?:₹|\$|Rs\.?|INR)\s?/, '').replace(/,+$/, ''));
      const hit = s.numbers.find((x) => Math.abs(x - n) < 0.005);
      if (hit !== undefined) found.push(hit);
    }
    for (const m of text.matchAll(SCALED)) {
      const digits = m[1].replace(/,/g, '');
      const unit = SCALE[m[2].toLowerCase()] ?? 1;
      const decimals = digits.includes('.') ? digits.split('.')[1].length : 0;
      const value = Number(digits) * unit;
      const half = (Math.pow(10, -decimals) * unit) / 2;
      const hit = s.numbers.find((x) => Math.abs(x) >= 1000 && Math.abs(x - value) <= half + 1e-9);
      if (hit !== undefined) found.push(hit);
    }
  }
  for (const w of s.words) if (new RegExp(`(?<![\\w])${escape(w)}(?![\\w])`, 'i').test(sentence)) found.push(w);
  return found;
}

/** A reference-query condition the sentence spells out (Round 12D #4). */
function namedClause(sentence: string, s: AnswerSecrets): { label: string; frag: string } | undefined {
  if (!s.clauses?.length) return undefined;
  const key = sentence.toLowerCase().replace(/[`"‘’“”]/g, "'").replace(/\b[a-z_][a-z0-9_]*\.(?=[a-z_*])/g, '').replace(/\s+/g, '');
  return s.clauses.find((c) => key.includes(c.frag));
}

/** True when the sentence names an expected value the student must not see yet. */
function leaks(sentence: string, s: AnswerSecrets): boolean {
  if (namedClause(sentence, s)) return true;
  if (s.numbers.length) {
    for (const m of sentence.replace(NOT_ANSWERS, ' ').matchAll(NUMBER)) {
      const n = toNumber(m[0].replace(/^(?:₹|\$|Rs\.?|INR)\s?/, '').replace(/,+$/, ''));
      if (s.numbers.some((x) => Math.abs(x - n) < 0.005)) return true;
    }
  }
  return namedValues(sentence, s).length > 0;
}

const LEVEL = /^((?:[-•*]\s+)?(?:(?:Full|Partial|Missing|Partly met|Met|Not met|Incorrect number)\s*[:.]\s*)?)/i;
const list = (xs: string[]) => (xs.length < 2 ? xs[0] : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/**
 * One clean sentence in place of a sentence that names an expected value (final audit P1): never a patched sentence
 * like "instead of a the right clause" or "misses the 'the expected value' row".
 */
const NEGATIVE = /\b(miss(?:es|ing)?|drops?|dropped|omits?|omitted|lacks?|leaves? out|left out|excluded?|excludes|instead of|should (?:be|return|show|give)|expected|differs?|different|wrong|incorrect|does(?:n't| not) match|mismatch|off by|rather than|but|however|error|fail(?:s|ed)?)\b/i;
const POSITIVE = /\b(correct(?:ly)?|right|match(?:es|ed|ing)?|accurate(?:ly)?|exact(?:ly)?|well|good|clean|✓|spot on|as required|properly)\b|✓/i;

function cleanSentence(sentence: string, sql = true, s?: AnswerSecrets): string {
  const prefix = sentence.match(LEVEL)?.[1] ?? '';
  const qs = [...new Set([...sentence.matchAll(/\bQ\d+\b/g)].map((m) => m[0]))];
  const who = qs.length ? list(qs) : '';
  // Round 12D #4: the fix of a SQL question, spelled out from the reference solution.
  const clause = s ? namedClause(sentence, s) : undefined;
  if (clause) {
    const q = who || clause.label;
    return `${prefix}${q ? `${q}: a` : 'A'} filter, grouping or limit needs to change; the exact condition opens after the deadline.`;
  }
  // Round 12D #4: praise for a correct protected value keeps the praise, not the value.
  if (s && POSITIVE.test(sentence) && !NEGATIVE.test(sentence)) {
    const named = namedValues(sentence, s);
    const names = [...new Set(named.map((v) => s.labels?.find((l) => l.value === v)?.label).filter((x): x is string => !!x))];
    if (names.length) {
      const what = list(names.map((n) => n.replace(/^(?:the|your)\s+/i, '')));
      return `${prefix}Your submitted ${names.length > 1 ? `values for ${what} match` : `${what} figure matches`} the required calculation.`;
    }
    return `${prefix}${who ? `${who}: your` : 'Your'} submitted ${qs.length > 1 ? 'values match' : 'value matches'} the required ${sql ? 'result' : 'calculation'}.`;
  }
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
  if (!text || (!s.numbers.length && !s.words.length && !s.clauses?.length && !s.derived?.length)) return text;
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
        let next = guardSentence(sentence, s, sql);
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

/**
 * Round 14 A3: one sentence made safe while keeping as much of its meaning as possible: a phrase stating a derived
 * number is cut out; then, when the sentence has clauses ("…; no top 3 churn drivers given."), only a clause that
 * names an expected value is replaced; otherwise the whole sentence gets the clean line (as before).
 */
function guardSentence(sentence: string, s: AnswerSecrets, sql: boolean): string {
  const trimmed = withoutDerived(sentence, s.derived);
  if (trimmed !== sentence && !leaks(trimmed, s) && !(s.derived?.length && derivedIn(trimmed, s.derived))) return trimmed;
  const base = trimmed;
  const isLeak = (t: string) => leaks(t, s) || (!!s.derived?.length && derivedIn(t, s.derived));
  if (!isLeak(base)) return base;
  // Round 14.1: only the number goes when the sentence still says something without it
  // ("… in Calc!I4 is typed in as 54389.67 instead of a formula." → "… is typed in instead of a formula.").
  // (Praise of a correct value keeps its own clean line: "Your submitted … figure matches the required calculation.")
  const praise = POSITIVE.test(base) && !NEGATIVE.test(base);
  const cut = praise ? base : withoutNamedNumbers(base, s);
  if (cut !== base && !isLeak(cut) && keepsMeaning(cut)) return cut;
  const prefix = base.match(LEVEL)?.[1] ?? '';
  const body = base.slice(prefix.length);
  const parts = body.split(/;\s+/);
  if (parts.length > 1 && parts.some((p) => !isLeak(p))) {
    const end = /[.!?]$/.test(body) ? body.slice(-1) : '';
    const fixed = parts.map((p, i) => {
      const bareP = i === parts.length - 1 && end ? p.slice(0, -1) : p;
      if (!isLeak(bareP)) return bareP;
      const clean = i === 0 && /incorrect number/i.test(prefix)
        ? 'the number stated does not match the expected result (the exact value opens after the deadline)'
        : cleanSentence(bareP, sql, s).replace(/[.!?]$/, '');
      return i === 0 ? clean : clean.charAt(0).toLowerCase() + clean.slice(1);
    });
    return `${prefix}${fixed.join('; ')}${end}`;
  }
  return cleanSentence(base, sql, s);
}

/** " as 54389.67", " of 11,806,400", " = 4970", ": 0.963": a protected or derived number after a joining word, cut out. */
const NAMED_NUMBER = /\s+(?:as|at|of|=|:)\s*((?:₹|\$|Rs\.?|INR)?\s?-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|(?:₹|\$|Rs\.?|INR)?\s?-?\d+(?:\.\d+)?)(?![\w]|\.\d)/gi;
function withoutNamedNumbers(sentence: string, s: AnswerSecrets): string {
  let blocked = false;
  const out = sentence.replace(NAMED_NUMBER, (m, num: string, at: number) => {
    const n = toNumber(num.replace(/^(?:₹|\$|Rs\.?|INR)\s?/, ''));
    if (!(s.numbers.some((x) => Math.abs(x - n) < 0.005) || isDerived(num, s.derived ?? []))) return m;
    // "expected revenue of X", "the correct total is X": the number IS the point; leave it to the clean line.
    if (/\b(?:expected|should|correct|right|actual|true|required)\b(?:\s+\S+){0,4}\s*$/i.test(sentence.slice(0, at))) blocked = true;
    return '';
  });
  return blocked ? sentence : out;
}
/** A sentence left with a dangling word ("… is typed in as.", "Revenue of.") or almost nothing has lost its meaning. */
function keepsMeaning(t: string): boolean {
  const body = t.replace(LEVEL, '').trim();
  if (body.split(/\s+/).length < 4) return false;
  if (/\b(?:of|as|at|the|a|an|than|to|is|be|was|were|by|instead|got|returns?|shows?|equals?)\s*[.!?,;:]?$/i.test(body)) return false;
  return !/\b(?:as|of|at|than|to|by)\s*[,;:.]/i.test(body);
}

function derivedIn(t: string, derived: number[]): boolean {
  for (const m of t.replace(NOT_ANSWERS, ' ').matchAll(NUMBER)) if (isDerived(m[0], derived)) return true;
  return false;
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

/**
 * Round 12D #4: the protected values a piece of faculty-written text names (it is shown to the student word for word,
 * so the faculty is warned at preview and release instead). Values as written in the answer key; a reference-query
 * condition is reported by its question.
 */
export function protectedIn(text: string, s: AnswerSecrets): string[] {
  if (!text) return [];
  const out = new Set<string>();
  for (const v of namedValues(text, s)) out.add(typeof v === 'number' ? String(v) : `"${v}"`);
  for (const c of s.clauses ?? []) {
    if (namedClause(text, { ...s, clauses: [c] })) out.add(`the ${c.label} reference condition`);
  }
  return [...out];
}

/** Where the faculty's own words name a protected value: [{ where: "Note to student", values: ["11585000"] }]. */
export function facultyTextWarnings(
  final: { note_to_student?: string | null; criteria?: { name?: string; faculty_note?: string | null }[]; strengths?: string[]; improvements?: string[] },
  ai: { strengths?: string[]; improvements?: string[] } | null,
  s: AnswerSecrets,
): { where: string; values: string[] }[] {
  const out: { where: string; values: string[] }[] = [];
  const add = (where: string, text: string | null | undefined) => {
    const values = protectedIn(text ?? '', s);
    if (values.length) out.push({ where, values });
  };
  add('Note to the student', final.note_to_student);
  for (const c of final.criteria ?? []) add(`Your note on ${c.name ?? 'a skill'}`, c.faculty_note);
  (final.strengths ?? []).forEach((t, i) => !(ai?.strengths ?? []).includes(t) && add(`What they did well, point ${i + 1}`, t));
  (final.improvements ?? []).forEach((t, i) => !(ai?.improvements ?? []).includes(t) && add(`What to improve, point ${i + 1}`, t));
  return out;
}
