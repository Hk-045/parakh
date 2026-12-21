// Types and helpers for the faculty batch progress page and Today's batch glance (server: lib/analytics.ts).

export type Category = 'correctness' | 'code_quality' | 'documentation' | 'edge_cases' | 'visuals' | 'insights' | 'other'
export const CATEGORY_OPTIONS: { value: Category; label: string }[] = [
  { value: 'correctness', label: 'Correctness' },
  { value: 'code_quality', label: 'Code quality' },
  { value: 'documentation', label: 'Documentation' },
  { value: 'edge_cases', label: 'Edge cases' },
  { value: 'visuals', label: 'Visuals' },
  { value: 'insights', label: 'Insights' },
  { value: 'other', label: 'Other' },
]

export type CellState = 'released' | 'scheduled' | 'in_review' | 'submitted' | 'missing' | 'open'
export interface Progress {
  cohort: { id: string; name: string; domain: string; faculty: string | null }
  assignments: { id: string; title: string; deadline: string; total_marks: number }[]
  students: { id: string; name: string; average: number | null; missing: number; at_risk: string[]; cells: Record<string, { state: CellState; score: number | null; late: boolean }> }[]
  average: number | null
  released: number
  at_risk_count: number
  at_risk_rule: string
  weakest: { category: Category; label: string; pct: number; criteria?: number }[]
}
export interface Glance {
  id: string
  name: string
  domain: string
  students: number
  assignments: number
  released: number
  average: number | null
  at_risk_count: number
  weakest: { category: Category; label: string; pct: number; criteria?: number }[]
}

export const pctText = (n: number | null) => (n === null ? '–' : `${Math.round(n)}%`)

/** Score cell colours: amber below 60% (the batch "Needs attention" line), light green from 70%. */
export function scoreTone(pct: number): string {
  if (pct < 60) return 'bg-status-warning-bg text-status-warning-fg'
  if (pct < 70) return 'bg-status-neutral-bg text-status-neutral-fg'
  return 'bg-status-success-bg text-status-success-fg'
}

/** "Edge cases 0% (1 mark)": a weakest skill judged on fewer than 3 marked criteria says so. */
export function weakText(w: { label: string; pct: number; criteria?: number }) {
  const thin = w.criteria != null && w.criteria < 3 ? ` (${w.criteria} ${w.criteria === 1 ? 'mark' : 'marks'})` : ''
  return `${w.label} ${pctText(w.pct)}${thin}`
}
