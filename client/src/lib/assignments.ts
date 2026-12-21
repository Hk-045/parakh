import { formatIst, relativeDeadline } from './deadline'
import type { Category } from './analytics'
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
  /** Groups criteria across assignments for the weak-areas heatmap; empty = decided from the name */
  category?: Category
}
export interface Question {
  prompt: string
  reference_query: string
  order_matters: boolean
}
export interface ValueCheck {
  label: string
  expected: string
  tolerance: number
  /** The question that asks for this value ("Q2") */
  question?: string
  /** Expected is a fraction shown as a percentage (0.6 = 60%) */
  percent?: boolean
}
/** The draft's dataset (set by the server): Excel, dashboard and notebook assignments */
export interface DatasetMeta {
  name: string
  rows: number
  columns: string[]
  preview: (string | number | null)[][]
  source: 'ai' | 'faculty' | 'template'
}
export interface DraftDoc {
  title: string
  problem_statement: string
  type_notes: string
  /** Faculty and the evaluator only: expected approach and edge cases. Students never see it. */
  grader_notes?: string
  domain: Domain
  submission_type: SubmissionType
  total_marks: number
  questions: Question[]
  rubric: Criterion[]
  sql_schema: string
  sql_seed: string
  /** Excel: answers the code looks for in the workbook */
  value_checks?: ValueCheck[]
  dataset?: DatasetMeta
  origin?: {
    source: 'prompt' | 'template' | 'upload'
    prompt?: string
    template_id?: string
    /** Upload only */
    file_name?: string
    rubric_ai_suggested?: boolean
    sample_data_ai_generated?: boolean
    /** Round 3 P0: the document's own total; and a disagreement with the total the faculty typed */
    document_total_marks?: number
    marks_conflict?: { document: number; form: number }
  }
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
  sql_check: SqlCheck | null
  problems: string[]
  /** The uploaded original (PDF/DOCX), if the draft was made from one. Open it via /source-url. */
  source_file: { name: string; mime: string; size: number; pages: number | null } | null
}

/** Upload limits, same as the server. */
export const MAX_UPLOAD_MB = 10
export const UPLOAD_MIME: Record<'pdf' | 'docx', string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
}

export function formatBytes(n: number) {
  if (n < 1024) return n === 1 ? '1 byte' : `${n} bytes`
  return n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`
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
  /** In my cohorts: waiting for a person (AI drafts + manual review) */
  to_review?: number
  /** Among to_review: no AI draft, faculty mark by hand */
  manual_review?: number
  drafts_ready?: number
  /** Flagged, low confidence or manual review, among to_review */
  needs_attention?: number
  /** Round 7: reviewed and scheduled to release (not in to_review), and the earliest release time */
  scheduled?: number
  scheduled_at?: string | null
  /** Round 12B: the review queue's buckets in my batches (same rule as bulk release); waiting = ready + closer_look */
  ready?: number
  closer_look?: number
  waiting?: number
  /** Round 13.3: of `waiting` (not released yet): waiting for review (the admin's meaning) and reviewed, not released */
  waiting_review?: number
  reviewed_unreleased?: number
  /** Round 13 #16a: closed this many days ago with results not released or scheduled (the admin reports' rule), else null */
  overdue_days?: number | null
  reviewed?: number
  released?: number
  concern_window_days?: number | null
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

/** "In 4 days · 25 Dec, 23:59 IST" / "Closed · 3 Dec, 23:59 IST": the relative part uses the same rule as students, the date the same format everywhere (lib/deadline). */
export function formatDeadline(iso: string | null): string {
  if (!iso) return '–'
  const r = relativeDeadline(iso, Date.now())
  if (r.passed) return `Closed · ${formatIst(iso)}`
  const rel = r.text.charAt(0).toUpperCase() + r.text.slice(1)
  return /IST/.test(rel) ? rel : `${rel} · ${formatIst(iso)}`
}

// ---------------------------------------------------------------------------
// SQL self-check (server: assignments/sqlcheck.ts)
// ---------------------------------------------------------------------------
export interface QueryCheck {
  query: string
  db_hash: string
  status: 'verified' | 'warning' | 'error'
  row_count?: number
  columns?: string[]
  sample_rows?: unknown[][]
  message?: string
  line?: number
  ms?: number
}
export interface SqlCheck {
  checked_at: string
  results: QueryCheck[]
}

/** Same FNV-1a as the server, so a result can be matched to the current schema + sample data. */
export function dbHash(schema: string, seed: string): string {
  const s = `${schema}\u0000${seed}`
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

export type QuestionCheckState = { status: 'unchecked' } | (QueryCheck & { status: QueryCheck['status'] })

/** Check state per question: a result counts only if its query and the database are unchanged. */
export function questionChecks(doc: DraftDoc, check: SqlCheck | null): QuestionCheckState[] {
  if (doc.submission_type !== 'sql') return []
  const hash = dbHash(doc.sql_schema, doc.sql_seed)
  return doc.questions.map((q) => {
    const r = check?.results.find((x) => x.query === q.reference_query && x.db_hash === hash)
    return r ?? { status: 'unchecked' as const }
  })
}

export const rowsLabel = (n: number) => `${n} ${n === 1 ? 'row' : 'rows'}`

/**
 * true when a query ends with ORDER BY at the outermost level (not inside a subquery or CTE).
 * The default for "Row order matters" (same rule as the server).
 */
export function hasOuterOrderBy(sql: string): boolean {
  const masked = sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, "''")
  let depth = 0
  let found = false
  for (const m of masked.matchAll(/[()]|\border\s+by\b/gi)) {
    if (m[0] === '(') depth++
    else if (m[0] === ')') depth = Math.max(0, depth - 1)
    else if (depth === 0) found = true
  }
  return found
}

/** Must match the server's marker (server/src/assignments/hints.ts HINT_PREFIX). Format: "<prefix> [path] sentence". */
export const HINT_PREFIX = 'Hint shown to students:'

export function parseHint(problem: string): { path: string; sentence: string } | null {
  const m = problem.slice(HINT_PREFIX.length).trim().match(/^\[([^\]]+)\]\s+([\s\S]+)$/)
  return m ? { path: m[1], sentence: m[2] } : null
}

const hintLabel = (path: string) => {
  const q = path.match(/^questions\.(\d+)/)
  if (q) return `Q${Number(q[1]) + 1}`
  const r = path.match(/^rubric\.(\d+)/)
  if (r) return `Rubric ${Number(r[1]) + 1}`
  return path === 'problem_statement' ? 'Task' : 'Tables and details'
}
export const hintPlace = (path: string) =>
  path === 'problem_statement' ? 'the task description' : path === 'type_notes' ? 'the details students read' : /^questions/.test(path) ? hintLabel(path) : `rubric skill ${hintLabel(path).replace('Rubric ', '')}`

/** "Move to grader notes": takes the sentence out of the student-facing field and adds it to grader_notes (a copy). */
export function moveHint(doc: DraftDoc, problem: string): DraftDoc {
  const h = parseHint(problem)
  if (!h) return doc
  const d = structuredClone(doc) as DraftDoc
  const keys = h.path.split('.')
  const last = keys.pop()!
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const parent: any = keys.reduce((o: any, k) => o?.[k], d)
  const before: string = parent?.[last] ?? ''
  if (!before.includes(h.sentence)) return doc
  parent[last] = before.replace(h.sentence, '').replace(/[ \t]{2,}/g, ' ').replace(/\s+([.,;])/g, '$1').trim()
  d.grader_notes = [d.grader_notes?.trim(), `${hintLabel(h.path)}: ${h.sentence}`].filter(Boolean).join('\n')
  return d
}

/** Must match the server's marker (server/src/assignments/draft.ts LEAK_PREFIX). */
export const LEAK_PREFIX = 'Answer shown to students:'

/** Takes one number out of a sentence: a bracket around it goes whole ("(40 rows)"), else just the number. */
export function withoutNumber(text: string, num: string): string {
  const n = num.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const bracket = new RegExp(`\\s*\\([^()]*(?<![\\w.])${n}(?![\\w])[^()]*\\)`)
  const out = bracket.test(text)
    ? text.replace(bracket, '')
    : text.replace(new RegExp(`(?:\\b(?:a total of|exactly|about|around|all)\\s+)?(?<![\\w.])${n}(?![\\w])\\s*`), '')
  return out.replace(/[ \t]{2,}/g, ' ').replace(/\s+([.,;:])/g, '$1').replace(/^\s+|\s+$/g, '')
}

/**
 * Round 3 P1-9: "Fix it for me" on an "Answer shown to students" problem: the number comes out of the place the
 * message names (title, task, a question, a rubric criterion or one of its levels). Unchanged if it can't be found.
 */
export function removeLeak(doc: DraftDoc, problem: string): DraftDoc {
  const m = problem.slice(LEAK_PREFIX.length).trim().match(/^(.*?) contains (\S+), /)
  if (!m) return doc
  const [, where, num] = m
  const d = structuredClone(doc) as DraftDoc
  const fix = (t: string) => withoutNumber(t, num)
  const q = where.match(/^Q(\d+)'s text$/)
  const r = where.match(/^the rubric "(.+?)"(?: \((.+)\))?$/)
  if (where === 'the title') d.title = fix(d.title)
  else if (where === 'the task description') d.problem_statement = fix(d.problem_statement)
  else if (q && d.questions[Number(q[1]) - 1]) d.questions[Number(q[1]) - 1].prompt = fix(d.questions[Number(q[1]) - 1].prompt)
  else if (r) {
    const c = d.rubric.find((x) => x.name.trim() === r[1])
    if (!c) return doc
    if (r[2]) {
      const l = c.levels.find((x) => x.label === r[2])
      if (l) l.description = fix(l.description)
    } else {
      c.name = fix(c.name)
      c.description = fix(c.description)
    }
  } else return doc
  return d
}

/**
 * Round 3 P0: settle a marks conflict. Keeping the document's total keeps its rubric as written; the form's total
 * rescales every criterion and level proportionally (to half marks), and the largest criterion takes any rounding.
 */
export function settleMarks(doc: DraftDoc, pick: 'document' | 'form'): DraftDoc {
  const c = doc.origin?.marks_conflict
  if (!c) return doc
  const origin = { ...doc.origin!, marks_conflict: undefined }
  if (pick === 'document') return { ...doc, total_marks: c.document, origin }
  const f = c.form / c.document
  const half = (n: number) => Math.round(n * f * 2) / 2
  const rubric = doc.rubric.map((r) => ({ ...r, max_marks: half(r.max_marks), levels: r.levels.map((l) => ({ ...l, marks: half(l.marks) })) }))
  const diff = Math.round((c.form - rubric.reduce((s, r) => s + r.max_marks, 0)) * 2) / 2
  if (diff && rubric.length) {
    const i = rubric.reduce((b, r, j) => (r.max_marks > rubric[b].max_marks ? j : b), 0)
    rubric[i] = { ...rubric[i], max_marks: rubric[i].max_marks + diff, levels: rubric[i].levels.map((l) => (l.marks === rubric[i].max_marks ? { ...l, marks: l.marks + diff } : l)) }
  }
  return { ...doc, total_marks: c.form, rubric, origin }
}
