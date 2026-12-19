/**
 * Final audit P0: grader hints must never reach students. A "hint" is text that gives the method away:
 * the join type a question needs, the function to use, an edge case hidden in the data, how to avoid integer
 * division. Such sentences belong in grader_notes (faculty and the evaluator only).
 *
 * Code finds them sentence by sentence in every student-facing field (task, "tables and columns", questions,
 * rubric descriptions and levels). AI drafts get them moved automatically; faculty edits get a warning with a
 * one-click "Move to grader notes".
 */

/** Gives the method away on its own. */
const ALWAYS: RegExp[] = [
  /\b(?:needs?|requires?|calls? for|needed)\s+(?:an?\s+|the\s+)?(?:(?:LEFT|RIGHT|FULL|INNER|OUTER|CROSS|SELF)\s+)?(?:OUTER\s+)?JOIN\b/i,
  /\b(?:LEFT|RIGHT|FULL)\s+(?:OUTER\s+)?JOIN\b/i,
  /\bINNER\s+JOIN\s+(?:would\s+)?(?:drops?|loses?|removes?|excludes?|misses?)\b/i,
  /\binteger division\b/i,
  /\b100\.0\b/,
  /\bNOT\s+(?:IN|EXISTS)\b/, // upper case only: "not in the list" is plain English
  /\b(?:strftime|julianday|COALESCE|IFNULL|NULLIF|AVERAGEIFS|COUNTIFS|SUMIFS|XLOOKUP|VLOOKUP)\s*\(/i,
  // An edge case hidden in the data ("One course has no enrollments").
  /\b(?:one|two|three|some|a few|several)\s+(?:of the\s+)?\w+\s+(?:has|have)\s+no\s+\w+/i,
];
/** Hint words that count only next to a question or a SQL / formula word ("Q2 should use ...", "must use HAVING"). */
const WITH_TOKEN = /\b(?:needs?\s+an?|should\s+use|must\s+use|needs?\s+to\s+use|instead\s+of\s+an?|make\s+sure\s+to\s+use|remember\s+to\s+use)\b/i;
const TOKEN = /\b(?:Q\d+|JOIN|GROUP BY|HAVING|WHERE|ROUND|CAST|subquery|CTE|window function|division|NULL|DISTINCT|UNION|LIMIT|ORDER BY|pivot|absolute reference)\b/i;

export function isHint(sentence: string): boolean {
  return ALWAYS.some((r) => r.test(sentence)) || (WITH_TOKEN.test(sentence) && TOKEN.test(sentence));
}

/** Sentences (or lines) of a text. Keeps the original text of each, so it can be removed exactly. */
export function sentencesOf(text: string): string[] {
  return text
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[.!?])\s+(?=[A-Z0-9("'])/))
    .map((s) => s.trim())
    .filter(Boolean);
}

export const hintSentences = (text: string) => sentencesOf(text ?? '').filter(isHint);

/** The draft fields students read. */
export interface StudentText {
  problem_statement: string;
  type_notes?: string;
  questions: { prompt: string }[];
  rubric: { name: string; description: string; levels: { label: string; description: string }[] }[];
  grader_notes?: string;
}

export interface FoundHint {
  /** problem_statement, type_notes, questions.2.prompt, rubric.1.description, rubric.1.levels.0.description */
  path: string;
  sentence: string;
}

function fields(d: StudentText): { path: string; text: string }[] {
  return [
    { path: 'problem_statement', text: d.problem_statement },
    { path: 'type_notes', text: d.type_notes ?? '' },
    ...d.questions.map((q, i) => ({ path: `questions.${i}.prompt`, text: q.prompt })),
    ...d.rubric.flatMap((c, i) => [
      { path: `rubric.${i}.description`, text: c.description },
      ...c.levels.map((l, j) => ({ path: `rubric.${i}.levels.${j}.description`, text: l.description })),
    ]),
  ];
}

export function findHints(d: StudentText): FoundHint[] {
  return fields(d).flatMap((f) => hintSentences(f.text).map((sentence) => ({ path: f.path, sentence })));
}

/** Prefix of the editor warning (client: "Move to grader notes"). Format: `Hint shown to students: [path] sentence` */
export const HINT_PREFIX = 'Hint shown to students:';
export const hintProblems = (d: StudentText) => findHints(d).map((h) => `${HINT_PREFIX} [${h.path}] ${h.sentence}`);

const removeSentence = (text: string, sentence: string) =>
  text
    .replace(sentence, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([.,;])/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

function getAt(d: any, path: string): string {
  return path.split('.').reduce((o, k) => o?.[k], d) ?? '';
}
function setAt(d: any, path: string, v: string) {
  const keys = path.split('.');
  const last = keys.pop()!;
  const parent = keys.reduce((o, k) => o[k], d);
  parent[last] = v;
}

const WHERE: Record<string, string> = { problem_statement: 'Task', type_notes: 'Tables and details' };
const label = (path: string) => {
  const m = path.match(/^questions\.(\d+)/);
  if (m) return `Q${Number(m[1]) + 1}`;
  const r = path.match(/^rubric\.(\d+)/);
  if (r) return `Rubric ${Number(r[1]) + 1}`;
  return WHERE[path] ?? path;
};

/**
 * Moves every hint sentence out of the student-facing fields into grader_notes (a copy is returned).
 * A field is never emptied: a question that is only a hint stays (and stays flagged for faculty).
 */
export function moveHintsToGraderNotes<T extends StudentText>(draft: T, only?: FoundHint[]): { draft: T; moved: number } {
  const d = structuredClone(draft) as T;
  const notes: string[] = [];
  for (const h of only ?? findHints(d)) {
    const before = getAt(d, h.path);
    if (!before.includes(h.sentence)) continue;
    const after = removeSentence(before, h.sentence);
    if (!after && /^questions\./.test(h.path)) continue;
    setAt(d, h.path, after);
    notes.push(`${label(h.path)}: ${h.sentence}`);
  }
  if (notes.length) d.grader_notes = [d.grader_notes?.trim(), ...notes].filter(Boolean).join('\n');
  return { draft: d, moved: notes.length };
}
