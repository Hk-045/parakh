import { ApiError } from './api'
import type { Domain } from './types'

/** Round 10 phase 2: People (students, faculty, batches), CSV import and the student profile. */

export interface BatchRef {
  id: string
  name: string
  domain: Domain
}

export interface StudentRow {
  id: string
  name: string
  email: string
  inactive: boolean
  batches: BatchRef[]
}

export interface FacultyPerson {
  id: string
  name: string
  email: string
  inactive: boolean
  domains: Domain[]
  batches: BatchRef[]
}

export interface PeopleBatch {
  id: string
  name: string
  domain: Domain
  program: 'skills' | 'ioi'
  start_date: string | null
  archived: boolean
  students: number
  faculty: { id: string; name: string }[]
}

export type ImportStatus = 'new' | 'add_to_batch' | 'already_enrolled' | 'error'

export interface ImportRow {
  line: number
  name: string
  email: string
  batch: string
  domain: string
  status: ImportStatus
  label: string
}

export interface ImportPreview {
  rows: ImportRow[]
  counts: Record<ImportStatus, number>
}

export interface ImportResult {
  added: number
  unchanged: number
  skipped: number
  skipped_rows: (ImportRow & { reason: string })[]
  skipped_csv: string | null
}

export interface StudentProfile {
  student: { id: string; name: string; email: string; active: boolean }
  batches: (BatchRef & { enrolled_at: string; removed_at: string | null; archived: boolean })[]
  needs_help: boolean
  reasons: string[]
  counts: { eligible: number; submitted: number; missed: number; released: number }
  average: number | null
  history: {
    assignment_id: string
    title: string
    batch: string
    state: 'processing' | 'waiting' | 'reviewed' | 'scheduled' | 'released' | 'none' | 'missed' | 'not_submitted'
    failed: boolean
    failed_reason: string | null
    late: boolean
    marks: { total: number; max: number; pct: number } | null
    date: string | null
    deadline: string | null
  }[]
  strongest: { label: string; average: number } | null
  weakest: { label: string; average: number } | null
  concerns: { id: string; status: 'open' | 'in_review' | 'resolved'; created_at: string; marks_changed: boolean | null; assignment: string; skill: string | null }[]
}

/** The server's message for one form field (HttpError details.field), for an inline error under that input. */
export function fieldError(err: unknown, field: string): string | null {
  if (!(err instanceof ApiError)) return null
  const f = (err.body.details as { field?: unknown } | undefined)?.field
  return typeof f === 'string' && (f === field || f.startsWith(`${field}.`)) ? err.message : null
}

export const CSV_TEMPLATE = 'name,email,batch,domain\nAisha Khan,aisha.khan@example.com,IOI Data Analytics – Batch Jul 2026,DA\n'

export { previewSummary } from './importSummary'
