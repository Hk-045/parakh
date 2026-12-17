import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, CircleCheck, Download, ExternalLink, Loader2 } from 'lucide-react'
import { api } from '@/lib/api'
import { formatBytes } from '@/lib/assignments'
import { type Receipt } from '@/lib/student'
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
  const q = useQuery({ queryKey: ['student', 'submission', id], queryFn: () => api<Receipt>(`/student/submissions/${id}`) })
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
