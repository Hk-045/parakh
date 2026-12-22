import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { ExternalLink } from 'lucide-react'
import { api } from '@/lib/api'
import { TYPE_LABEL, formatBytes, type SubmissionType } from '@/lib/assignments'
import { formatWhen } from '@/lib/student'
import { formatIst } from '@/lib/deadline'
import { clock, useSubmissionEvents } from '@/lib/pipeline'
import StatusBadge from '@/components/StatusBadge'
import CheckBadge, { VerifyChip, type VerifyKind } from '@/components/CheckBadge'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { detailRepeatsLabel } from '@/lib/checkText'
import { cn } from '@/lib/utils'

export interface Detail {
  id: string
  receipt_code: string
  submitted_at: string
  is_late: boolean
  late_penalty_pct: number
  status: string
  manual_review_reason: string | null
  type: SubmissionType
  github_url: string | null
  deployed_url: string | null
  commit_sha: string | null
  student_name: string
  student_email: string
  cohort_name: string | null
  assignment_title: string
  job: { status: string; attempts: number; last_error: string | null } | null
  files: { index: number; name: string; size: number }[]
  evidence: { size_bytes: number; ms: number; summary: string; facts: { label: string; value: string; tone?: 'warning' }[] } | null
  evaluation: Evaluation | null
  sql_check: SqlCheck | null
  excel_check: ExcelCheckReport | null
  /** Repos, code, notebooks: static checks (code read the work, nothing was run) */
  static_check: StaticReport | null
  /** Safety stage: possible prompt injection and committed secrets (masked) */
  safety_check: SafetyReport | null
  notebook_cells: NotebookCell[] | null
  /** Dashboards: pictures of the pages the AI read (5-minute links) */
  pages: PagePicture[]
}
export interface PagePicture {
  page: number
  url: string | null
  width: number
  height: number
}

export type Confidence = 'high' | 'medium' | 'low'
export interface Evidence {
  file?: string
  line_start?: number
  line_end?: number
  question?: string
  sheet?: string
  cell?: string
  page?: number
  visual?: string
  sample?: number
  /** A code check cited by its label, e.g. {check: "Data leakage"} */
  check?: string
  quote?: string
}
export interface Visual {
  page: number
  type: string
  title: string
  shows: string
  labels_clear: boolean
  legend_clear: boolean
  filters: string[]
  kpis: { label: string; value: string }[]
  issues: string[]
}
export interface CrossCheck {
  total: number
  matched: number
  results: { label: string; expected: string; shown: string | null; page: number | null; status: 'match' | 'mismatch' | 'not_shown' | 'not_run'; line: string }[]
}
export interface Evaluation {
  ai_result: {
    relevant: boolean
    relevance?: 'relevant' | 'partial' | 'off_topic'
    relevance_note: string
    requirements?: { requirement: string; status: 'found' | 'missing'; evidence: Evidence[] }[]
    criteria: {
      criterion_id: string
      name: string
      marks: number
      max_marks: number
      reason: string
      evidence: Evidence[]
      confidence: Confidence
      notes: string[]
      /** Off-topic work: the AI's own marks before code set them to 0 */
      ai_marks?: number
      ai_reason?: string
    }[]
    total: number
    max_total: number
    penalty_pct: number
    penalty_applied: number
    total_after_penalty: number
    strengths: string[]
    improvements: string[]
    confidence: Confidence
    confidence_reasons: string[]
    flags: { type: string; detail: string; source: 'ai' | 'code' }[]
    badge: 'verified' | 'ai_read'
    visuals?: Visual[]
    cross_check?: CrossCheck | null
    vision?: { pages_total: number; pages_sent: number }
    static_checks?: { total: number; passed: number }
  } | null
  model: string | null
  cost_usd: number | null
  seconds: number | null
  ingestion_report: { cut_ratio?: number } | null
  /** Round 12B #5 (released only, else null) */
  total_final?: number | null
  released_at?: string | null
  rereleased_at?: string | null
  released_by_name?: string | null
  max_total?: number | null
  final_penalty?: number | null
}

export const FLAG_LABEL: Record<string, string> = {
  off_topic: 'Off-topic submission',
  partial_match: 'Partially matches the task',
  prompt_injection: 'Prompt injection',
  not_relevant: 'May not match the assignment',
  ai_code_disagree: 'AI and code disagree',
  ungrounded_claim: 'AI claim not in the submission',
  dialect: 'SQL dialect',
  external_links: 'Links to another workbook',
  hardcoded_output: 'Hardcoded output',
  different_dataset: 'Different dataset',
  check_failed: 'Code check failed',
  incomplete: 'Incomplete',
  unreadable: 'Unreadable',
  suspicious: 'Check originality',
  missing_criterion: 'Skill not marked',
  ai_fallback: 'Fallback model used',
  same_file: 'Same file as another student',
  other: 'Note',
}

/** The short reason on a "Flagged: …" badge: every flag says why (never a bare "Flagged"). */
export function flagReason(f: { type: string; detail: string }): string {
  switch (f.type) {
    case 'off_topic': return 'off-topic'
    case 'partial_match': return 'partial match'
    case 'prompt_injection': return 'hidden instruction'
    case 'ai_code_disagree': return 'AI and code disagree'
    case 'ungrounded_claim': return 'AI claim not in the work'
    case 'incomplete': return 'incomplete'
    case 'unreadable': return 'unreadable'
    case 'suspicious': return 'check originality'
    case 'missing_criterion': return 'skill not marked'
    case 'ai_fallback': return 'fallback model'
    case 'dialect': return 'SQL dialect'
    case 'external_links': return 'external workbook'
    case 'hardcoded_output': return 'hardcoded output'
    case 'different_dataset': return 'different dataset'
    case 'check_failed': return 'code check failed'
    case 'not_relevant': return 'may not match'
    case 'same_file': return 'same file as another student'
    default:
      if (/secret|api key|\.env|credential/i.test(f.detail)) return 'secret in code'
      if (/not run|no outputs|no cells run/i.test(f.detail)) return 'not run'
      if (/subfolder|only the server|only the client|wrong (link|repo)/i.test(f.detail)) return 'partial repo'
      // Otherwise the AI's own words, cut short: never a bare "see note".
      return f.detail.split(/[.:;,(]/)[0].trim().toLowerCase().split(/\s+/).slice(0, 4).join(' ') || 'see note'
  }
}

/**
 * Round 11 #3: why a draft needs a look, as one plain line ("Needs your review: …"). Built only from what the
 * draft already holds (flags, the safety scan, the confidence reasons); no new detection. Null when nothing applies.
 */
export function needsReviewReason(x: {
  flags: { type: string; detail: string }[]
  injection?: { at: string } | null
  secrets?: { label: string; at: string }[] | null
  confidence?: 'high' | 'medium' | 'low' | null
  reasons?: string[] | null
  /** Round 14.2 #6: skills the AI marked with less than high confidence */
  lessSure?: string[] | null
}): string | null {
  const place = (at: string) => at.replace(/^(.+?) line (\d+)$/, '$1, line $2').replace(/^(.+?):(\d+)$/, '$1, line $2')
  const first = (t: string) => t.split(/(?<=[.!?])\s/)[0].replace(/[.\s]+$/, '')
  const has = (t: string) => x.flags.find((f) => f.type === t)
  const injectionAt = x.injection?.at ?? has('prompt_injection')?.detail.match(/^Possible prompt injection: (.+?) \(/)?.[1]
  if (injectionAt || has('prompt_injection')) return injectionAt ? `Possible hidden instruction in ${place(injectionAt)}` : 'Possible hidden instruction in the work'
  if (has('off_topic')) return "This work doesn't match the assignment"
  const f = has('different_dataset') ?? has('ai_code_disagree') ?? has('hardcoded_output') ?? has('ungrounded_claim') ?? x.flags.find((k) => k.type !== 'partial_match')
  if (f) {
    switch (f.type) {
      // Round 14.1: the whole same-file message, once (the flag list below then does not repeat it).
      case 'same_file':
        return f.detail.replace(/[.\s]+$/, '')
      // Round 14.2 #1: typed-in answers whose outputs match, said once (whole message).
      case 'hardcoded_output':
        return f.detail.startsWith('Outputs match, but') ? f.detail.replace(/[.\s]+$/, '') : first(f.detail)
      case 'ungrounded_claim':
        return `A quote the AI cites wasn't found in the work${f.detail.match(/: "([^"]+)"/) ? ` (${f.detail.match(/: "([^"]+)"/)![1]})` : ''}`
      default:
        return first(f.detail)
    }
  }
  const secret = x.secrets?.[0]
  if (secret) return `${/key/i.test(secret.label) ? 'An API key' : `A secret (${secret.label})`} was found in ${place(secret.at)} — value hidden`
  if (has('partial_match')) return first(has('partial_match')!.detail)
  if (x.confidence === 'low' || x.confidence === 'medium') {
    const r = (x.reasons ?? []).find((t) => t !== 'flagged for faculty')
    if (r) {
      if (/out of order/i.test(r)) return 'Cells were run in the wrong order'
      return r.charAt(0).toUpperCase() + r.slice(1)
    }
    if (x.confidence === 'low') return 'The AI draft is not sure about at least one skill'
    if (x.confidence === 'medium') return lessSureText(x.lessSure)
  }
  return null
}

/** Round 14.2 #6: the medium-confidence reason when the draft gives no other: "The AI was less sure about Joins. Check it before releasing." */
export function lessSureText(skills?: string[] | null): string {
  const xs = [...new Set((skills ?? []).filter(Boolean))]
  const what = !xs.length ? 'some skills' : xs.length < 2 ? xs[0] : xs.length > 3 ? `${xs.slice(0, 3).join(', ')} and ${xs.length - 3} more` : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`
  return `The AI was less sure about ${what}. Check it before releasing.`
}

/** "src/app.js:12-18", "Q2", "Sales!B7", "page 2", "sample 1" */
export function evidenceLabel(e: Evidence): string {
  if (e.file) return `${e.file}${e.line_start ? `:${e.line_start}${e.line_end && e.line_end !== e.line_start ? `-${e.line_end}` : ''}` : ''}`
  if (e.question) return e.question
  if (e.sheet) return `${e.sheet}${e.cell ? `!${e.cell}` : ''}`
  if (e.page) return `page ${e.page}${e.visual ? ` · ${e.visual}` : ''}`
  if (e.sample) return `sample ${e.sample}`
  if (e.check) return e.check
  return 'evidence'
}

/** Server chips start with their own mark ("× output differs"); the UI adds one ✗, so strip it. */
export const chipText = (chip: string) => chip.replace(/^[×✗✓]\s*/, '')

export const fmt = (n: number) => String(Math.round(n * 100) / 100)

/**
 * Light side panel on the assignment page: who, status, total, confidence and the way into the review workspace.
 * The full AI draft, feedback, checks and events live only in the workspace (events under "Timeline").
 */
/**
 * Round 12B #5: a released result leads with the marks the student has (after any late penalty, the latest after a
 * re-release or a concern), then who released it and when. The AI draft is a second line, only when there was one:
 * missing AI data is never shown as 0.
 */
function ReleasedSummary({ ev }: { ev: Evaluation }) {
  const ai = ev.ai_result
  const max = Number(ev.max_total ?? ai?.max_total ?? 0)
  const aiTotal = ai ? (ai.penalty_applied ? ai.total_after_penalty : ai.total) : null
  const final = Number(ev.total_final)
  return (
    <div className="flex flex-col gap-1.5 rounded-xl border p-4" data-testid="released-summary">
      <span className="text-[13px] font-semibold text-muted-foreground">Released result</span>
      <span>
        <span className="text-[26px] font-semibold tabular-nums">{fmt(final)}</span>
        {max > 0 && <span className="text-muted-foreground tabular-nums"> / {fmt(max)}</span>}
      </span>
      {!!ev.final_penalty && <span className="text-meta tabular-nums">After a {fmt(Number(ev.final_penalty))}-mark late penalty</span>}
      {aiTotal !== null && aiTotal !== undefined && (
        <span className="text-meta tabular-nums" data-testid="ai-suggested">
          AI suggested {fmt(aiTotal)}
          {max > 0 ? ` / ${fmt(max)}` : ''}
          {Math.abs(aiTotal - final) > 1e-6 ? ' · faculty adjusted' : ''}
        </span>
      )}
      <span className="text-meta">
        Released {formatIst(ev.released_at!)}
        {ev.released_by_name ? ` by ${ev.released_by_name}` : ''}
        {ev.rereleased_at ? ` · updated ${formatIst(ev.rereleased_at)}` : ''}
      </span>
    </div>
  )
}

export default function SubmissionPanel({ submissionId, assignmentId, onClose }: { submissionId: string | null; assignmentId: string; onClose: () => void }) {
  return (
    <Sheet open={!!submissionId} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto p-0 sm:max-w-[400px]">
        {submissionId && <PanelBody id={submissionId} assignmentId={assignmentId} />}
      </SheetContent>
    </Sheet>
  )
}

function PanelBody({ id, assignmentId }: { id: string; assignmentId: string }) {
  const q = useQuery({ queryKey: ['faculty', 'submission', id], queryFn: () => api<Detail>(`/faculty/submissions/${id}`) })
  const live = useSubmissionEvents(id)
  const d = q.data
  const status = live.data?.status ?? d?.status
  // The draft arrives while the panel is open: reload the details when the status moves on.
  const refetch = q.refetch
  useEffect(() => {
    if (status && d && status !== d.status) void refetch()
  }, [status, d, refetch])
  const ai = d?.evaluation?.ai_result
  const canReview = !!status && !['submitted', 'processing', 'evaluating'].includes(status)
  return (
    <>
      <SheetHeader className="border-b px-5 py-4">
        <SheetTitle className="pr-8 text-base">{d ? d.student_name : 'Submission'}</SheetTitle>
        <SheetDescription>{d ? `${d.student_email}${d.cohort_name ? ` · ${d.cohort_name}` : ''}` : 'Loading…'}</SheetDescription>
      </SheetHeader>
      {q.isPending ? (
        <div className="flex flex-col gap-3 p-5">
          <Skeleton className="h-6 w-2/3" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : q.isError ? (
        <div className="flex flex-col gap-3 p-5 text-sm">
          <span>Couldn't load this submission. {q.error.message}</span>
          <Button variant="outline" size="sm" className="self-start" onClick={() => q.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        d && (
          <div className="flex flex-col gap-5 p-5">
            <div className="flex flex-wrap items-center gap-1.5">
              {status && <StatusBadge status={status} />}
              {d.is_late ? <StatusBadge status="late" label={`Late · −${d.late_penalty_pct}%`} /> : <StatusBadge status="on_time" />}
              <StatusBadge label={TYPE_LABEL[d.type]} tone="neutral" />
            </div>
            {status === 'released' && d.evaluation?.released_at && d.evaluation.total_final !== null && d.evaluation.total_final !== undefined ? (
              <ReleasedSummary ev={d.evaluation} />
            ) : ai ? (
              <div className="flex flex-col gap-2 rounded-xl border p-4">
                <span className="text-[13px] font-semibold text-muted-foreground">AI draft</span>
                <span>
                  <span className="text-[26px] font-semibold tabular-nums">{fmt(ai.penalty_applied ? ai.total_after_penalty : ai.total)}</span>
                  <span className="text-muted-foreground tabular-nums"> / {fmt(ai.max_total)}</span>
                </span>
                <div className="flex flex-wrap gap-1.5">
                  <CheckBadge kind={ai.badge} crossChecked={!!ai.cross_check?.total} staticChecks={ai.static_checks?.total} excel={d.type === 'excel'} label={ai.badge === 'verified' && d.type === 'excel' ? 'Checked by code' : undefined} />
                  <StatusBadge status={`${ai.confidence}_confidence`} />
                  {ai.flags.length > 0 && <StatusBadge label={`${ai.flags.length} ${ai.flags.length === 1 ? 'flag' : 'flags'}`} tone="warning" />}
                </div>
              </div>
            ) : status === 'needs_manual_review' ? (
              <div className="flex flex-col gap-1 rounded-lg bg-status-warning-bg px-3 py-2.5 text-sm text-status-warning-fg">
                <span className="font-semibold">Needs manual review</span>
                {d.manual_review_reason && <span>{d.manual_review_reason}</span>}
              </div>
            ) : (
              <p className="text-meta">The AI is marking this submission. The draft appears in about a minute.</p>
            )}
            <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-sm">
              <dt className="text-muted-foreground">Submitted</dt>
              <dd className="tabular-nums">{formatWhen(d.submitted_at)}</dd>
              <dt className="text-muted-foreground">Receipt</dt>
              <dd>#{d.receipt_code}</dd>
              {d.github_url && (
                <>
                  <dt className="text-muted-foreground">Repository</dt>
                  <dd className="min-w-0">
                    <a href={d.github_url} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-center gap-1 text-link">
                      <span className="truncate">{d.github_url.replace('https://github.com/', '')}</span> <ExternalLink className="size-3.5 shrink-0" />
                    </a>
                  </dd>
                </>
              )}
            </dl>
            {canReview ? (
              <Button size="lg" asChild>
                <Link to={`/faculty/review/${assignmentId}?s=${id}`}>Open in review workspace</Link>
              </Button>
            ) : (
              <Button size="lg" disabled>
                Open in review workspace
              </Button>
            )}
            <p className="text-meta">The work, the full AI draft, the checks and the timeline are in the review workspace.</p>
          </div>
        )
      )}
    </>
  )
}

/** "What was read", the run details and the events: shown in the workspace under "Timeline" (faculty only). */
export function TimelineDetails({ id, detail }: { id: string; detail: Detail | undefined }) {
  const live = useSubmissionEvents(id)
  const ev = detail?.evaluation
  return (
    <div className="flex flex-col gap-5 rounded-xl border bg-card p-4">
      <section className="flex flex-col gap-2">
        <h3 className="text-[13px] font-semibold">What was read</h3>
        {detail?.evidence ? (
          <>
            <p className="text-sm">{detail.evidence.summary}</p>
            <dl className="grid grid-cols-[140px_1fr] gap-x-3 gap-y-1.5 text-sm">
              {detail.evidence.facts.map((f, i) => (
                <div key={i} className="contents">
                  <dt className="text-muted-foreground">{f.label}</dt>
                  <dd className={cn('break-words', f.tone === 'warning' && 'text-status-warning-fg')}>{f.value}</dd>
                </div>
              ))}
            </dl>
          </>
        ) : (
          <p className="text-meta">Nothing was read for this submission.</p>
        )}
        {detail?.job?.last_error && <p className="font-mono text-xs break-words text-muted-foreground">Technical detail: {detail.job.last_error}</p>}
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="text-[13px] font-semibold">Events</h3>
        {live.data && live.data.events.length > 0 ? (
          <ol className="font-mono text-xs leading-[1.8] text-[#34403A]">
            {live.data.events.map((e) => (
              <li key={e.id} className="flex gap-2">
                <span className="shrink-0 text-[#66726B] tabular-nums">{clock(e.created_at)}</span>
                <span className={cn('min-w-0 break-words', e.level === 'warning' && 'text-status-warning-fg', e.level === 'error' && 'text-status-error-fg')}>{e.message}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-meta">{live.error ? "Couldn't load events." : 'No events yet.'}</p>
        )}
      </section>
      {ev?.ai_result && (
        <details className="text-meta">
          <summary className="cursor-pointer">Details</summary>
          <p className="mt-1 tabular-nums">
            {ev.model ?? 'AI'}
            {ev.seconds != null && ` · ${Number(ev.seconds).toFixed(1)} s`}
            {ev.cost_usd != null && ` · $${Number(ev.cost_usd).toFixed(3)}`}
            {detail?.evidence && ` · evidence ${formatBytes(detail.evidence.size_bytes)}, read in ${(detail.evidence.ms / 1000).toFixed(1)} s`}
            {ev.ingestion_report?.cut_ratio ? ` · ${Math.round(ev.ingestion_report.cut_ratio * 100)}% of the work did not fit the AI's budget` : ''}
          </p>
        </details>
      )}
    </div>
  )
}

type CheckStatus = 'match' | 'mismatch' | 'error' | 'dialect_error' | 'empty'
export interface QuestionCheck {
  label: string
  status: CheckStatus
  summary: string
  chip: string
  expected_rows: number
  got_rows: number | null
  error?: string
  expected_preview: { columns: string[]; rows: unknown[][] }
  got_preview: { columns: string[]; rows: unknown[][] } | null
  order_matters: boolean
}
export interface SqlCheck {
  total: number
  matched: number
  results: QuestionCheck[]
  /** Round 14.2 #1: outputs that match but earned no credit (answers look typed in) */
  typed_in?: string[]
}

type ExcelStatus = 'pass' | 'warn' | 'fail' | 'skipped'
export interface ExcelCheckReport {
  values_available: boolean
  total: number
  passed: number
  checks: { id: string; kind: 'value' | 'structure'; label: string; status: ExcelStatus; detail: string; cells: string[] }[]
  charts: { type: string; title: string | null; axes: number; axis_titles: number; series: number }[]
  functions: string[]
  pivot_tables: number
  conditional_formats: number
  formula_count: number
}

const EXCEL_MARK: Record<ExcelStatus, { kind: VerifyKind; label: string }> = {
  pass: { kind: 'passed', label: 'Passed' },
  warn: { kind: 'warning', label: 'Check' },
  fail: { kind: 'failed', label: 'Failed' },
  skipped: { kind: 'not_run', label: 'Skipped' },
}

/** Workbook code checks: value checks, then structural checks, then the charts. */
export function ExcelChecks({ report }: { report: ExcelCheckReport }) {
  const values = report.checks.filter((c) => c.kind === 'value')
  const structure = report.checks.filter((c) => c.kind === 'structure')
  const flagged = (id: string) => report.checks.find((c) => c.id === id && c.status !== 'pass')?.cells ?? []
  const typed = flagged('typed_numbers')
  const errors = flagged('error_cells')
  // Round 7: no formulas at all → "Typed numbers" has nothing to check (also for results stored before this rule).
  const na = (c: ExcelCheckReport['checks'][number]) => c.id === 'typed_numbers' && report.formula_count === 0 && c.status !== 'warn'
  const row = (c: ExcelCheckReport['checks'][number]) => (
    <li key={c.id} data-check={c.label.toLowerCase()} className="flex items-start gap-2 border-t px-3 py-2 first:border-t-0">
      <VerifyChip kind={na(c) ? 'not_run' : EXCEL_MARK[c.status].kind} label={na(c) ? 'Not applicable' : EXCEL_MARK[c.status].label} className="mt-0.5 shrink-0" />
      <div className="min-w-0 text-sm">
        <span className="font-medium">{c.label}</span>
        <p className="text-meta break-words">{na(c) ? 'Not applicable: no formulas in the workbook' : c.detail}</p>
      </div>
    </li>
  )
  return (
    <section className="flex flex-col gap-2" aria-label="Verified with code">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold">Verified with code</h3>
        <span className="text-meta tabular-nums">
          {report.passed} of {report.total} checks passed · {report.formula_count} formulas
        </span>
      </div>
      {!report.values_available && (
        <p className="rounded-lg bg-muted px-3 py-2 text-[13px]">
          Values not available: the file was saved without calculated results, so value checks were skipped. The AI judged the formulas.
        </p>
      )}
      {(typed.length > 0 || errors.length > 0) && (
        <div className="flex flex-col gap-1.5 rounded-lg bg-status-warning-bg px-3 py-2 text-[13px] text-status-warning-fg">
          {typed.length > 0 && (
            <span>
              <span className="font-semibold">Typed numbers where a formula is expected:</span> <span className="font-mono">{typed.join(', ')}</span>
            </span>
          )}
          {errors.length > 0 && (
            <span>
              <span className="font-semibold">Error cells:</span> <span className="font-mono">{errors.join(', ')}</span>
            </span>
          )}
        </div>
      )}
      {values.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-meta">Value checks</span>
          <ul className="rounded-lg border">{values.map(row)}</ul>
        </div>
      )}
      <div className="flex flex-col gap-1">
        <span className="text-meta">Structure</span>
        <ul className="rounded-lg border">{structure.map(row)}</ul>
      </div>
      {report.charts.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-meta">Charts</span>
          <ul className="rounded-lg border text-sm">
            {report.charts.map((c, i) => (
              <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t px-3 py-1.5 first:border-t-0">
                <span className="font-medium">{c.title ?? <span className="text-status-warning-fg">No title</span>}</span>
                <span className="text-meta">
                  {c.type} · {c.series} series · axis titles {c.axis_titles} of {c.axes}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-meta">
        {report.pivot_tables} pivot {report.pivot_tables === 1 ? 'table' : 'tables'} · {report.conditional_formats} conditional{' '}
        {report.conditional_formats === 1 ? 'format' : 'formats'}
        {report.functions.length > 0 && <> · functions: {report.functions.join(', ')}</>}
      </p>
    </section>
  )
}

/** Dashboards: the pages the AI read, as thumbnails. */
export function PageStrip({ pages, onOpen }: { pages: PagePicture[]; onOpen: (page: number) => void }) {
  return (
    <section className="flex flex-col gap-2" aria-label="Pages read by the AI">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold">Pages read by AI vision</h3>
        <span className="text-meta">Click a page to open it</span>
      </div>
      <div className="flex gap-2 overflow-x-auto pb-1">
        {pages.map((p) => (
          <button
            key={p.page}
            type="button"
            onClick={() => onOpen(p.page)}
            className="flex shrink-0 flex-col items-center gap-1 rounded-lg border bg-card p-1 hover:border-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            {p.url ? (
              <img src={p.url} alt={`Page ${p.page}`} className="h-24 w-auto rounded" width={Math.round((p.width / p.height) * 96)} height={96} loading="lazy" />
            ) : (
              <span className="flex h-24 w-32 items-center justify-center text-meta">No preview</span>
            )}
            <span className="text-[11px] tabular-nums text-muted-foreground">Page {p.page}</span>
          </button>
        ))}
      </div>
    </section>
  )
}

const CROSS_MARK: Record<CrossCheck['results'][number]['status'], { kind: VerifyKind; label: string; tip?: string }> = {
  match: { kind: 'passed', label: 'Matches' },
  mismatch: { kind: 'failed', label: 'Differs' },
  not_shown: { kind: 'not_run', label: 'Not shown', tip: 'The dashboard does not show this value, so there was nothing to compare.' },
  not_run: { kind: 'not_run', label: 'Not run', tip: 'Not compared: the dashboard was built from a different dataset (see the flag).' },
}

/** Dashboards: KPI values the AI read, compared by code with the values computed from the dataset. */
export function CrossChecks({ check, onOpen }: { check: CrossCheck; onOpen: (page: number) => void }) {
  // Round 5 P1-9: another dataset: nothing was compared, so one line and no explanation of the comparison.
  if (check.results.length && check.results.every((r) => r.status === 'not_run'))
    return (
      <section className="flex flex-col gap-1" aria-label="KPI cross-check">
        <h3 className="text-[13px] font-semibold">KPI cross-check</h3>
        <p className="text-meta">Not run: different dataset (see flag)</p>
      </section>
    )
  return (
    <section className="flex flex-col gap-2" aria-label="KPI cross-check">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold">KPI cross-check</h3>
        <span className="text-meta tabular-nums">
          {check.total ? `${check.matched} of ${check.total} match the dataset` : 'Not run: different dataset'}
        </span>
      </div>
      <p className="text-meta">The AI read these numbers from the dashboard; code compared them with the expected values. Not a code verification of the dashboard.</p>
      <ul className="rounded-lg border">
        {check.results.map((r) => (
          <li key={r.label} className="flex items-start gap-2 border-t px-3 py-2 first:border-t-0">
            <VerifyChip kind={CROSS_MARK[r.status].kind} label={CROSS_MARK[r.status].label} tip={CROSS_MARK[r.status].tip} className="mt-0.5 shrink-0" />
            <div className="min-w-0 text-sm">
              <span className="font-medium">{r.label}</span>
              <p className="text-meta break-words">
                Read as <span className="font-mono">{r.shown ?? 'not shown'}</span> · expected <span className="font-mono tabular-nums">{r.expected}</span>
                {r.page && (
                  <>
                    {' · '}
                    <button type="button" className="text-primary hover:underline" onClick={() => onOpen(r.page!)}>
                      page {r.page}
                    </button>
                  </>
                )}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Dashboards: what the AI saw in each visual. */
export function VisualsList({ visuals, onOpen }: { visuals: Visual[]; onOpen?: (page: number) => void }) {
  return (
    <div className="flex flex-col gap-1">
      <h4 className="text-[13px] font-semibold">Visuals the AI read</h4>
      <ul className="rounded-lg border text-sm">
        {visuals.map((v, i) => (
          <li key={i} className="flex flex-col gap-0.5 border-t px-3 py-1.5 first:border-t-0">
            <div className="flex flex-wrap items-center gap-x-2">
              <span className="font-medium">{v.title || <span className="text-status-warning-fg">No title</span>}</span>
              <span className="text-meta">
                {v.type} ·{' '}
                {onOpen ? (
                  <button type="button" className="text-primary hover:underline" onClick={() => onOpen(v.page)}>
                    page {v.page}
                  </button>
                ) : (
                  `page ${v.page}`
                )}
                {!v.labels_clear && ' · labels unclear'}
                {!v.legend_clear && ' · legend unclear'}
              </span>
            </div>
            {v.issues.length > 0 && <span className="text-meta text-status-warning-fg">{v.issues.join('; ')}</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}

export function MiniTable({ title, data }: { title: string; data: { columns: string[]; rows: unknown[][] } }) {
  return (
    <div className="min-w-0">
      <div className="text-meta mb-1">{title}</div>
      <div className="overflow-x-auto rounded border">
        <table className="w-full font-mono text-[11px] tabular-nums">
          <thead className="bg-muted text-left">
            <tr>
              {data.columns.map((c, i) => (
                <th key={i} className="px-1.5 py-1 font-medium whitespace-nowrap">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r, i) => (
              <tr key={i} className="border-t">
                {r.map((v, j) => (
                  <td key={j} className="px-1.5 py-1 whitespace-nowrap">
                    {v === null ? <span className="text-muted-foreground">NULL</span> : String(v)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ---- Static checks (repos, code, notebooks): read by code, never run -------------------------------

type StaticStatus = 'pass' | 'warn' | 'fail' | 'info' | 'na' | 'unverified'
interface StaticRef {
  file?: string
  line_start?: number
  line_end?: number
  cell?: number
}
export interface StaticReport {
  kind: 'repo' | 'notebook' | 'code'
  project?: 'web' | 'cli' | 'library' | 'notebook'
  project_reason?: string
  total: number
  passed: number
  checks: { id: string; group: string; label: string; status: StaticStatus; detail: string; refs: StaticRef[] }[]
  prompts: { path: string; line_start: number; line_end: number; text: string }[]
  cells: { cell: number; kind: 'error' | 'leakage' | 'out_of_order' | 'not_run'; detail: string }[]
  metrics: { cell: number; text: string }[]
}
export interface NotebookCell {
  cell: number
  type: 'code' | 'markdown'
  execution_count: number | null
  preview: string
  outputs: number
  error: boolean
}

// Static checks read files, they run nothing: a "Problem" is a hint for faculty (amber), not a proven failure (red).
const STATIC_MARK: Record<StaticStatus, { kind: VerifyKind; label: string }> = {
  pass: { kind: 'passed', label: 'Found' },
  warn: { kind: 'warning', label: 'Check' },
  fail: { kind: 'warning', label: 'Problem' },
  info: { kind: 'info', label: 'Info' },
  na: { kind: 'not_run', label: 'Not applicable' },
  unverified: { kind: 'not_run', label: 'Unverified' },
}
const STATIC_GROUP: Record<string, string> = {
  structure: 'Structure',
  api: 'API',
  auth: 'Auth',
  quality: 'Code quality',
  security: 'Security',
  genai: 'GenAI',
  ds: 'Data science',
}
const refLabel = (r: StaticRef) =>
  r.cell !== undefined ? `cell ${r.cell}` : `${r.file}${r.line_start ? `:${r.line_start}${r.line_end && r.line_end !== r.line_start ? `-${r.line_end}` : ''}` : ''}`

export function StaticChecks({ report }: { report: StaticReport }) {
  const groups = [...new Set(report.checks.map((c) => c.group))]
  return (
    // Closed by default: one click away ("Show checks (12)"). An evidence chip that points at a check opens it.
    <details className="group flex flex-col gap-2" aria-label="What code found in the files" data-checks>
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2 text-[13px] hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
        <span className="font-semibold">
          <span className="group-open:hidden">Show checks ({report.total})</span>
          <span className="hidden group-open:inline">Hide checks</span>
        </span>
        <span className="text-meta tabular-nums">
          {(() => {
            // Info rows (nothing to judge) are listed but never counted as problems.
            const n = (f: (s: string) => boolean) => report.checks.filter((c) => f(c.status)).length
            const fine = n((s) => s === 'pass')
            const toCheck = n((s) => s === 'warn' || s === 'fail')
            const info = n((s) => s !== 'pass' && s !== 'warn' && s !== 'fail' && s !== 'na')
            return [`${fine} fine`, `${toCheck} to check`, ...(info ? [`${info} info`] : [])].join(' · ')
          })()}
        </span>
      </summary>
      <p className="mt-2 text-meta">Code read the {report.kind === 'notebook' ? 'notebook' : 'files'} without running anything. These are hints for you and the AI, not proof.</p>
      {groups.map((g) => (
        <div key={g} className="flex flex-col gap-1">
          <span className="text-meta">{STATIC_GROUP[g] ?? g}</span>
          <ul className="rounded-lg border">
            {report.checks
              .filter((c) => c.group === g)
              .map((c) => (
                <li key={c.id} data-check={c.label.toLowerCase()} className="flex items-start gap-2 border-t px-3 py-2 first:border-t-0">
                  <VerifyChip kind={STATIC_MARK[c.status].kind} label={STATIC_MARK[c.status].label} className="mt-0.5 shrink-0" />
                  <div className="min-w-0 text-sm">
                    {/* Round 13.2: a description that starts with the label is shown alone (no label twice). */}
                    {detailRepeatsLabel(c.label, c.detail) ? (
                      <p className="break-words">{c.detail}</p>
                    ) : (
                      <>
                        <span className="font-medium">{c.label}</span>
                        <p className="text-meta break-words">{c.detail}</p>
                      </>
                    )}
                    {c.refs.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {/* Round 13 #9a: one chip per place ("cell 10", not "cell 10 cell 10 cell 10"). */}
                        {[...new Map(c.refs.map((r) => [refLabel(r), r])).values()].slice(0, 6).map((r, i) => (
                          <span key={i} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                            {refLabel(r)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </li>
              ))}
          </ul>
        </div>
      ))}
      {report.prompts.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-meta">Prompts in the code ({report.prompts.length}) · prompt design is part of the marks</span>
          <ul className="flex flex-col gap-2">
            {report.prompts.map((p, i) => (
              <li key={i} className="rounded-lg border">
                <div className="border-b px-3 py-1.5 font-mono text-[11px] text-muted-foreground">
                  {p.path}:{p.line_start}
                  {p.line_end !== p.line_start ? `-${p.line_end}` : ''}
                </div>
                <pre className="max-h-48 overflow-auto px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap">{p.text}</pre>
              </li>
            ))}
          </ul>
        </div>
      )}
    </details>
  )
}

export const CELL_FLAG: Record<StaticReport['cells'][number]['kind'], string> = {
  error: 'Traceback',
  leakage: 'Leakage',
  out_of_order: 'Out of order',
  not_run: 'Not run',
}

// ---- Safety stage: prompt injection + secrets ---------------------------------------------------------

export interface SafetyReport {
  injection: { kind: 'phrase' | 'html_comment' | 'zero_width' | 'base64'; at: string; snippet: string }[]
  secrets: { label: string; at: string; masked: string; advice: string }[]
  zero_width_removed: number
}

/** Shown first: a possible prompt injection (with where and what) and any committed keys, masked. */
export function SafetyFindings({ report }: { report: SafetyReport }) {
  const inj = report.injection
  if (!inj.length && !report.secrets.length) return null
  return (
    <section className="flex flex-col gap-2" aria-label="Safety checks">
      {inj.length > 0 && (
        <div role="alert" className="flex flex-col gap-1.5 rounded-lg border border-status-warning-fg/30 bg-status-warning-bg px-3 py-2.5 text-sm text-status-warning-fg">
          <span className="font-semibold">
            Possible prompt injection: {inj[0].at}
            {inj.length > 1 && ` and ${inj.length - 1} more`}
          </span>
          <ul className="flex flex-col gap-1">
            {inj.slice(0, 5).map((i, k) => (
              <li key={k} className="text-[13px] break-words">
                <span className="font-medium">{i.at}:</span> <span className="font-mono text-xs">{i.snippet}</span>
              </li>
            ))}
          </ul>
          <span className="text-[13px]">The AI was told to ignore it and marked the work on its merits. No marks were changed: check the work and decide.</span>
        </div>
      )}
      {report.secrets.length > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className="text-[13px] font-semibold">Security findings</h3>
          <ul className="rounded-lg border text-sm">
            {report.secrets.map((x, k) => (
              <li key={k} className="flex flex-col gap-0.5 border-t px-3 py-2 first:border-t-0">
                <span>
                  <span className="font-medium">{x.label}</span> <span className="text-meta">· {x.at}</span>
                </span>
                <span className="font-mono text-xs">{x.masked}</span>
              </li>
            ))}
          </ul>
          <p className="text-meta">Values are masked before anything is stored or sent to the AI. The student sees the advice with the feedback after release.</p>
        </div>
      )}
    </section>
  )
}
