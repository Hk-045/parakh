import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, CircleAlert, CircleCheck, Circle, Download, ExternalLink, Loader2, TriangleAlert } from 'lucide-react'
import { api } from '@/lib/api'
import { formatBytes } from '@/lib/assignments'
import { IN_PROGRESS, MANUAL_REVIEW_TEXT, type PipelineEvent, type Receipt } from '@/lib/student'
import PageHeader from '@/components/PageHeader'
import StatusBadge from '@/components/StatusBadge'
import EmptyState from '@/components/EmptyState'
import { PageSkeleton } from '@/components/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import QuickChecks from './submit/QuickChecks'

const fullTime = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })

/** Receipt after submitting: "Submitted · Receipt #PK-XXXXX · time". /student/submissions/:id */
export default function SubmissionReceiptPage() {
  const { id } = useParams()
  const q = useQuery({
    queryKey: ['student', 'submission', id],
    queryFn: () => api<Receipt>(`/student/submissions/${id}`),
    // Poll while the server is still reading the work (no Realtime, CLAUDE.md §3).
    refetchInterval: (query) => (query.state.data && query.state.data.is_latest && IN_PROGRESS.includes(query.state.data.status) ? 2000 : false),
  })
  const back = (
    <Link to="/student" className="text-meta mb-4 inline-flex items-center gap-1 font-medium hover:text-foreground">
      <ArrowLeft className="size-4" /> My assignments
    </Link>
  )
  if (q.isPending) return <PageSkeleton />
  if (q.isError) {
    return (
      <>
        <PageHeader title="Receipt" />
        {back}
        <EmptyState title="Couldn't load this receipt" description={q.error.message} action={<Button variant="outline" onClick={() => q.refetch()}>Try again</Button>} />
      </>
    )
  }
  const s = q.data
  return (
    <>
      <PageHeader title="Submission receipt" subtitle={s.title} />
      {back}
      <div className="mx-auto flex max-w-[720px] flex-col gap-4">
        <section className="flex flex-col items-center gap-2 rounded-xl border bg-card px-5 py-7 text-center">
          <CircleCheck className="size-9 text-primary" strokeWidth={1.75} />
          <h2 className="text-lg font-semibold">
            Submitted · Receipt #<span className="tabular-nums">{s.receipt_code}</span>
          </h2>
          <p className="text-meta tabular-nums">{fullTime(s.submitted_at)} (server time)</p>
          <div className="flex flex-wrap justify-center gap-2 pt-1">
            {s.is_late ? <StatusBadge status="late" label={`Late · −${s.late_penalty_pct}% penalty`} /> : <StatusBadge status="on_time" />}
            {s.is_latest && <StatusBadge status={s.status} />}
            {!s.is_latest && <StatusBadge label="Replaced by a later submission" tone="neutral" />}
          </div>
          {s.is_late && (
            <p className="text-meta max-w-md">
              The {s.late_penalty_pct}% late penalty is taken off your final marks when the result is released.
            </p>
          )}
          <p className="text-meta max-w-md pt-2">
            {s.is_latest
              ? 'Your work is saved. Your faculty reviews the evaluation before marks are released, and you will get a notification.'
              : 'This is an earlier submission. Only your latest submission is evaluated.'}
          </p>
          <div className="flex flex-wrap justify-center gap-2 pt-3">
            <Button asChild>
              <Link to="/student">Back to my assignments</Link>
            </Button>
            {s.is_latest && s.can_resubmit && (
              <Button asChild variant="outline">
                <Link to={`/student/assignments/${s.assignment_id}`}>Submit again</Link>
              </Button>
            )}
          </div>
        </section>

        {s.status === 'needs_manual_review' && (
          <section className="flex gap-3 rounded-xl border border-status-error-bg bg-status-error-bg/60 px-4 py-4 text-status-error-fg sm:px-5" role="status">
            <CircleAlert className="mt-0.5 size-5 shrink-0" />
            <div className="flex flex-col gap-1 text-sm">
              <span className="font-semibold">{MANUAL_REVIEW_TEXT}</span>
              {s.manual_review_reason && <span>Reason: {s.manual_review_reason}</span>}
              <span>You don't lose marks because of this. You can also fix the file and submit again before the deadline.</span>
            </div>
          </section>
        )}

        {s.is_latest && s.events.length > 0 && <Progress events={s.events} working={IN_PROGRESS.includes(s.status)} />}

        <section className="flex flex-col gap-3 rounded-xl border bg-card px-4 py-4 sm:px-5">
          <h2 className="text-[15px] font-semibold">What you submitted</h2>
          {s.files.map((f) => (
            <FileRow key={f.index} submissionId={s.id} file={f} />
          ))}
          {s.github_url && (
            <div className="text-sm">
              <a href={s.github_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-link">
                {s.github_url} <ExternalLink className="size-3.5" />
              </a>
              {s.commit_sha && <div className="text-meta">Commit {s.commit_sha.slice(0, 7)} is locked for evaluation.</div>}
              {s.deployed_url && <div className="text-meta">Deployed: {s.deployed_url}</div>}
            </div>
          )}
          {s.sample_outputs?.map((p, i) => (
            <div key={i} className="flex flex-col gap-0.5 rounded-lg border bg-background px-3 py-2 text-sm">
              <span className="text-[13px] font-semibold">Sample {i + 1}</span>
              <span>
                <span className="text-muted-foreground">Input:</span> {p.input}
              </span>
              {p.output && (
                <span>
                  <span className="text-muted-foreground">Output:</span> {p.output}
                </span>
              )}
              {p.image_index !== undefined && s.files[p.image_index] && <span className="text-meta">Screenshot: {s.files[p.image_index].name}</span>}
            </div>
          ))}
          {s.sql_answers?.map((a) => (
            <div key={a.label} className="flex flex-col gap-1">
              <span className="text-[13px] font-semibold">{a.label}</span>
              <pre className="overflow-x-auto rounded-lg border bg-background px-3 py-2 font-mono text-[12.5px] whitespace-pre-wrap">{a.query}</pre>
            </div>
          ))}
          {s.insights_text && (
            <div>
              <span className="text-[13px] font-semibold">Insights</span>
              <p className="text-sm whitespace-pre-line">{s.insights_text}</p>
            </div>
          )}
          {s.text_answer && <pre className="max-h-64 overflow-auto rounded-lg border bg-background px-3 py-2 font-mono text-[12.5px]">{s.text_answer}</pre>}
        </section>

        {s.checks.length > 0 && (
          <section className="rounded-xl border bg-card px-4 py-4 sm:px-5">
            <QuickChecks checks={s.checks} title="Quick checks at submit time" />
          </section>
        )}
      </div>
    </>
  )
}

function FileRow({ submissionId, file }: { submissionId: string; file: Receipt['files'][number] }) {
  const [busy, setBusy] = useState(false)
  async function download() {
    setBusy(true)
    try {
      const r = await api<{ url: string }>(`/submissions/${submissionId}/files/${file.index}`)
      window.location.href = r.url
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex items-center gap-3 rounded-lg border px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{file.name}</div>
        <div className="text-meta">{formatBytes(file.size)}</div>
      </div>
      <Button type="button" variant="ghost" size="sm" onClick={download} disabled={busy}>
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
        Download
      </Button>
    </div>
  )
}

const STAGE_LABEL: Record<string, string> = {
  submitted: 'Submitted',
  validated: 'Validated',
  ingest_started: 'Reading your work',
  ingest_detail: 'Found',
  ingest_done: 'Ready for evaluation',
  ingest_failed: 'Needs manual review',
}

/** What has happened to this submission so far (the full live pipeline comes with evaluation). */
function Progress({ events, working }: { events: PipelineEvent[]; working: boolean }) {
  return (
    <section className="flex flex-col gap-3 rounded-xl border bg-card px-4 py-4 sm:px-5" aria-live="polite">
      <h2 className="text-[15px] font-semibold">Progress</h2>
      <ol className="flex flex-col gap-2">
        {events.map((e) => {
          const Icon = e.level === 'error' ? CircleAlert : e.level === 'warning' ? TriangleAlert : e.level === 'success' ? CircleCheck : Circle
          const color = e.level === 'error' ? 'text-status-error-fg' : e.level === 'warning' ? 'text-status-warning-fg' : e.level === 'success' ? 'text-primary' : 'text-muted-foreground'
          return (
            <li key={e.id} className="flex gap-2.5 text-sm">
              <Icon className={`mt-0.5 size-4 shrink-0 ${color}`} />
              <div className="min-w-0">
                <span className="font-medium">{STAGE_LABEL[e.stage] ?? e.stage}</span>
                <span className="text-muted-foreground"> · {e.message}</span>
              </div>
            </li>
          )
        })}
        {working && (
          <li className="text-meta flex items-center gap-2.5">
            <Loader2 className="size-4 animate-spin" /> Working on it…
          </li>
        )}
      </ol>
    </section>
  )
}
