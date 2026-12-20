/**
 * Round 8: point at the field a publish/autosave problem is about. Server problems start with the field:
 * "Q12: …", "Q12 has no text.", "Criterion 3 (Name): …", "<criterion name>: …", "Questions: …", "Title: …".
 */
export function problemField(problem: string, rubricNames: string[]): string | null {
  let m = /^Q(\d+)\b/.exec(problem)
  if (m) return `[data-field="q-${Number(m[1]) - 1}"]`
  m = /^(?:Criterion|Rubric row) (\d+)\b/.exec(problem)
  if (m) return `[data-field="c-${Number(m[1]) - 1}"]`
  const ci = rubricNames.findIndex((n) => n.trim() !== '' && problem.startsWith(`${n.trim()}:`))
  if (ci !== -1) return `[data-field="c-${ci}"]`
  if (/^Questions:|at least one question/i.test(problem)) return '[data-field="questions"]'
  if (/^Rubric\b|rubric criterion/i.test(problem)) return '[data-field="rubric"]'
  if (/^Title:|^Add a title/.test(problem)) return '#d-title'
  if (/^Task description:|^Add a task description/.test(problem)) return '#d-task'
  if (/^Type notes:/.test(problem)) return '#d-notes'
  if (/^Grader notes:/.test(problem)) return '#d-grader'
  return null
}

/** Scroll the field into view and outline it for a moment (amber, like evidence highlights). */
export function showField(selector: string | null): boolean {
  if (!selector) return false
  const el = document.querySelector<HTMLElement>(selector)
  if (!el) return false
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  el.classList.add('pk-field-flash')
  setTimeout(() => el.classList.remove('pk-field-flash'), 2600)
  const input = el.matches('input, textarea') ? el : el.querySelector<HTMLElement>('input, textarea')
  input?.focus({ preventScroll: true })
  return true
}
