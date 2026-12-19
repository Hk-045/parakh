/**
 * Plain-language summary for the head command center, built from the overview data with simple
 * rules (no AI call). Each line points at the section that shows the numbers behind it.
 * Type-only imports: tested on its own (headSummary.test.ts).
 */
import type { Overview } from './head'

export type SummaryTarget = 'cohorts' | 'weak-areas' | 'at-risk' | 'pending'
export interface SummaryLine {
  text: string
  tone: 'warning' | 'neutral'
  target: SummaryTarget
}

/** Submission rate below this reads as "low". */
export const LOW_SUBMISSION_PCT = 80
/** A rubric area below this reads as weak; above it the weakest area is still named, without alarm. */
export const WEAK_AREA_PCT = 60

const pct = (n: number) => `${Math.round(n)}%`
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length

export function summaryLines(d: Overview): SummaryLine[] {
  const lines: SummaryLine[] = []

  // 1. Submissions: the weakest domain (several domains in scope) or cohort (one domain).
  const rated = d.cohorts.filter((c) => c.submission_rate !== null)
  if (rated.length) {
    const domains = [...new Set(rated.map((c) => c.domain))]
    const groups =
      domains.length > 1
        ? domains.map((dom) => ({ label: dom, rate: mean(rated.filter((c) => c.domain === dom).map((c) => c.submission_rate!)) }))
        : rated.map((c) => ({ label: c.name, rate: c.submission_rate! }))
    const low = groups.sort((a, b) => a.rate - b.rate || a.label.localeCompare(b.label))[0]
    if (low.rate < LOW_SUBMISSION_PCT) lines.push({ text: `${low.label} submissions are low (${pct(low.rate)}).`, tone: 'warning', target: 'cohorts' })
    else if (d.kpis.submission_rate !== null) lines.push({ text: `Submissions are on track (${pct(d.kpis.submission_rate)} of expected).`, tone: 'neutral', target: 'cohorts' })
  }

  // 2. Weakest rubric area across the scope, weighted by how many criteria were marked.
  const byCat = new Map<string, { sum: number; n: number }>()
  for (const c of d.heatmap.cells) {
    const a = byCat.get(c.category) ?? { sum: 0, n: 0 }
    a.sum += c.pct * c.criteria
    a.n += c.criteria
    byCat.set(c.category, a)
  }
  const areas = [...byCat.entries()]
    .filter(([, a]) => a.n > 0)
    .map(([key, a]) => ({ label: d.heatmap.categories.find((c) => c.key === key)?.label ?? key, pct: a.sum / a.n }))
    .sort((a, b) => a.pct - b.pct || a.label.localeCompare(b.label))
  if (areas.length > 1) {
    const w = areas[0]
    lines.push({ text: `${w.label} is the weakest area (${pct(w.pct)}).`, tone: w.pct < WEAK_AREA_PCT ? 'warning' : 'neutral', target: 'weak-areas' })
  }

  // 3. Students who need attention (the at-risk rule lives on the server).
  const n = d.at_risk.total
  lines.push(
    n
      ? { text: `${n} ${n === 1 ? 'student needs' : 'students need'} attention.`, tone: 'warning', target: 'at-risk' }
      : { text: 'No student is at risk right now.', tone: 'neutral', target: 'at-risk' },
  )

  // 4. Work waiting for faculty.
  const p = d.kpis.pending_review
  if (p) lines.push({ text: `${p} ${p === 1 ? 'submission waits' : 'submissions wait'} for faculty review.`, tone: 'neutral', target: 'pending' })

  return lines
}
