/**
 * Round 14 B7: a question shown next to its label ("Q1") whose text repeats the same number ("Q1: In your Python
 * file…") is shown without the repeat. Display only; stored text is unchanged. Only a prefix that names the SAME
 * number is dropped (Q1: / Q1. / Q1) / Question 1: / 1.), so "Q2: …" under Q1 stays as written. No imports.
 */
export function withoutOwnNumber(label: string, text: string): string {
  const n = label.match(/(\d+)\s*$/)?.[1]
  if (!n || !text) return text
  const re = new RegExp(`^\\s*(?:(?:Q|Question)\\s*0*${n}\\b\\s*[:.)\\-–—]?|0*${n}\\s*[:.)\\-–—])\\s*`, 'i')
  const out = text.replace(re, '')
  return out && out !== text ? out.charAt(0).toUpperCase() + out.slice(1) : text
}
