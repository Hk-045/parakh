import { hasSqlDraft } from './sqlDraft'
import { formatIst, relativeDeadline } from './deadline'
import { studentStatus } from './studentStatus'
import type { Tone } from '@/components/StatusBadge'
import type { SubmissionType } from './assignments'

export interface StudentListItem {
  id: string
  title: string
  domain: string
  submission_type: SubmissionType
  total_marks: number
  deadline: string
  late_policy: 'allow' | 'hard'
  late_penalty_pct_per_day: number
  published_at: string
  closed: boolean
  cohorts: { id: string; name: string }[]
  latest: null | {
    id: string
    status: string
    submitted_at: string
    is_late: boolean
    receipt_code: string
    late_penalty_pct: number
    /** Round 5 P1-3: the faculty scheduled the release for this time */
    release_at?: string | null
  }
  result: null | { total: number; released_at: string }
}

export interface StudentHomeData {
  server_time: string
  stats: { due_this_week: number; waiting_for_review: number; results_released: number; average_pct: number | null }
  assignments: StudentListItem[]
}

export interface QuickCheck {
  level: 'ok' | 'warning' | 'error' | 'hint'
  text: string
}

export interface HistoryItem {
  id: string
  receipt_code: string
  submitted_at: string
  is_late: boolean
  late_penalty_pct: number
  status: string
  is_latest: boolean
  /** Released results only: when the concern window closes */
  concerns_close_at?: string | null
  /** Round 12D #1: the faculty scheduled the release for this time (not out yet) */
  release_at?: string | null
}

export interface StudentAssignment {
  id: string
  title: string
  problem_statement: string
  type_notes: string
  domain: string
  submission_type: SubmissionType
  total_marks: number
  deadline: string
  late_policy: 'allow' | 'hard'
  late_penalty_pct_per_day: number
  published_at: string
  closed: boolean
  /** My faculty asked me to submit again (my window is open, even after the deadline, and it is not late) */
  resubmit_request: { reason: string; requested_at: string } | null
  server_time: string
  cohorts: { id: string; name: string }[]
  questions: { label: string; prompt: string }[]
  rubric: { id: string; name: string; description: string; max_marks: number }[]
  tables: { name: string; columns: { name: string; type: string }[] }[]
  question_file: { name: string; mime: string } | null
  /** max_bytes: the size limit per extension (checked as soon as a file is picked) */
  accepts: { exts: string[]; maxFiles: number; label: string; max_bytes?: Record<string, number> }
  /** File name of the dataset students download (template assignments), else null */
  dataset: string | null
  /** Round 5 P1-8: rows and the date span of the dataset file ("45 rows · Jan–Jun 2024") */
  dataset_info?: { rows: number; dates: string | null } | null
  submissions: HistoryItem[]
}

export interface Receipt {
  id: string
  receipt_code: string
  submitted_at: string
  is_late: boolean
  late_penalty_pct: number
  status: string
  is_latest: boolean
  type: SubmissionType
  github_url: string | null
  deployed_url: string | null
  commit_sha: string | null
  sql_answers: { label: string; query: string }[] | null
  insights_text: string | null
  text_answer: string | null
  checks: QuickCheck[]
  manual_review_reason: string | null
  sample_outputs: SamplePair[] | null
  cohort_name: string | null
  /** A faculty member of this cohort, to say who the work is with. */
  faculty_name?: string | null
  domain: string
  files: { index: number; name: string; size: number; mime: string }[]
  assignment_id: string
  title: string
  deadline: string
  late_policy: 'allow' | 'hard'
  late_penalty_pct_per_day: number
  total_marks: number
  can_resubmit: boolean
  resubmit_request?: { reason: string; requested_at: string } | null
  /** Round 12D #1: release scheduled by the faculty (not out yet) */
  release_at?: string | null
  /** Round 12D #2: the latest submission for this assignment (an earlier attempt links to it) */
  latest_id?: string | null
  latest_receipt?: string | null
  /** Only once the result is released; null before that (nothing of the AI draft or review leaks). */
  result: StudentResult | null
}

export interface ResultEvidence {
  file?: string
  line_start?: number
  line_end?: number
  question?: string
  sheet?: string
  cell?: string
  page?: number
  visual?: string
  sample?: number
  check?: string
  quote?: string
}
export interface ResultCheck {
  label: string
  status: 'pass' | 'warn' | 'fail' | string
  detail: string
  /** Round 14 A2: false = a pattern the code read (shown as "Found"), true = a value the code compared ("Passed") */
  verified?: boolean
}
export interface StudentSqlResult {
  label: string
  status: 'match' | 'mismatch' | 'error' | 'dialect_error' | 'empty'
  chip: string
  summary: string
  got_rows: number | null
  got_preview: { columns: string[]; rows: unknown[][] } | null
  error: string | null
  /** Expected output: null until the deadline has passed */
  expected_rows: number | null
  expected_preview: { columns: string[]; rows: unknown[][] } | null
}
export interface StudentResult {
  total: number
  max_total: number
  penalty_pct: number
  penalty_applied: number
  total_after_penalty: number
  badge: 'verified' | 'ai_read'
  badge_label: string
  released_at: string
  released_by_name: string | null
  /** Round 4: the faculty changed the result after release (released_at stays the original time) */
  rereleased_at?: string | null
  /** A faculty member saved a review (otherwise the AI draft was released as it was) */
  reviewed: boolean
  concerns_close_at: string | null
  criteria: {
    criterion_id: string
    name: string
    marks: number
    max_marks: number
    reason: string
    /** Below full marks: what cost the marks (the headline); null on older results */
    lost_because?: string | null
    evidence: ResultEvidence[]
    adjusted: boolean
    faculty_note: string | null
    /** Round 12D #15: the rubric's own levels for this skill (empty on older results) */
    levels?: { label: string; marks: number; description: string }[]
    /** Round 12D #15: what the code counted for the skill that marks outputs ("3 of 5 answers matched") */
    basis?: { matched: number; total: number; noun: string } | null
  }[]
  strengths: string[]
  improvements: string[]
  note_to_student: string | null
  /** Only when at least 5 results in the cohort are released */
  cohort_average: number | null
  sql: { total: number; matched: number; expected_visible: boolean; results: StudentSqlResult[]; typed_in?: string[] } | null
  checks: ResultCheck[] | null
  checks_title: string | null
  /** Round 13 #9b: what the engine did ("We inspected your code and saved outputs. Parakh did not rerun the notebook.") */
  checks_note?: string | null
  off_topic?: boolean
  off_topic_note?: string | null
  answers_hidden_until?: string | null
  security: { label: string; at: string; masked: string; advice: string }[]
  /** Inside the concern window (release + 7 days by default) */
  concerns_open: boolean
  concern_min_chars: number
  concern_reply_hint: string | null
  /** criterion_id null = an overall concern */
  concerns: StudentConcern[]
}

export interface StudentConcern {
  id: string
  criterion_id: string | null
  status: 'open' | 'in_review' | 'resolved'
  created_at: string
  resolved_at: string | null
  faculty_reply: string | null
  marks_changed: boolean
  marks_before: number | null
  marks_after: number | null
}

export interface ResultListItem {
  submission_id: string
  assignment_id: string
  title: string
  submission_type: SubmissionType
  cohort_name: string | null
  total: number
  max_total: number
  penalty_applied: number
  released_at: string
}

export interface SamplePair {
  input: string
  output?: string
  image_index?: number
}

export interface PipelineEvent {
  id: number
  stage: string
  message: string
  level: 'info' | 'success' | 'warning' | 'error'
  created_at: string
}

/** Statuses where the submission is still moving through the pipeline (shown as "live"). */
export const LIVE = ['submitted', 'processing', 'ready_for_evaluation', 'evaluating']

export const MANUAL_REVIEW_TEXT = "We couldn't finish checking your work. Your faculty will review it."

export interface SubmitResult {
  id: string
  receipt_code: string
  submitted_at: string
  is_late: boolean
  late_penalty_pct: number
  days_late: number
}

const DAY = 86_400_000

/** "Due today, 23:59 IST" / "Due tomorrow, 23:59 IST" / "Due in 4 days" / "Due on 24 Dec" / "Deadline passed". Same rule as faculty (lib/deadline). */
export function dueLabel(deadline: string, now: number): { text: string; tone: Tone } {
  const r = relativeDeadline(deadline, now)
  if (r.passed) return { text: 'Deadline passed', tone: 'warning' }
  const soon = Date.parse(deadline) - now < 2 * DAY
  return { text: `Due ${r.text}`, tone: r.days <= 1 || soon ? 'warning' : 'neutral' }
}

/** "22 Dec, 23:59 IST" */
export function formatWhen(iso: string) {
  return formatIst(iso)
}

/** Round 11 #5: the next action on a home row. Start/Continue open the assignment; the others the submission. */
export type RowAction = 'Start assignment' | 'Continue' | 'View submission' | 'View result' | 'View assignment'

/**
 * Status + next action for one row of the student home. `draft`: answers saved on this device, not submitted yet.
 * Round 12D #1: a submitted row reads its words from the shared resolver (lib/studentStatus), like every other page.
 */
export function rowState(a: StudentListItem, now: number, draft = false): {
  label: string
  tone: Tone
  action: RowAction
} {
  if (a.result) return { label: 'Released', tone: 'success', action: 'View result' }
  if (a.latest) {
    const st = studentStatus({ status: a.latest.status, is_latest: true, release_at: a.latest.release_at, is_late: a.latest.is_late })
    return { label: st.label, tone: st.tone, action: st.key === 'released' ? 'View result' : 'View submission' }
  }
  if (a.closed) return { label: 'Closed', tone: 'neutral', action: 'View assignment' }
  const action = draft ? 'Continue' : 'Start assignment'
  if (new Date(a.deadline).getTime() < now) return { label: 'Late', tone: 'warning', action }
  return { label: draft ? 'Draft saved' : 'Not started', tone: 'neutral', action }
}

/**
 * SQL answers typed but not submitted live on this device (StudentAssignmentPage autosave). Round 13 #1: only the
 * signed-in student's own draft counts; old unscoped drafts are never shown as anyone's.
 */
export function hasLocalDraft(studentId: string | undefined, assignmentId: string): boolean {
  return hasSqlDraft(studentId, assignmentId)
}

/** Penalty if submitted now (same rule as the server: X% per started day). */
export function penaltyNow(a: Pick<StudentAssignment, 'deadline' | 'late_policy' | 'late_penalty_pct_per_day'>, now: number) {
  const ms = now - new Date(a.deadline).getTime()
  if (ms <= 0 || a.late_policy !== 'allow') return { days: 0, pct: 0 }
  const days = Math.ceil(ms / DAY)
  return { days, pct: Math.min(100, days * a.late_penalty_pct_per_day) }
}

/** Browsers often leave .ipynb/.py MIME types empty; give the server the standard one. */
const MIME_BY_EXT: Record<string, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ipynb: 'application/x-ipynb+json',
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  py: 'text/x-python',
  js: 'text/javascript',
  zip: 'application/zip',
}
export function withMime(f: File): File {
  const ext = f.name.toLowerCase().split('.').pop() ?? ''
  const want = MIME_BY_EXT[ext]
  if (!want || (f.type && f.type !== 'application/octet-stream')) return f
  return new File([f], f.name, { type: want })
}
