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
  return text.replace(INTERNAL_PREFIX, (_m, lead: string, first: string) => `${lead}${first.toUpperCase()}`);
}
