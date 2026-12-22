// Round 10: admin reports (server: lib/reports.ts, definitions in lib/metrics.ts).
import { formatIstDate } from './deadline'
import type { DomainRowData } from './overviewText'

export type Health = 'needs_attention' | 'on_track' | 'no_data'
export interface Line {
  tone: 'warning' | 'neutral'
  text: string
}
export interface Person {
  id: string
  name: string
}

export interface AdminOverview {
  /** waiting_over: waiting reviews older than 5 days (Round 12C) */
  tiles: { batches: number; students: number; assignments: number; open_assignments: number; waiting: number; waiting_over: number }
  /** Round 12C: one item per batch, and per faculty member one per problem (reviews waiting, results overdue, review requests) */
  attention: { kind: AttentionKind; /** Round 13 #19: every kind of alert in this row (one row per faculty member) */ kinds?: AttentionKind[]; id: string; title: string; reason: string; to: string }[]
  attention_more: number
  students_needing_help: { count: number; rule: string; items: { id: string; name: string; batch_id: string; batch: string; reasons: string[] }[] }
  /** Round 14.3: one row per domain (DA, DS, FSD, GenAI); an assignment shared by two domains counts in each */
  domains?: DomainRowData[]
  /** Round 14.3: released results in five bands (<40, 40–<60, 60–<75, 75–<90, 90–100); "all" counts each result once */
  score_bands?: Record<'all' | 'DA' | 'DS' | 'FSD' | 'GenAI', number[]>
}

export type AttentionKind = 'batch' | 'faculty' | 'results_overdue' | 'review_requests'

export interface FailedItem {
  submission_id: string
  student: string
  student_id: string
  assignment: string
  assignment_id: string
  batch: string
  batch_id: string
  faculty: Person | null
  submitted_at: string | null
  /** Why it failed, as stored when the pipeline gave up */
  reason: string | null
}

export interface BatchRow {
  id: string
  name: string
  domain: string
  students: number
  faculty: Person[]
  closed_assignments: number
  open_assignments: number
  expected: number
  submitted: number
  submission_rate: number | null
  average: number | null
  released: number
  status: Health
  reasons: string[]
}

export type StudentState = 'processing' | 'waiting' | 'reviewed' | 'scheduled' | 'released' | 'none' | 'missed' | 'not_submitted'

export interface BatchReport {
  batch: { id: string; name: string; domain: string; program: string; start_date: string | null; archived: boolean; faculty: Person[] }
  line: Line
  status: Health
  rule: string
  student_rule: string
  tiles: { students: number; submission_rate: number | null; on_time_rate: number | null; average: number | null; expected: number; submitted: number; on_time: number; released: number }
  assignments: {
    assignment_id: string
    title: string
    type: string | null
    deadline: string | null
    closed: boolean
    eligible: number
    submitted: number
    average: number | null
    waiting: number
    /** Round 12C: days past the deadline when results are overdue, else null */
    overdue_days: number | null
    students: { id: string; name: string; state: StudentState; failed: boolean; failed_reason: string | null; late: boolean; submitted_at: string | null; score: number | null }[]
  }[]
  weak_skills: { category: string; label: string; average: number; students_low: number; criteria: number }[]
  students: { id: string; name: string; active: boolean; needs_help: boolean; reasons: string[]; eligible: number; submitted: number; average: number | null; last_submitted_at: string | null }[]
}

export interface FacultyRow {
  id: string
  name: string
  domains: string[]
  batches: { id: string; name: string; domain: string }[]
  assignments: number
  open_assignments: number
  expected: number
  submitted: number
  submission_rate: number | null
  waiting: number
  oldest_waiting_days: number | null
  status: Health
  reasons: string[]
}

export interface FacultyReport {
  faculty: { id: string; name: string; email: string; domains: string[] }
  line: Line
  status: Health
  rule: string
  tiles: { assignments: number; open_assignments: number; submission_rate: number | null; expected: number; submitted: number; result_days: number | null; released: number; waiting: number; oldest_waiting_days: number | null }
  batches: { id: string; name: string; domain: string; students: number; assignments: number; submission_rate: number | null; average: number | null }[]
  assignments: { id: string; title: string; deadline: string | null; closed: boolean; batches: string[]; batch_ids: string[]; eligible: number; submitted: number; reviewed: number; released: number; waiting: number; overdue_days: number | null }[]
  habits: {
    changed_ai_pct: number | null
    changed_ai: number
    changed_ai_base: number
    concerns: { raised: number; resolved: number; open: number }
    oldest_waiting: { assignment_id: string; batch_id: string; title: string; student: string; student_id: string; days: number } | null
  }
}

export const DOMAIN_FILTERS = ['All', 'DA', 'DS', 'FSD', 'GenAI'] as const

/** "Not enough data yet" instead of a number we do not have (never 0%). */
export const NO_DATA = 'Not enough data yet'
/** An unrounded server percentage, rounded once for display (lib/rate.ts). */
export const pct = (n: number | null) => (n === null ? null : `${Math.round(n)}%`)

/**
 * Round 12 #6/#16: where a read-only summary or profile was opened from, so its Back link returns there.
 * Passed as router state (kept on refresh by the browser history entry).
 */
export interface FromState {
  from?: { to: string; label: string }
}

/** Read-only assignment summary inside a batch report, with one student highlighted. */
export const assignmentSummaryUrl = (batchId: string, assignmentId: string, studentId?: string) =>
  `/admin/batches/${batchId}?assignment=${assignmentId}${studentId ? `&student=${studentId}` : ''}`

export function daysText(d: number | null): string | null {
  if (d === null) return null
  if (d < 1) return 'Under a day'
  const r = Math.round(d)
  return `${r} ${r === 1 ? 'day' : 'days'}`
}

// Round 11 #2: one IST date format everywhere (lib/deadline.ts).
export const dateText = (iso: string | null) => (iso ? formatIstDate(iso, true) : '–')
