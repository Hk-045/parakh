/**
 * Round 14.2 #2: the folded "Answer key & marking guide" line, from everything the evaluator gets: grader notes,
 * SQL model answers (one reference query per question) and expected values. "No answer key yet" only when none
 * of them exists. Used by the create page and the assignment detail page (same component). No imports.
 */
export function answerKeySummary(d: { grader_notes?: string; submission_type: string; questions: { reference_query?: string }[]; value_checks?: unknown[] }): string {
  const q = (n: number) => `${n} ${n === 1 ? 'question' : 'questions'}`
  const models = d.submission_type === 'sql' ? d.questions.filter((x) => !!x.reference_query?.trim()).length : 0
  const values = d.value_checks?.length ?? 0
  if (d.grader_notes?.trim()) return `Answer key ready for ${q(Math.max(d.questions.length, models))}`
  if (models) return `Answer key ready for ${q(models)}`
  if (values) return `Answer key ready: ${values} expected ${values === 1 ? 'value' : 'values'}`
  return 'No answer key yet: the AI marks from the rubric alone'
}
