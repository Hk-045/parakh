/**
 * Round 13.3: "N items to fix" (or a click on the submit button while a check blocks it) brings the first problem
 * into view and puts the cursor in the field it is about. One behaviour for every submission type.
 *
 * The quick checks carry only their text, so the field is found from it: "Sample 2: …" → that sample's boxes,
 * "Q3 …" → the Q3 query box, a repository link → the link input, a file problem → the file picker, missing code →
 * the code box. When no field matches, the error row itself is focused (it is announced by screen readers).
 */
export function problemSelector(text: string): string | null {
  const sample = text.match(/^Sample (\d+):/i)
  if (sample) return /\binput\b/i.test(text) ? `#pair-in-${Number(sample[1]) - 1}` : `#pair-out-${Number(sample[1]) - 1}`
  const q = text.match(/^(Q\d+)\b/)
  if (q) return `[aria-label="Your query for ${q[1]}"]`
  if (/deployed|app link|live link/i.test(text)) return '#gh-deployed'
  if (/github|repositor|\brepo\b/i.test(text)) return '#gh-url'
  if (/paste your code|code files/i.test(text)) return '#pasted'
  if (/insight/i.test(text)) return '#insights'
  if (/\.\w{2,5}\b|file|upload|pdf|workbook|notebook|screenshot|image/i.test(text)) return '[data-field="files"]'
  return null
}

const FOCUSABLE = 'input:not([type="hidden"]):not(.sr-only), textarea, select, button, [tabindex]'

/** Scrolls to the first blocking problem and focuses its field (or the error row). Returns true when it moved. */
export function goToFirstProblem(root: ParentNode, errors: { text: string }[]): boolean {
  for (const e of errors) {
    const sel = problemSelector(e.text)
    const el = sel ? root.querySelector<HTMLElement>(sel) : null
    if (!el) continue
    const target = el.matches(FOCUSABLE) ? el : el.querySelector<HTMLElement>(FOCUSABLE) ?? el
    return show(target)
  }
  const row = root.querySelector<HTMLElement>('[data-problem]')
  return row ? show(row) : false
}

function show(el: HTMLElement): boolean {
  const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' })
  el.focus({ preventScroll: true })
  return true
}
