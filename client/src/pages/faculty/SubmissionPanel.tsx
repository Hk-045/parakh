import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ExternalLink } from 'lucide-react'
import { api } from '@/lib/api'
import { TYPE_LABEL, formatBytes, type SubmissionType } from '@/lib/assignments'
import { formatWhen } from '@/lib/student'
import { clock, useSubmissionEvents } from '@/lib/pipeline'
import StatusBadge from '@/components/StatusBadge'
import CheckBadge from '@/components/CheckBadge'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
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
  results: { label: string; expected: string; shown: string | null; page: number | null; status: 'match' | 'mismatch' | 'not_shown'; line: string }[]
}
export interface Evaluation {
  ai_result: {
    relevant: boolean
    relevance_note: string
    criteria: { criterion_id: string; name: string; marks: number; max_marks: number; reason: string; evidence: Evidence[]; confidence: Confidence; notes: string[] }[]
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
}

export const FLAG_LABEL: Record<string, string> = {
  prompt_injection: 'Prompt injection',
  not_relevant: 'May not match the assignment',
  incomplete: 'Incomplete',
  unreadable: 'Unreadable',
  suspicious: 'Suspicious',
  missing_criterion: 'Criterion not marked',
  ai_fallback: 'Fallback model used',
  other: 'Note',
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

export const fmt = (n: number) => String(Math.round(n * 100) / 100)

/** Side panel for one submission (base of the Day 4 review workspace). */
export default function SubmissionPanel({ submissionId, onClose }: { submissionId: string | null; onClose: () => void }) {
  return (
    <Sheet open={!!submissionId} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto p-0 sm:max-w-[480px]">
        {submissionId && <PanelBody id={submissionId} />}
      </SheetContent>
    </Sheet>
  )
}

function PanelBody({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['faculty', 'submission', id], queryFn: () => api<Detail>(`/faculty/submissions/${id}`) })
  const live = useSubmissionEvents(id)
  const d = q.data
  const status = live.data?.status ?? d?.status
  // The draft arrives while the panel is open: reload the details when the status moves on.
  const refetch = q.refetch
  useEffect(() => {
    if (status && d && status !== d.status) void refetch()
  }, [status, d, refetch])
  const [openPage, setOpenPage] = useState<number | null>(null)
  const shown = d?.pages.find((p) => p.page === openPage)
  return (
    <>
      <Dialog open={openPage !== null} onOpenChange={(o) => !o && setOpenPage(null)}>
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-[min(1200px,92vw)]">
          <DialogHeader>
            <DialogTitle>Page {openPage}</DialogTitle>
            <DialogDescription>As the AI saw it. Evidence on this page is listed under each criterion.</DialogDescription>
          </DialogHeader>
          {shown?.url ? (
            <img src={shown.url} alt={`Page ${openPage} of the submission`} className="w-full rounded border" width={shown.width} height={shown.height} />
          ) : (
            <p className="text-meta">The picture of this page isn't available.</p>
          )}
        </DialogContent>
      </Dialog>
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
                    {d.commit_sha && <div className="text-meta">commit {d.commit_sha.slice(0, 7)}</div>}
                  </dd>
                </>
              )}
              {d.files.length > 0 && (
                <>
                  <dt className="text-muted-foreground">Files</dt>
                  <dd>{d.files.map((f) => `${f.name} (${formatBytes(f.size)})`).join(', ')}</dd>
                </>
              )}
            </dl>

            {status === 'needs_manual_review' && (
              <div className="flex flex-col gap-1 rounded-lg bg-status-warning-bg px-3 py-2.5 text-sm text-status-warning-fg">
                <span className="font-semibold">Needs manual review</span>
                {d.manual_review_reason && <span>{d.manual_review_reason}</span>}
                {d.job?.last_error && <span className="font-mono text-xs break-words">Technical detail: {d.job.last_error}</span>}
              </div>
            )}

            {d.safety_check && <SafetyFindings report={d.safety_check} />}
            {d.sql_check && <SqlChecks check={d.sql_check} />}
            {d.excel_check && <ExcelChecks report={d.excel_check} />}
            {d.static_check && <StaticChecks report={d.static_check} />}
            {d.notebook_cells && d.notebook_cells.length > 0 && <NotebookCells cells={d.notebook_cells} report={d.static_check} />}
            {d.pages.length > 0 && <PageStrip pages={d.pages} onOpen={setOpenPage} />}
            {d.evaluation?.ai_result?.cross_check && <CrossChecks check={d.evaluation.ai_result.cross_check} onOpen={setOpenPage} />}

            {d.evaluation?.ai_result ? (
              <AiDraft ev={d.evaluation} onOpenPage={d.pages.length ? setOpenPage : undefined} />
            ) : (
              status === 'evaluating' && <p className="text-meta">The AI is marking this submission. The draft appears here in about a minute.</p>
            )}

            <section className="flex flex-col gap-2">
              <h3 className="text-[13px] font-semibold">What was read</h3>
              {d.evidence ? (
                <>
                  <p className="text-sm">{d.evidence.summary}</p>
                  <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-sm">
                    {d.evidence.facts.map((f, i) => (
                      <div key={i} className="contents">
                        <dt className="text-muted-foreground">{f.label}</dt>
                        <dd className={cn('break-words', f.tone === 'warning' && 'text-status-warning-fg')}>{f.value}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="text-meta">
                    Evidence bundle {formatBytes(d.evidence.size_bytes)}, read in {(d.evidence.ms / 1000).toFixed(1)} s
                  </p>
                </>
              ) : (
                <p className="text-meta">{status === 'needs_manual_review' ? 'Nothing could be read.' : 'Not read yet. This takes a few seconds after submitting.'}</p>
              )}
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
          </div>
        )
      )}
    </>
  )
}

/** The AI draft, display only (edit, override and release come with the review drawer). */
function AiDraft({ ev, onOpenPage }: { ev: Evaluation; onOpenPage?: (page: number) => void }) {
  const r = ev.ai_result!
  return (
    <section className="flex flex-col gap-3" aria-label="AI draft">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold">AI draft</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          <CheckBadge kind={r.badge} crossChecked={!!r.cross_check?.total} staticChecks={r.static_checks?.total} />
          <StatusBadge status={`${r.confidence}_confidence`} />
        </div>
      </div>
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="text-[26px] font-semibold tabular-nums">{fmt(r.penalty_applied ? r.total_after_penalty : r.total)}</span>
        <span className="text-muted-foreground tabular-nums">/ {fmt(r.max_total)}</span>
        {r.penalty_applied > 0 && (
          <span className="text-meta tabular-nums">
            {fmt(r.total)} minus {fmt(r.penalty_applied)} late penalty ({r.penalty_pct}%)
          </span>
        )}
      </div>
      {r.confidence_reasons.length > 0 && <p className="text-meta">Confidence lowered: {r.confidence_reasons.join('; ')}.</p>}
      {r.flags.length > 0 && (
        <ul className="flex flex-col gap-1.5 rounded-lg bg-status-warning-bg px-3 py-2.5 text-sm text-status-warning-fg">
          {r.flags.map((f, i) => (
            <li key={i}>
              <span className="font-semibold">{FLAG_LABEL[f.type] ?? f.type}:</span> {f.detail}
            </li>
          ))}
        </ul>
      )}
      <ol className="flex flex-col divide-y rounded-lg border">
        {r.criteria.map((c) => (
          <li key={c.criterion_id} className="flex flex-col gap-1.5 px-3 py-2.5">
            <div className="flex items-start justify-between gap-3">
              <span className="text-sm font-medium">{c.name}</span>
              <span className="shrink-0 text-sm font-semibold tabular-nums">
                {fmt(c.marks)} / {fmt(c.max_marks)}
              </span>
            </div>
            <p className="text-sm text-[#34403A]">{c.reason}</p>
            <div className="flex flex-wrap items-center gap-1.5">
              {c.evidence.map((e, i) =>
                e.page && onOpenPage ? (
                  <button
                    key={i}
                    type="button"
                    title={e.quote ?? 'Open this page'}
                    onClick={() => onOpenPage(e.page!)}
                    className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    {evidenceLabel(e)}
                  </button>
                ) : (
                  <span key={i} title={e.quote} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-[#34403A]">
                    {evidenceLabel(e)}
                  </span>
                ),
              )}
              {c.confidence !== 'high' && <StatusBadge status={`${c.confidence}_confidence`} className="h-5 text-[11px]" />}
            </div>
            {c.notes.length > 0 && <p className="text-meta">Checked by code: {c.notes.join('; ')}</p>}
          </li>
        ))}
      </ol>
      {r.visuals && r.visuals.length > 0 && <VisualsList visuals={r.visuals} onOpen={onOpenPage} />}
      {r.strengths.length > 0 && (
        <div className="flex flex-col gap-1">
          <h4 className="text-[13px] font-semibold">Done well</h4>
          <ul className="list-disc pl-5 text-sm">
            {r.strengths.map((t, i) => (
              <li key={i}>{t}</li>
            ))}
          </ul>
        </div>
      )}
      {r.improvements.length > 0 && (
        <div className="flex flex-col gap-1">
          <h4 className="text-[13px] font-semibold">Improve next</h4>
          <ul className="list-disc pl-5 text-sm">
            {r.improvements.map((t, i) => (
              <li key={i}>{t}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-meta tabular-nums">
        {ev.model ?? 'AI'}
        {ev.seconds != null && ` · ${Number(ev.seconds).toFixed(1)} s`}
        {ev.cost_usd != null && ` · $${Number(ev.cost_usd).toFixed(3)}`}
        {ev.ingestion_report?.cut_ratio ? ` · ${Math.round(ev.ingestion_report.cut_ratio * 100)}% of the work did not fit the AI's budget` : ''}
      </p>
    </section>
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
}

/** Code check per question: chips, and one question's output next to the expected output. */
function SqlChecks({ check }: { check: SqlCheck }) {
  const firstWrong = check.results.find((r) => r.status !== 'match')
  const [open, setOpen] = useState<string | null>(firstWrong?.label ?? null)
  const sel = check.results.find((r) => r.label === open)
  return (
    <section className="flex flex-col gap-2" aria-label="Verified with code">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold">Verified with code</h3>
        <span className="text-meta tabular-nums">
          {check.matched} of {check.total} match the expected output
        </span>
      </div>
      <div className="flex flex-wrap gap-1.5" role="tablist">
        {check.results.map((r) => (
          <button
            key={r.label}
            type="button"
            role="tab"
            aria-selected={open === r.label}
            onClick={() => setOpen(open === r.label ? null : r.label)}
            className={cn(
              'rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
              open === r.label && 'ring-2 ring-primary/40',
            )}
          >
            <StatusBadge
              label={`${r.label} ${r.status === 'match' ? '✓' : r.chip}`}
              tone={r.status === 'match' ? 'success' : r.status === 'empty' ? 'neutral' : 'warning'}
              className="cursor-pointer"
            />
          </button>
        ))}
      </div>
      {sel && (
        <div className="flex flex-col gap-2 rounded-lg border p-3">
          <p className="text-sm">
            <span className="font-semibold">{sel.label}:</span> {sel.summary}
            {sel.order_matters && <span className="text-meta"> Row order is checked.</span>}
          </p>
          {sel.status !== 'empty' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <MiniTable title={`Expected (${sel.expected_rows} rows)`} data={sel.expected_preview} />
              {sel.got_preview ? (
                <MiniTable title={`Student (${sel.got_rows} rows)`} data={sel.got_preview} />
              ) : (
                <div className="text-meta rounded border border-dashed p-2">No output: {sel.error ?? 'the query did not run.'}</div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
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

const EXCEL_MARK: Record<ExcelStatus, { mark: string; tone: 'success' | 'warning' | 'neutral'; label: string }> = {
  pass: { mark: '✓', tone: 'success', label: 'Passed' },
  warn: { mark: '⚠', tone: 'warning', label: 'Check' },
  fail: { mark: '✗', tone: 'warning', label: 'Failed' },
  skipped: { mark: '–', tone: 'neutral', label: 'Skipped' },
}

/** Workbook code checks: value checks, then structural checks, then the charts. */
export function ExcelChecks({ report }: { report: ExcelCheckReport }) {
  const values = report.checks.filter((c) => c.kind === 'value')
  const structure = report.checks.filter((c) => c.kind === 'structure')
  const flagged = (id: string) => report.checks.find((c) => c.id === id && c.status !== 'pass')?.cells ?? []
  const typed = flagged('typed_numbers')
  const errors = flagged('error_cells')
  const row = (c: ExcelCheckReport['checks'][number]) => (
    <li key={c.id} data-check={c.label.toLowerCase()} className="flex items-start gap-2 border-t px-3 py-2 first:border-t-0">
      <StatusBadge label={`${EXCEL_MARK[c.status].mark} ${EXCEL_MARK[c.status].label}`} tone={EXCEL_MARK[c.status].tone} className="mt-0.5 shrink-0" />
      <div className="min-w-0 text-sm">
        <span className="font-medium">{c.label}</span>
        <p className="text-meta break-words">{c.detail}</p>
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

const CROSS_MARK = {
  match: { label: '✓ Matches', tone: 'success' },
  mismatch: { label: '✗ Differs', tone: 'warning' },
  not_shown: { label: '– Not shown', tone: 'neutral' },
} as const

/** Dashboards: KPI values the AI read, compared by code with the values computed from the dataset. */
export function CrossChecks({ check, onOpen }: { check: CrossCheck; onOpen: (page: number) => void }) {
  return (
    <section className="flex flex-col gap-2" aria-label="KPI cross-check">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold">KPI cross-check</h3>
        <span className="text-meta tabular-nums">
          {check.matched} of {check.total} match the dataset
        </span>
      </div>
      <p className="text-meta">The AI read these numbers from the dashboard; code compared them with the expected values. Not a code verification of the dashboard.</p>
      <ul className="rounded-lg border">
        {check.results.map((r) => (
          <li key={r.label} className="flex items-start gap-2 border-t px-3 py-2 first:border-t-0">
            <StatusBadge label={CROSS_MARK[r.status].label} tone={CROSS_MARK[r.status].tone} className="mt-0.5 shrink-0" />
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

type StaticStatus = 'pass' | 'warn' | 'fail' | 'info' | 'na'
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

const STATIC_MARK: Record<StaticStatus, { mark: string; tone: 'success' | 'warning' | 'neutral'; label: string }> = {
  pass: { mark: '✓', tone: 'success', label: 'Found' },
  warn: { mark: '⚠', tone: 'warning', label: 'Check' },
  fail: { mark: '✗', tone: 'warning', label: 'Problem' },
  info: { mark: '·', tone: 'neutral', label: 'Info' },
  na: { mark: '–', tone: 'neutral', label: 'Not applicable' },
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
    <section className="flex flex-col gap-2" aria-label="Checked with code">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold">Checked with code</h3>
        <span className="text-meta tabular-nums">
          {report.passed} of {report.total} static checks found
        </span>
      </div>
      <p className="text-meta">Code read the {report.kind === 'notebook' ? 'notebook' : 'files'} without running anything. These are hints for you and the AI, not proof.</p>
      {groups.map((g) => (
        <div key={g} className="flex flex-col gap-1">
          <span className="text-meta">{STATIC_GROUP[g] ?? g}</span>
          <ul className="rounded-lg border">
            {report.checks
              .filter((c) => c.group === g)
              .map((c) => (
                <li key={c.id} data-check={c.label.toLowerCase()} className="flex items-start gap-2 border-t px-3 py-2 first:border-t-0">
                  <StatusBadge label={`${STATIC_MARK[c.status].mark} ${STATIC_MARK[c.status].label}`} tone={STATIC_MARK[c.status].tone} className="mt-0.5 shrink-0" />
                  <div className="min-w-0 text-sm">
                    <span className="font-medium">{c.label}</span>
                    <p className="text-meta break-words">{c.detail}</p>
                    {c.refs.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {c.refs.slice(0, 6).map((r, i) => (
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
          <span className="text-meta">Prompts ({report.prompts.length}) · prompt design is part of the marks</span>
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
    </section>
  )
}

export const CELL_FLAG: Record<StaticReport['cells'][number]['kind'], string> = {
  error: 'Traceback',
  leakage: 'Leakage',
  out_of_order: 'Out of order',
  not_run: 'Not run',
}

/** Notebooks: every cell, with errors, leakage and out-of-order cells highlighted, then the printed metrics. */
function NotebookCells({ cells, report }: { cells: NotebookCell[]; report: StaticReport | null }) {
  const flags = report?.cells ?? []
  return (
    <section className="flex flex-col gap-2" aria-label="Notebook cells">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold">Notebook cells</h3>
        <span className="text-meta tabular-nums">
          {cells.filter((c) => c.type === 'code').length} code · {cells.filter((c) => c.type === 'markdown').length} markdown
        </span>
      </div>
      <ol className="max-h-80 overflow-y-auto rounded-lg border text-sm">
        {cells.map((c) => {
          const mine = flags.filter((f) => f.cell === c.cell)
          return (
            <li key={c.cell} className={cn('flex gap-2 border-t px-3 py-1.5 first:border-t-0', mine.length > 0 && 'bg-status-warning-bg/60')}>
              <span className="w-14 shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                {c.cell}
                {c.type === 'code' ? ` [${c.execution_count ?? ' '}]` : ' md'}
              </span>
              <div className="min-w-0 flex-1">
                <pre className={cn('truncate font-mono text-xs', c.type === 'markdown' && 'font-sans text-muted-foreground')}>{c.preview || '(empty)'}</pre>
                {mine.map((f, i) => (
                  <p key={i} className="text-[12px] text-status-warning-fg">
                    <span className="font-semibold">{CELL_FLAG[f.kind]}:</span> {f.detail}
                  </p>
                ))}
              </div>
            </li>
          )
        })}
      </ol>
      {report && report.metrics.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-meta">Metrics printed in the outputs</span>
          <ul className="flex flex-wrap gap-1.5">
            {report.metrics.map((m, i) => (
              <li key={i} className="rounded bg-muted px-2 py-0.5 font-mono text-xs tabular-nums">
                {m.text} <span className="text-muted-foreground">· cell {m.cell}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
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
