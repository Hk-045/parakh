/**
 * Round 14.3: words for the admin Overview's "How each domain is doing" and "How students are scoring".
 * Numbers come from the server (lib/metrics domainRows / scoreBands); nothing is computed here but the words.
 * No imports, so the unit test runs without the app.
 */
export const DOMAIN_NAME: Record<string, string> = { DA: 'Data Analytics', DS: 'Data Science', FSD: 'Full-stack', GenAI: 'Generative AI' }
export const BAND_LABELS = ['Below 40%', '40–59%', '60–74%', '75–89%', '90–100%']
export const DASH = '–'

export interface DomainRowData {
  domain: string
  assignments: number
  expected: number
  submitted: number
  submission_rate: number | null
  late: number
  waiting: number
  released: number
  average: number | null
  weakest: string | null
}

const pct = (n: number) => `${Math.round(n)}%`

/** Each cell as shown; "–" where there is no data (never "0%"). */
export function domainCells(r: DomainRowData) {
  const none = r.assignments === 0
  return {
    name: DOMAIN_NAME[r.domain] ?? r.domain,
    assignments: none ? DASH : String(r.assignments),
    submitted: r.expected > 0 && r.submission_rate !== null ? `${r.submitted} of ${r.expected} (${pct(r.submission_rate)})` : DASH,
    late: r.expected > 0 ? String(r.late) : DASH,
    waiting: none ? DASH : String(r.waiting),
    average: r.average === null ? DASH : pct(r.average),
    weakest: r.weakest ?? DASH,
  }
}

/** "67 of 103 results are 75% or above. 3 are below 40%." (null when there are no released results) */
export function scoreLine(bands: number[]): string | null {
  const total = bands.reduce((a, b) => a + b, 0)
  if (!total) return null
  const top = (bands[3] ?? 0) + (bands[4] ?? 0)
  const low = bands[0] ?? 0
  const first = `${top} of ${total} ${total === 1 ? 'result' : 'results'} ${top === 1 ? 'is' : 'are'} 75% or above.`
  const second = low === 0 ? (total === 1 ? 'It is not below 40%.' : 'None are below 40%.') : `${low} ${low === 1 ? 'is' : 'are'} below 40%.`
  return `${first} ${second}`
}

/** "41 results (40%)" */
export function bandText(n: number, total: number): string {
  return `${n} ${n === 1 ? 'result' : 'results'} (${total ? Math.round((n / total) * 100) : 0}%)`
}

export const NO_RESULTS = 'No released results yet. Marks appear here after faculty release them.'
