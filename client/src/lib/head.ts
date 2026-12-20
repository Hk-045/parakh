// Types for the head command center, the at-risk list and cohort progress (server: lib/analytics.ts).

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

export interface Kpis {
  assignments: number
  submissions: number
  submission_rate: number | null
  expected_due: number
  pending_review: number
  reviewed_not_released: number
  /** Released for after the deadline (not pending) */
  scheduled_release?: number
  late: number
  missing: number
  late_or_missing: number
  released: number
  average: number | null
  concerns_open: number
  concerns_total: number
  concerns_changed: number
}
export type CohortStatus = 'on_track' | 'watch' | 'at_risk' | 'no_data'
export interface CohortRow {
  id: string
  name: string
  domain: string
  faculty: string | null
  students: number
  assignments: number
  submission_rate: number | null
  pending: number
  late: number
  missing: number
  average: number | null
  concerns_total: number
  concerns_changed: number
  at_risk_students: number
  status: CohortStatus
  /** Why At risk / Watch: "72% submitted", "avg 64%" */
  status_reason?: string | null
}
export interface HeatCell {
  cohort_id: string
  category: Category
  pct: number
  criteria: number
  assignments: { id: string; title: string; criteria: number }[]
}
export interface AtRiskStudent {
  student_id: string
  name: string
  cohort_id: string
  cohort_name: string
  missing: number
  recent_avg: number | null
  reasons: string[]
}
export interface Accuracy {
  enough: boolean
  criteria: number
  min_criteria: number
  kept_pct: number | null
  avg_change: number | null
  within_1_pct: number | null
  within_1_count?: number
  most_changed: { category: Category; label: string; changed_pct: number } | null
}
export interface Overview {
  scope: { kind: 'org' | 'domain' | null; domain: string | null; domains: string[]; is_demo: boolean; data: 'demo' | 'real' | 'mixed' | 'none' }
  days: number
  from: string
  kpis: Kpis
  trends: Partial<Record<'assignments' | 'submission_rate' | 'late_or_missing' | 'average' | 'concerns_total', number>>
  cohorts: CohortRow[]
  status_rule: string
  heatmap: { categories: { key: Category; label: string }[]; cells: HeatCell[] }
  distribution: { total: number; buckets: { label: string; count: number }[] }
  at_risk: { total: number; rule: string; top: AtRiskStudent[] }
  accuracy: Accuracy
}

export type ListKind = 'assignments' | 'submissions' | 'pending' | 'late_missing' | 'released' | 'concerns'
export const LIST_TITLE: Record<ListKind, string> = {
  assignments: 'Assignments given',
  submissions: 'Submissions',
  pending: 'Pending review',
  late_missing: 'Late or missing',
  released: 'Released results',
  concerns: 'Concerns',
}
export interface ListRow {
  key: string
  student: string | null
  cohort: string
  assignment: string
  status: string
  detail: string
  when: string
  score: number | null
}

export type CellState = 'released' | 'in_review' | 'submitted' | 'missing' | 'open'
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

export const DAY_OPTIONS = [7, 30, 90] as const

/** Round 7 #11: the reporting period in words, IST dates: "Last 30 days · 20 Nov – 20 Dec". */
export function periodText(days: number, now = new Date()): string {
  const fmt = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
  return `Last ${days} days · ${fmt(new Date(now.getTime() - days * 86_400_000))} – ${fmt(now)}`
}
export const pctText = (n: number | null) => (n === null ? '–' : `${Math.round(n)}%`)

/**
 * Round 5 P1-4: a share that must not round up to 100%. Exactly 100% only when every one counts; above 99.5% one
 * decimal, cut down (304 of 305 → 99.6%, never 100%); otherwise like pctText.
 */
export function shareText(n: number, total: number): string {
  if (total <= 0) return '–'
  if (n === total) return '100%'
  const p = (n / total) * 100
  return p > 99.5 ? `${(Math.floor(p * 10) / 10).toFixed(1)}%` : `${Math.min(99, Math.round(p))}%`
}

/** Heatmap / score cell colours: the same 60% and 70% lines as the cohort status rule (amber low, light green good). */
export function scoreTone(pct: number): string {
  if (pct < 60) return 'bg-status-warning-bg text-status-warning-fg'
  if (pct < 70) return 'bg-status-neutral-bg text-status-neutral-fg'
  return 'bg-status-success-bg text-status-success-fg'
}

/** "Edge cases 0% (1 criterion)": a weakest area judged on fewer than 3 criteria says so. */
export function weakText(w: { label: string; pct: number; criteria?: number }) {
  const thin = w.criteria != null && w.criteria < 3 ? ` (${w.criteria} ${w.criteria === 1 ? 'criterion' : 'criteria'})` : ''
  return `${w.label} ${pctText(w.pct)}${thin}`
}
