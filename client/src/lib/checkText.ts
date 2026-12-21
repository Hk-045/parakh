/**
 * Round 13.2: a check row whose description already starts with its label ("Saved execution records" +
 * "Saved execution records found for all code cells.") shows the description alone, never the label twice.
 */
const norm = (t: string) => t.toLowerCase().replace(/\s+/g, ' ').trim()

export function detailRepeatsLabel(label: string, detail: string | null | undefined): boolean {
  const l = norm(label)
  return !!l && !!detail && norm(detail).startsWith(l)
}
