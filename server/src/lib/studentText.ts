/**
 * Round 13 #11a: rubric text carries labels meant for the grader ("Output only:", "Method only:", "Process:") that
 * keep output and method marks apart. Students saw them verbatim ("Correct answers: Output only: all three computed
 * answers…"). On student-facing surfaces they are removed at the start of a sentence (or after a level label such
 * as "Full: "); faculty screens keep them. Nothing stored changes.
 */
const INTERNAL_PREFIX =
  /(^|[.!?]\s+|^\s*[A-Z][A-Za-z ]{0,20}:\s+)(?:Output only|Method only|Process only|Results? only|Output|Method|Process)\s*:\s+([A-Za-z])/g;

export function studentRubricText(text: string): string;
export function studentRubricText(text: string | null | undefined): string | null | undefined;
export function studentRubricText(text: string | null | undefined): string | null | undefined {
  if (!text) return text;
  return blankCapText(text.replace(INTERNAL_PREFIX, (_m, lead: string, first: string) => `${lead}${first.toUpperCase()}`));
}

/**
 * Round 14.1: the blank-SQL cap in plain words for students, also for results stored before it:
 * "Marks capped by code: Q2, Q3, Q5 were not answered, so they earn nothing here; only the other 2 of 5 queries count."
 * → "Q2, Q3 and Q5 were not answered, so they earn no marks here." Typed-in caps keep their wording. Marks unchanged.
 */
const BLANK_CAP_OLD = /(?:Marks capped by code:\s*)?((?:Q[\w.]+)(?:,\s*Q[\w.]+)*(?:\s+and\s+Q[\w.]+)?) (was|were) not answered, so (?:it earns|they earn) (?:nothing|no marks) here(?:; only the other \d+ of \d+ queries count)?/g;
export function blankCapText(text: string): string {
  return text.replace(BLANK_CAP_OLD, (_m, list: string, verb: string) => {
    const xs = list.split(/,\s*|\s+and\s+/).filter(Boolean);
    const words = xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
    return `${words} ${verb} not answered, so ${xs.length === 1 ? 'it earns' : 'they earn'} no marks here`;
  });
}

/**
 * Round 13.3: the student result shows the skill's level on its own line ("This falls in the Full level…"), so a
 * reason that opens with that same level name ("Full: …", "Partial: Full (slightly below): …") repeats it. On
 * student surfaces the leading level name(s) and colon are dropped, using this skill's own rubric level labels;
 * the rest of the text stays verbatim. Faculty screens keep it as stored.
 */
export function withoutLevelPrefix(text: string, labels: string[]): string;
export function withoutLevelPrefix(text: string | null | undefined, labels: string[]): string | null | undefined;
export function withoutLevelPrefix(text: string | null | undefined, labels: string[]): string | null | undefined {
  if (!text) return text;
  const names = labels.map((l) => l.trim()).filter(Boolean).map((l) => l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!names.length) return text;
  const lead = new RegExp(`^\\s*(?:${names.join('|')})(?:\\s*\\([^)]{0,40}\\))?\\s*(?:level)?\\s*:\\s+`, 'i');
  let out = text;
  for (let i = 0; i < 3 && lead.test(out); i++) out = out.replace(lead, '');
  if (out === text || !out.trim()) return text;
  return out.charAt(0).toUpperCase() + out.slice(1);
}
