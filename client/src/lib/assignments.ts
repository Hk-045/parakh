import type { Domain } from './types'
import type { Tone } from '@/components/StatusBadge'

export type SubmissionType = 'sql' | 'excel' | 'notebook' | 'github' | 'dashboard' | 'code'

export const SUBMISSION_TYPES: { value: SubmissionType; label: string }[] = [
  { value: 'sql', label: 'SQL' },
  { value: 'excel', label: 'Excel' },
  { value: 'notebook', label: 'Notebook' },
  { value: 'github', label: 'GitHub repo' },
  { value: 'dashboard', label: 'Dashboard (Power BI / Tableau)' },
  { value: 'code', label: 'Code files' },
]
export const TYPE_LABEL: Record<SubmissionType, string> = {
  sql: 'SQL',
  excel: 'Excel',
  notebook: 'Notebook',
  github: 'GitHub repo',
  dashboard: 'Dashboard',
  code: 'Code',
}

export interface Level {
  label: string
  description: string
  marks: number
}
export interface Criterion {
  name: string
  description: string
  max_marks: number
  levels: Level[]
}
export interface Question {
  prompt: string
  reference_query: string
  order_matters: boolean
}
export interface DraftDoc {
  title: string
  problem_statement: string
  type_notes: string
  domain: Domain
  submission_type: SubmissionType
  total_marks: number
  questions: Question[]
  rubric: Criterion[]
  sql_schema: string
  sql_seed: string
  origin?: { source: 'prompt' | 'template'; prompt?: string; template_id?: string }
}

export interface AiMeta {
  model: string
  attempts: number
  ms: number
  usd: number
  fallback_used: boolean
  mock?: boolean
}

export interface AssignmentDetail {
  id: string
  status: 'draft' | 'published'
  draft: DraftDoc
  updated_at: string
  published_at: string | null
  deadline: string | null
  late_policy: 'allow' | 'hard'
  late_penalty_pct_per_day: number
  cohort_ids: string[]
  mine: boolean
  ai: AiMeta | null
  problems: string[]
}

export interface AssignmentListItem {
  id: string
  title: string
  domain: Domain
  submission_type: SubmissionType
  status: 'draft' | 'published'
  deadline: string | null
  published_at: string | null
  updated_at: string
  total_marks: number | null
  mine: boolean
  cohorts: { id: string; name: string }[]
  students: number
  submitted: number
}

export interface TemplateSummary {
  id: string
  name: string
  summary: string
  domain: Domain
  submission_type: SubmissionType
  total_marks: number
}

export interface FacultyCohort {
  id: string
  name: string
  domain: Domain
  student_ids: string[]
}

export type LatePolicy = 'none' | 'penalty' | 'hard'
export const LATE_POLICIES: { value: LatePolicy; label: string }[] = [
  { value: 'penalty', label: 'Allow late, −10% per day' },
  { value: 'none', label: 'Allow late, no penalty' },
  { value: 'hard', label: 'Not accepted after deadline' },
]

export const rubricTotal = (d: Pick<DraftDoc, 'rubric'>) =>
  Math.round(d.rubric.reduce((s, c) => s + (Number(c.max_marks) || 0), 0) * 100) / 100

/** Draft / Open / Closed, with the status tone. */
export function assignmentStatus(a: { status: string; deadline: string | null }): { label: string; tone: Tone } {
  if (a.status === 'draft') return { label: 'Draft', tone: 'neutral' }
  if (a.deadline && new Date(a.deadline).getTime() < Date.now()) return { label: 'Closed', tone: 'neutral' }
  return { label: 'Open', tone: 'success' }
}

/** "Tomorrow, 23:59" / "In 4 days" / "22 Dec, 23:59" / "Closed 3 Dec" */
export function formatDeadline(iso: string | null): string {
  if (!iso) return '–'
  const d = new Date(iso)
  const now = new Date()
  const time = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false })
  const day = d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
  if (d < now) return `Closed ${day}`
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const days = Math.round((startOf(d) - startOf(now)) / 86400000)
  if (days === 0) return `Today, ${time}`
  if (days === 1) return `Tomorrow, ${time}`
  if (days < 7) return `In ${days} days`
  return `${day}, ${time}`
}
