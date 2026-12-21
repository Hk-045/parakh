import { useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Bell, CalendarClock, CheckCircle2, Circle, CircleDot, ExternalLink, Loader2, TriangleAlert } from 'lucide-react'
import { ApiError, api } from '@/lib/api'
import { TYPE_LABEL, formatBytes } from '@/lib/assignments'
import { MANUAL_REVIEW_TEXT, formatWhen, type Receipt } from '@/lib/student'
import { buildPipeline, clock, elapsed, useSubmissionEvents, type Pipeline } from '@/lib/pipeline'
import { plainWords, simpleProgress, type SimpleStep } from '@/lib/pipelineSteps'
import { forStudent, reviewClosedText, reviewWindowOpen } from '@/lib/studentWords'
import { REPLACED_BADGE, REPLACED_LINE, REPLACED_TITLE, studentStatus } from '@/lib/studentStatus'
import PageHeader from '@/components/PageHeader'
import PipelineTimeline from '@/components/PipelineTimeline'
import StatusBadge from '@/components/StatusBadge'
import EmptyState from '@/components/EmptyState'
import { PageSkeleton } from '@/components/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import QuickChecks from './submit/QuickChecks'
import ResultView from './ResultView'
import { SubmissionFileLink } from '@/components/SubmissionFileLink'
import { cn } from '@/lib/utils'

/**
 * Live pipeline for one submission (design/Pipeline), also its receipt. /student/submissions/:id
 * Steps come only from real events; nothing is shown as done before it happened.
 */
export default function SubmissionReceiptPage() {
  const { id } = useParams()
  const [params, setParams] = useSearchParams()
  const q = useQuery({ queryKey: ['student', 'submission', id], queryFn: () => api<Receipt>(`/student/submissions/${id}`) })
  const live = useSubmissionEvents(id)
  // The pipeline polls until release; then reload once so the result appears without a refresh.
  const liveStatus = live.data?.status
  useEffect(() => {
    if (liveStatus === 'released' && q.data && !q.data.result) void q.refetch()
  }, [liveStatus, q])
  const back = (
    <Link to="/student" className="text-meta mb-4 inline-flex items-center gap-1 font-medium hover:text-foreground">
      <ArrowLeft className="size-4" /> My assignments
    </Link>
  )
  if (q.isPending) return <PageSkeleton />
  if (q.isError) {
    return (
      <>
        <PageHeader title="Submission" />
        {back}
        {q.error instanceof ApiError && (q.error.status === 404 || q.error.status === 403) ? (
          <EmptyState
            title="Not available"
            description="This submission isn't available, or you don't have access."
            action={<Button asChild variant="outline"><Link to="/student">My assignments</Link></Button>}
          />
        ) : (
          <EmptyState title="Couldn't load this submission" description={q.error.message} action={<Button variant="outline" onClick={() => q.refetch()}>Try again</Button>} />
        )}
      </>
    )
  }
  const s = q.data
  const status = live.data?.status ?? s.status
  const reason = live.data?.manual_review_reason ?? s.manual_review_reason
  // Round 12D #1: the receipt itself carries the scheduled time, so the page is right before (and without) polling.
  const releaseAt = live.data ? live.data.release_at ?? null : s.release_at ?? null
  const pipeline = buildPipeline(s.type, status, live.data?.events ?? [], releaseAt, s.is_latest)
  const meta = [s.cohort_name, TYPE_LABEL[s.type], `${s.total_marks} marks`].filter(Boolean).join(' · ')
  const showTimeline = params.get('view') === 'timeline'
  // Off-topic warning (the server adds it only before the deadline): no marks, just a nudge to check the link or file.
  const offTopic = (live.data?.events ?? []).find((e) => e.stage === 'relevance_warning')

  // Released: the result is the page; the pipeline stays one click away.
  if (s.result && !showTimeline) {
    return (
      <>
        <PageHeader title={s.title} subtitle={[s.cohort_name, TYPE_LABEL[s.type]].filter(Boolean).join(' · ')} />
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <Link to="/student/results" className="text-meta inline-flex items-center gap-1 font-medium hover:text-foreground">
            <ArrowLeft className="size-4" /> Results
          </Link>
          <button type="button" className="text-[13px] font-medium text-link hover:underline" onClick={() => setParams({ view: 'timeline' })}>
            Timeline and receipt #{s.receipt_code}
          </button>
        </div>
        <div className="max-w-[1100px]">
          <ResultView s={s} r={s.result} />
        </div>
      </>
    )
  }

  return (
    <>
      <PageHeader title={s.title} subtitle={`Receipt #${s.receipt_code} · submitted ${formatWhen(s.submitted_at)}`} />
      {s.result ? (
        <button type="button" className="text-meta mb-4 inline-flex items-center gap-1 font-medium hover:text-foreground" onClick={() => setParams({})}>
          <ArrowLeft className="size-4" /> Back to your result
        </button>
      ) : (
        back
      )}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <StatusBadge label={meta} tone="neutral" />
        {s.is_late ? <StatusBadge status="late" label={`Late · −${s.late_penalty_pct}% at release`} /> : <StatusBadge status="on_time" />}
        {!s.is_latest && <StatusBadge label={REPLACED_BADGE} tone="neutral" />}
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(300px,2fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          {status === 'needs_manual_review' && s.is_latest && (
            <section className="flex gap-3 rounded-xl bg-status-warning-bg px-4 py-4 text-status-warning-fg sm:px-5" role="status">
              <TriangleAlert className="mt-0.5 size-5 shrink-0" />
              <div className="flex flex-col gap-1 text-sm">
                <span className="font-semibold">{MANUAL_REVIEW_TEXT}</span>
                {reason && <span>Reason: {reason}</span>}
                <span>
                  You don't lose marks because of this.
                  {s.is_latest && s.can_resubmit
                    ? s.resubmit_request
                      ? ' Your faculty asked you to submit again; it won\'t count as late.'
                      : ` You can also fix the file and submit again until ${formatWhen(s.deadline)}.`
                    : ''}
                </span>
              </div>
            </section>
          )}
          {offTopic && s.is_latest && status !== 'released' && (
            <section className="flex gap-3 rounded-xl bg-status-warning-bg px-4 py-4 text-status-warning-fg sm:px-5" role="alert">
              <TriangleAlert className="mt-0.5 size-5 shrink-0" />
              <div className="flex flex-col gap-2 text-sm">
                <span className="font-semibold">{offTopic.message}</span>
                {s.can_resubmit && (
                  <Button asChild size="sm" variant="outline" className="self-start bg-card">
                    <Link to={`/student/assignments/${s.assignment_id}`}>Submit again</Link>
                  </Button>
                )}
              </div>
            </section>
          )}
          <StepsCard status={status} pipeline={pipeline} releaseAt={releaseAt} events={live.data?.events ?? []} isLatest={s.is_latest} latestId={s.latest_id ?? null} loading={!live.data && !live.error} error={live.error} />
        </div>

        <aside className="flex min-w-0 flex-col gap-4 empty:hidden">
          {/* Round 12D #18: an earlier submission says it once (in its progress card, with the link to the latest). */}
          {s.is_latest && (
            <section className="flex flex-col gap-2.5 rounded-xl border bg-card px-5 py-4">
              <h2 className="text-[15px] font-semibold">What happens next</h2>
              <NextStep s={s} />
            </section>
          )}
          <Activity events={live.data?.events ?? []} />
        </aside>
      </div>

      <div className="mt-6 flex max-w-[960px] flex-col gap-4">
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

/**
 * Round 11 #4: simple steps first (mapped from the real status: no percentage, no time estimate) with one
 * next-step line; the detailed pipeline is behind "View processing details".
 */
function StepsCard({ status, pipeline, releaseAt, events, isLatest, latestId, loading, error }: { status: string; pipeline: Pipeline; releaseAt: string | null; events: { id: number; stage: string; message: string; created_at: string }[]; isLatest: boolean; latestId: string | null; loading: boolean; error: Error | null }) {
  const running = pipeline.phase === 'running'
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [running])
  const start = pipeline.startedAt ? new Date(pipeline.startedAt).getTime() : null
  const end = running ? now : pipeline.lastAt ? new Date(pipeline.lastAt).getTime() : now
  const time = start ? elapsed(end - start) : null
  const n = pipeline.steps.length
  // Round 6 §5: the count is of steps actually finished (real states, no estimate).
  const completed = pipeline.steps.filter((x) => x.state === 'done').length
  const pill =
    pipeline.phase === 'replaced'
      ? `${REPLACED_TITLE} · ${completed} of ${n} steps done before it was replaced`
      : pipeline.phase === 'done'
      ? 'All steps done'
      : pipeline.phase === 'stopped'
        ? `Stopped · ${completed} of ${n} completed`
        : pipeline.phase === 'waiting'
          ? `${completed} of ${n} completed · waiting`
          : pipeline.releaseAt
            ? `${completed} of ${n} completed · results open on ${formatWhen(pipeline.releaseAt)}`
          : pipeline.phase === 'review'
            ? `${completed} of ${n} completed · with your faculty`
          : `${completed} of ${n} completed${time ? ` · ${time}` : ''}`
  const simple = simpleProgress(status, events, releaseAt, isLatest)
  const st = studentStatus({ status, is_latest: isLatest, release_at: releaseAt })
  return (
    <section className="rounded-xl border bg-card px-4 py-5 sm:px-7 sm:py-6" aria-live={isLatest ? 'polite' : undefined} data-testid="progress-card">
      <div className="mb-4">
        <h2 className="text-lg font-semibold">{isLatest ? 'Your progress' : REPLACED_TITLE}</h2>
        {/* On manual review the banner above already says it; the line is not repeated. */}
        {(!isLatest || !simple.manual) && <p className="text-[15px] text-[#34403A]">{simple.line}</p>}
        {!isLatest && latestId && (
          <Link to={`/student/submissions/${latestId}`} className="mt-1 inline-flex text-[13px] font-semibold text-primary hover:underline">
            View latest submission →
          </Link>
        )}
      </div>
      {isLatest && <SimpleSteps steps={simple.steps} />}
      {/* Round 12D #18: the notification is promised only where one is sent (the result's release). */}
      {isLatest && !loading && st.notifies && pipeline.phase !== 'done' && pipeline.phase !== 'stopped' && (
        // Round 6 §5: said once, plainly, where it can't be missed.
        <p className="mt-4 flex items-center gap-2 rounded-lg bg-status-neutral-bg px-3 py-2 text-[13px] font-medium text-status-neutral-fg">
          <Bell className="size-4 shrink-0" aria-hidden /> You can leave this page. We'll notify you when your result is released.
        </p>
      )}
      <details className="group mt-4 border-t pt-3">
        <summary className="w-fit cursor-pointer rounded text-[13px] font-medium text-link hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
          <span className="group-open:hidden">View processing details</span>
          <span className="hidden group-open:inline">Hide processing details</span>
        </summary>
        <div className="mt-4 flex flex-col gap-4">
          {!loading && <StatusBadge label={pill} tone="neutral" className="h-auto min-h-7 max-w-full self-start whitespace-normal px-3 py-1 text-[13px] leading-snug font-semibold tabular-nums" />}
          {loading ? (
            <div className="text-meta flex items-center gap-2">
              <Loader2 className="size-4 animate-spin" /> Loading the steps…
            </div>
          ) : (
            <PipelineTimeline steps={pipeline.steps} />
          )}
        </div>
      </details>
      <ResultHistory events={events} />
      {error && <p className="text-meta mt-3">Couldn't refresh the steps. Trying again in a few seconds.</p>}
    </section>
  )
}

function SimpleSteps({ steps }: { steps: SimpleStep[] }) {
  return (
    <ol className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:gap-x-5" aria-label="Progress">
      {steps.map((x) => {
        const Icon =
          x.state === 'done' ? CheckCircle2 : x.state === 'stopped' ? TriangleAlert : x.key === 'scheduled' ? CalendarClock : x.state === 'current' ? CircleDot : Circle
        return (
          <li key={x.key} className="flex min-w-0 items-start gap-2 text-sm" aria-current={x.state === 'current' ? 'step' : undefined}>
            <Icon
              aria-hidden
              className={cn(
                'mt-0.5 size-4 shrink-0',
                x.state === 'done' ? 'text-verified' : x.state === 'stopped' ? 'text-status-warning-fg' : x.state === 'current' ? 'text-primary' : 'text-muted-foreground/60',
              )}
            />
            <span className="flex min-w-0 flex-col">
              <span className={cn(x.state === 'current' || x.state === 'stopped' ? 'font-semibold' : x.state === 'upcoming' ? 'text-muted-foreground' : '')}>
                {x.label}
                <span className="sr-only"> · {x.state === 'done' ? 'done' : x.state === 'current' ? 'now' : x.state === 'stopped' ? 'stopped' : 'next'}</span>
              </span>
              {x.detail && <span className="text-meta">{x.detail}</span>}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

/** Round 5 P1-10: what happened after release: concerns, replies and re-releases, in order. */
const HISTORY: Record<string, (at: string, message: string) => string> = {
  released: (at) => `Released to you ${formatWhen(at)}`,
  concern_raised: (at, m) => `${forStudent(m)} · ${formatWhen(at)}`,
  concern_resolved: (at, m) => `${forStudent(m)} · ${formatWhen(at)}`,
  rereleased: (at) => `Marks updated by faculty ${formatWhen(at)}`,
}
function ResultHistory({ events }: { events: { id: number; stage: string; message: string; created_at: string }[] }) {
  const items = events.filter((e) => HISTORY[e.stage])
  if (!items.some((e) => e.stage !== 'released')) return null
  return (
    <div className="mt-5 border-t pt-4">
      <h3 className="mb-2 text-[13px] font-semibold">Result history</h3>
      <ol className="flex flex-col gap-1.5 text-sm">
        {items.map((e) => (
          <li key={e.id} className="flex gap-2">
            <span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-primary" />
            <span className="min-w-0 break-words">{HISTORY[e.stage](e.created_at, e.message)}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

function Activity({ events }: { events: { id: number; message: string; created_at: string }[] }) {
  if (events.length === 0) return null
  // The step-by-step log is one click away; the steps card above already says where the work is.
  return (
    <details className="group rounded-xl border bg-card px-5 py-4">
      <summary className="cursor-pointer text-[15px] font-semibold marker:text-muted-foreground">
        <span className="group-open:hidden">Show details</span>
        <span className="hidden group-open:inline">Hide details</span>
        <span className="text-meta font-normal"> · {events.length} {events.length === 1 ? 'step' : 'steps'} logged</span>
      </summary>
      <ol className="mt-2.5 font-mono text-xs leading-[1.9] text-[#34403A]">
        {events.map((e) => (
          <li key={e.id} className="flex gap-2">
            <span className="shrink-0 text-[#66726B] tabular-nums">{clock(e.created_at)}</span>
            <span className="min-w-0 break-words">{forStudent(plainWords(e.message))}</span>
          </li>
        ))}
      </ol>
    </details>
  )
}

function FileRow({ submissionId, file }: { submissionId: string; file: Receipt['files'][number] }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{file.name}</div>
        <div className="text-meta">{formatBytes(file.size)}</div>
      </div>
      <SubmissionFileLink submissionId={submissionId} index={file.index} className="text-[13px]" />
    </div>
  )
}


/** The next step comes from the status: released → the result; asked to resubmit → submit again; before the deadline → resubmit is possible. */
function NextStep({ s }: { s: Receipt }) {
  const p = 'leading-relaxed text-[#34403A]'
  if (s.result) {
    const close = s.result.concerns_close_at
    const open = close && reviewWindowOpen(close)
    return (
      <p className={p}>
        Result released ·{' '}
        <Link to={`/student/submissions/${s.id}`} className="font-semibold text-primary">
          View result →
        </Link>
        {close ? (open ? ` · You can ask for a review until ${formatWhen(close)}` : '') : ''}
        {close && !open && <span className="mt-1 block text-meta">{reviewClosedText(close)}</span>}
      </p>
    )
  }
  if (!s.is_latest)
    return (
      <>
        <p className={p}>{REPLACED_LINE}</p>
        {s.latest_id && (
          <Button asChild variant="outline" size="sm" className="self-start">
            <Link to={`/student/submissions/${s.latest_id}`}>View latest submission{s.latest_receipt ? ` #${s.latest_receipt}` : ''}</Link>
          </Button>
        )}
      </>
    )
  const st = studentStatus({ status: s.status, is_latest: true, release_at: s.release_at })
  const again = s.can_resubmit && (
    <Button asChild variant="outline" size="sm" className="self-start">
      <Link to={`/student/assignments/${s.assignment_id}`}>Submit again</Link>
    </Button>
  )
  return (
    <>
      {/* Round 11 #4: the progress card already says who has it and that we notify; only the new fact here. */}
      {/* Round 13 #18: the date is in the progress card already; here only what happens then. */}
      <p className={p}>{st.key === 'scheduled' ? 'Your marks and full feedback will appear on this page at that time.' : 'Your marks and full feedback open on this page once they are released.'}</p>
      <p className={p}>
        {s.resubmit_request
          ? `Your faculty asked you to submit again: ${s.resubmit_request.reason} It won't count as late.`
          : s.can_resubmit
            ? st.key === 'scheduled'
              ? `You can still submit again until ${formatWhen(s.deadline)}, but that cancels this reviewed result and your new submission is checked and reviewed from the start.`
              : `Spotted a mistake? You can resubmit until ${formatWhen(s.deadline)}. Only your latest submission is evaluated.`
            : 'The deadline has passed, so this is the submission that gets evaluated.'}
      </p>
      {again}
    </>
  )
}
