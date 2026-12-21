import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ExternalLink, Loader2, MessageSquareWarning, Paperclip } from 'lucide-react'
import { api } from '@/lib/api'
import PageHeader from '@/components/PageHeader'
import StatusBadge from '@/components/StatusBadge'
import EmptyState from '@/components/EmptyState'
import { StillLoading } from '@/components/LoadingSkeleton'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { evidenceLabel, fmt, type Evidence } from './SubmissionPanel'
import { formatIstDate } from '@/lib/deadline'
import { finalTotal } from '@/lib/score'
import { clampMarks } from './review/MarkingPanel'

/** Evidence the review workspace can open (a place in the work); anything else stays plain text. */
const canOpen = (e: Evidence) => !!(e.file || e.question || e.sheet || e.page || e.sample)

interface ListItem {
  id: string
  status: 'open' | 'in_review' | 'resolved'
  created_at: string
  resolved_at: string | null
  criterion_name: string | null
  marks_changed: boolean
  preview: string
  submission_id: string
  student_name: string
  assignment_title: string
  cohort_name: string | null
}
interface Opinion {
  criterion_id: string
  decision: 'keep' | 'change'
  current_marks: number
  suggested_marks: number
  reason: string
  at: string
}
interface ConcernDetail {
  id: string
  status: ListItem['status']
  created_at: string
  message: string
  link_url: string | null
  attachment_name: string | null
  criterion_id: string | null
  criterion_name: string | null
  student_name: string
  cohort_name: string | null
  assignment_id: string
  assignment_title: string
  submission_id: string
  criteria: { criterion_id: string; name: string; marks: number; max_marks: number; ai_marks: number | null; reason: string; evidence: Evidence[]; faculty_note: string | null }[]
  total: number | null
  max_total: number | null
  penalty_pct: number
  total_after_penalty: number | null
  ai_second_opinion: Opinion | null
  faculty_reply: string | null
  marks_changed: boolean
  marks_before: number | null
  marks_after: number | null
  changed_criterion_id: string | null
  resolved_at: string | null
  resolved_by_name: string | null
}

function age(iso: string) {
  const h = (Date.now() - new Date(iso).getTime()) / 3_600_000
  if (h < 1) return 'just now'
  if (h < 24) return `${Math.floor(h)} h old`
  const d = Math.floor(h / 24)
  return `${d} ${d === 1 ? 'day' : 'days'} old`
}
const day = (iso: string) => formatIstDate(iso)
const STATUS: Record<ListItem['status'], { label: string; tone: 'warning' | 'neutral' | 'success' }> = {
  open: { label: 'Open', tone: 'warning' },
  in_review: { label: 'In review', tone: 'neutral' },
  resolved: { label: 'Resolved', tone: 'success' },
}

/** Student concerns: open first, oldest first (with age); the selected one on the right. /faculty/concerns[/:id] */
export default function ConcernsPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const list = useQuery({ queryKey: ['faculty', 'concerns', 'list'], queryFn: () => api<{ open_count: number; items: ListItem[] }>('/faculty/concerns'), refetchInterval: 30_000 })
  const selected = id ?? list.data?.items.find((c) => c.status !== 'resolved')?.id ?? null

  return (
    <>
      <PageHeader title="Concerns" subtitle={list.data ? `${list.data.open_count} open · students ask about a mark, you decide` : 'Loading…'} />
      {list.isPending ? (
        <div className="grid gap-4 lg:grid-cols-[340px_1fr]">
          <Skeleton className="h-80" />
          <Skeleton className="h-80" />
          <StillLoading className="col-span-full" />
        </div>
      ) : list.isError ? (
        <EmptyState title="Couldn't load concerns" description={list.error.message} action={<Button variant="outline" onClick={() => list.refetch()}>Try again</Button>} />
      ) : list.data.items.length === 0 ? (
        <EmptyState
          icon={MessageSquareWarning}
          title="No concerns yet"
          description="When a student questions a released mark, it appears here with their message and the original reason. You'll get a notification."
        />
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[340px_minmax(0,1fr)]">
          <ol className="overflow-hidden rounded-xl border bg-card" aria-label="Concerns">
            {list.data.items.map((c) => (
              <li key={c.id} className="border-t first:border-t-0">
                <button
                  type="button"
                  onClick={() => navigate(`/faculty/concerns/${c.id}`)}
                  aria-current={c.id === selected || undefined}
                  className={cn(
                    'flex w-full flex-col gap-1 border-l-[3px] border-l-transparent px-4 py-3 text-left hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset',
                    c.id === selected && 'border-l-primary bg-[#EEF5F0]',
                  )}
                >
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-semibold">{c.student_name}</span>
                    <span className="shrink-0 text-[12px] text-muted-foreground">{c.status === 'resolved' ? `resolved ${day(c.resolved_at!)}` : age(c.created_at)}</span>
                  </span>
                  <span className="line-clamp-2 text-[13px] text-muted-foreground" title={`${c.assignment_title} · ${c.criterion_name ?? 'Overall'}`}>
                    {c.assignment_title} · {c.criterion_name ?? 'Overall'}
                  </span>
                  <span className="flex flex-wrap gap-1">
                    <StatusBadge label={STATUS[c.status].label} tone={STATUS[c.status].tone} />
                    {c.status === 'resolved' && <StatusBadge label={c.marks_changed ? 'Marks changed' : 'Marks kept'} tone="neutral" />}
                  </span>
                </button>
              </li>
            ))}
          </ol>
          {selected ? <Detail key={selected} id={selected} /> : <EmptyState title="All concerns answered" description="Pick one on the left to see how it was resolved." />}
        </div>
      )}
    </>
  )
}

function Detail({ id }: { id: string }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['faculty', 'concerns', 'detail', id], queryFn: () => api<ConcernDetail>(`/faculty/concerns/${id}`) })
  const [opinionBusy, setOpinionBusy] = useState(false)
  const [action, setAction] = useState<'keep' | 'change'>('keep')
  const [criterion, setCriterion] = useState<string>('')
  const [marks, setMarks] = useState('')
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)
  const d = q.data

  const [starting, setStarting] = useState(false)

  useEffect(() => {
    if (d) setCriterion(d.criterion_id ?? d.criteria[0]?.criterion_id ?? '')
  }, [d])

  if (q.isPending)
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-96" />
        <StillLoading />
      </div>
    )
  if (q.isError) return <EmptyState title="Couldn't load this concern" description={q.error.message} action={<Button variant="outline" onClick={() => q.refetch()}>Try again</Button>} />
  const c = d!
  const shown = c.criterion_id ? c.criteria.filter((x) => x.criterion_id === c.criterion_id) : c.criteria
  const target = c.criteria.find((x) => x.criterion_id === criterion)
  const resolved = c.status === 'resolved'
  // Round 12B #16: the new total, live, with the late penalty (the server's own formula).
  const typed = marks.trim() === '' ? NaN : Number(marks)
  const proposed = action === 'change' && target && !Number.isNaN(typed) ? clampMarks(typed, target.max_marks) : null
  const now = finalTotal(c.criteria.map((x) => x.marks), c.penalty_pct)
  const next = proposed === null ? null : finalTotal(c.criteria.map((x) => (x.criterion_id === target!.criterion_id ? proposed : x.marks)), c.penalty_pct)
  const evidenceLink = (e: Evidence) => `/faculty/review/${c.assignment_id}?s=${c.submission_id}&ev=${encodeURIComponent(JSON.stringify(e))}`

  /** Audit P1-14: the status moves only when faculty say so (or reply). */
  async function startReview() {
    setStarting(true)
    try {
      await api(`/faculty/concerns/${id}/start`, { method: 'POST' })
      await q.refetch()
      void qc.invalidateQueries({ queryKey: ['faculty', 'concerns', 'list'] })
      void qc.invalidateQueries({ queryKey: ['faculty', 'concerns', 'summary'] })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't update the concern. Try again.")
    } finally {
      setStarting(false)
    }
  }

  async function secondOpinion() {
    setOpinionBusy(true)
    try {
      // Round 11 regression: the opinion is advice only; nothing is selected or filled in until the faculty chooses.
      await api<Opinion>(`/faculty/concerns/${id}/second-opinion`, { method: 'POST', body: JSON.stringify({ criterion_id: criterion }) })
      await q.refetch()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't get a second opinion. Try again.")
    } finally {
      setOpinionBusy(false)
    }
  }

  async function resolve() {
    if (busy) return
    if (reply.trim().length < 5) {
      toast.error('Write a short reply to the student.')
      return
    }
    if (action === 'change' && (marks.trim() === '' || Number.isNaN(Number(marks)))) {
      toast.error('Give the new marks.')
      return
    }
    setBusy(true)
    try {
      const r = await api<{ marks_changed: boolean; before?: number; after?: number }>(`/faculty/concerns/${id}/resolve`, {
        method: 'POST',
        body: JSON.stringify({ action, reply, ...(action === 'change' ? { marks: Number(marks), criterion_id: criterion } : {}) }),
      })
      toast.success(r.marks_changed ? `Concern resolved · marks ${r.before} → ${r.after}` : 'Concern resolved · marks kept')
      await Promise.all([q.refetch(), qc.invalidateQueries({ queryKey: ['faculty', 'concerns'] })])
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't resolve the concern. Try again.")
    } finally {
      setBusy(false)
    }
  }

  async function openAttachment() {
    try {
      const r = await api<{ url: string }>(`/faculty/concerns/${id}/attachment`)
      window.open(r.url, '_blank', 'noopener')
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <section className="flex flex-col gap-3 rounded-xl border bg-card px-5 py-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-base font-semibold">
              {c.student_name} · {c.criterion_name ?? 'Overall result'}
            </h2>
            <p className="text-meta">
              {c.assignment_title}
              {c.cohort_name ? ` · ${c.cohort_name}` : ''} · sent {day(c.created_at)} ({age(c.created_at)})
            </p>
          </div>
          <div className="flex items-center gap-2">
            {c.status === 'open' && (
              <Button variant="outline" size="sm" onClick={startReview} disabled={starting}>
                {starting && <Loader2 className="size-4 animate-spin" />} Start review
              </Button>
            )}
            <StatusBadge label={STATUS[c.status].label} tone={STATUS[c.status].tone} />
          </div>
        </div>
        <blockquote className="rounded-lg bg-muted px-4 py-3 leading-relaxed whitespace-pre-line">{c.message}</blockquote>
        {(c.link_url || c.attachment_name) && (
          <div className="flex flex-wrap gap-3 text-sm">
            {c.link_url && (
              <a href={c.link_url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-medium text-link">
                {c.link_url.length > 60 ? `${c.link_url.slice(0, 60)}…` : c.link_url} <ExternalLink className="size-3.5" />
              </a>
            )}
            {c.attachment_name && (
              <button type="button" onClick={openAttachment} className="inline-flex items-center gap-1 font-medium text-link hover:underline">
                <Paperclip className="size-3.5" /> {c.attachment_name}
              </button>
            )}
          </div>
        )}
        <Link to={`/faculty/review/${c.assignment_id}?s=${c.submission_id}`} className="self-start text-[13px] font-medium text-link hover:underline">
          Open in review workspace →
        </Link>
      </section>

      <section className="rounded-xl border bg-card" aria-label="What the student is asking about">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3">
          <h3 className="text-[15px] font-semibold">{c.criterion_id ? 'The mark in question' : 'The released marks'}</h3>
          {c.total_after_penalty !== null && (
            <span className="text-meta tabular-nums">
              Total {fmt(c.total_after_penalty)} / {fmt(c.max_total ?? 0)}
              {c.penalty_pct > 0 && ` (after ${c.penalty_pct}% late penalty)`}
            </span>
          )}
        </div>
        <ol>
          {shown.map((x) => (
            <li key={x.criterion_id} className="flex flex-col gap-1.5 border-t px-5 py-3 first:border-t-0">
              <div className="flex items-start justify-between gap-3">
                <span className="font-semibold">{x.name}</span>
                <span className="shrink-0 font-semibold tabular-nums">
                  {fmt(x.marks)} / {fmt(x.max_marks)}
                  {x.ai_marks !== null && x.ai_marks !== x.marks && <span className="ml-1 text-[12px] font-normal text-muted-foreground">(AI {fmt(x.ai_marks)})</span>}
                </span>
              </div>
              {x.faculty_note && <p className="text-[13px]"><span className="font-semibold">Faculty note:</span> {x.faculty_note}</p>}
              {x.reason && <p className="text-[13px] leading-relaxed text-[#34403A]">{x.reason}</p>}
              {x.evidence.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {x.evidence.map((e, i) =>
                    canOpen(e) ? (
                      <Link
                        key={i}
                        to={evidenceLink(e)}
                        title={e.quote ? `Open in the work: ${e.quote}` : 'Open in the work'}
                        className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-link underline-offset-2 hover:underline"
                      >
                        {evidenceLabel(e)}
                      </Link>
                    ) : (
                      <span key={i} title={e.quote} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                        {evidenceLabel(e)}
                      </span>
                    ),
                  )}
                </div>
              )}
            </li>
          ))}
        </ol>
      </section>

      {/* AI second opinion: on demand, advice for faculty only, never changes marks. A resolved concern shows it only if one was asked for. */}
      {(!resolved || c.ai_second_opinion) && (
      <section className="flex flex-col gap-2 rounded-xl border bg-card px-5 py-4" aria-label="AI second opinion">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[15px] font-semibold">AI second opinion</h3>
          {!resolved && (
            <Button variant="outline" size="sm" onClick={secondOpinion} disabled={opinionBusy || !criterion}>
              {opinionBusy && <Loader2 className="size-4 animate-spin" />}
              {c.ai_second_opinion ? 'Ask again' : 'Get AI second opinion'}
            </Button>
          )}
        </div>
        {c.ai_second_opinion ? (
          <div className="flex flex-col gap-1 rounded-lg bg-muted px-3 py-2.5 text-sm">
            <span className="font-semibold">
              {c.ai_second_opinion.decision === 'keep'
                ? `Keep ${fmt(c.ai_second_opinion.current_marks)}`
                : `Change ${fmt(c.ai_second_opinion.current_marks)} → ${fmt(c.ai_second_opinion.suggested_marks)}`}
              {!c.criterion_id && ` on ${c.criteria.find((x) => x.criterion_id === c.ai_second_opinion!.criterion_id)?.name ?? 'the skill'}`}
            </span>
            <span className="leading-relaxed">{c.ai_second_opinion.reason}</span>
            {c.ai_second_opinion.decision === 'change' && !resolved && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-1 self-start bg-card"
                onClick={() => {
                  setCriterion(c.ai_second_opinion!.criterion_id)
                  setAction('change')
                  setMarks(String(c.ai_second_opinion!.suggested_marks))
                }}
              >
                Use suggested marks
              </Button>
            )}
          </div>
        ) : (
          <p className="text-meta">The AI re-checks only this skill against the work, the code facts and the student's argument. It is advice: marks change only if you change them.</p>
        )}
        {!c.criterion_id && !resolved && (
          <label className="flex items-center gap-2 text-[13px]">
            Skill to re-check
            <select value={criterion} onChange={(e) => setCriterion(e.target.value)} className="h-8 rounded-md border bg-card px-2 text-[13px]">
              {c.criteria.map((x) => (
                <option key={x.criterion_id} value={x.criterion_id}>
                  {x.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </section>
      )}

      {resolved ? (
        <section className="flex flex-col gap-1.5 rounded-xl border bg-card px-5 py-4">
          <h3 className="text-[15px] font-semibold">
            Resolved{c.resolved_by_name ? ` by ${c.resolved_by_name}` : ''} on {day(c.resolved_at!)} ·{' '}
            {c.marks_changed ? `marks changed ${fmt(c.marks_before!)} → ${fmt(c.marks_after!)}` : 'marks kept'}
          </h3>
          <p className="leading-relaxed whitespace-pre-line">{c.faculty_reply}</p>
        </section>
      ) : (
        <section className="flex flex-col gap-3 rounded-xl border bg-card px-5 py-4" aria-label="Reply">
          <div className="inline-flex self-start rounded-lg bg-muted p-1" role="radiogroup" aria-label="Outcome">
            {(['keep', 'change'] as const).map((a) => (
              <button
                key={a}
                type="button"
                role="radio"
                aria-checked={action === a}
                onClick={() => setAction(a)}
                className={cn('rounded-md px-3 py-1.5 text-[13px] font-medium', action === a ? 'bg-card shadow-sm' : 'text-muted-foreground')}
              >
                {a === 'keep' ? 'Reply and keep marks' : 'Change marks'}
              </button>
            ))}
          </div>
          {action === 'change' && target && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {!c.criterion_id && (
                <select value={criterion} onChange={(e) => setCriterion(e.target.value)} aria-label="Skill" className="h-9 rounded-md border bg-card px-2 text-[13px]">
                  {c.criteria.map((x) => (
                    <option key={x.criterion_id} value={x.criterion_id}>
                      {x.name}
                    </option>
                  ))}
                </select>
              )}
              <span className="text-muted-foreground tabular-nums">{fmt(target.marks)} →</span>
              <input
                type="number"
                min={0}
                max={target.max_marks}
                step={0.5}
                value={marks}
                onChange={(e) => setMarks(e.target.value)}
                aria-label={`New marks for ${target.name}`}
                className="w-20 rounded-md border border-[#C9D3CB] px-2 py-1.5 text-center font-semibold tabular-nums focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              />
              <span className="text-muted-foreground tabular-nums">/ {fmt(target.max_marks)}</span>
            </div>
          )}
          {action === 'change' && target && (
            <p className="text-[13px] tabular-nums" data-testid="concern-new-total">
              <span className="text-muted-foreground">Total now</span> {fmt(c.total_after_penalty ?? now.after)} / {fmt(c.max_total ?? 0)}
              {next ? (
                <>
                  {' '}
                  <span className="text-muted-foreground">→ new total</span> <span className="font-semibold">{fmt(next.after)} / {fmt(c.max_total ?? 0)}</span>
                </>
              ) : (
                <span className="text-muted-foreground"> · type the new marks to see the new total</span>
              )}
              {c.penalty_pct > 0 && <span className="text-muted-foreground"> (after the {c.penalty_pct}% late penalty)</span>}
            </p>
          )}
          <label className="flex flex-col gap-1.5 text-[13px] font-semibold">
            Reply to {c.student_name}
            <Textarea rows={3} value={reply} maxLength={2000} onChange={(e) => setReply(e.target.value)} placeholder="Explain your decision. The student sees this on their result." className="font-normal" />
          </label>
          <Button className="self-start" onClick={resolve} disabled={busy}>
            {busy && <Loader2 className="size-4 animate-spin" />}
            {action === 'keep' ? 'Reply and keep marks' : 'Change marks and reply'}
          </Button>
        </section>
      )}
    </div>
  )
}
