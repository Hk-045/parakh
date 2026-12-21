import { Link, useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { CheckCircle2, ClipboardList, Plus } from 'lucide-react'
import { useAuth, type CohortSummary } from '@/auth/AuthProvider'
import { api } from '@/lib/api'
import { formatIst } from '@/lib/deadline'
import type { AssignmentListItem } from '@/lib/assignments'
import PageHeader from '@/components/PageHeader'
import StatCard from '@/components/StatCard'
import EmptyState from '@/components/EmptyState'
import AssignmentTable from '@/components/AssignmentTable'
import StatusBadge from '@/components/StatusBadge'
import { TableSkeleton } from '@/components/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import { formatDate } from '@/components/CohortTable'
import { cohortList, firstName, greeting } from '@/lib/greeting'
import { pctText, type Glance, weakText } from '@/lib/analytics'
import { cn } from '@/lib/utils'

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * Faculty Today (Round 12B #12), top to bottom: what to do now (start reviewing, ready to release, needs a closer
 * look, student review requests), scheduled releases, each assignment's progress, then the batches. Every count
 * comes from the same per-assignment buckets as the review queue, so a submission is never counted twice.
 */
export default function FacultyHome() {
  const { me } = useAuth()
  const navigate = useNavigate()
  const { profile, cohorts } = me!
  const list = useQuery({ queryKey: ['faculty', 'assignments'], queryFn: () => api<AssignmentListItem[]>('/faculty/assignments') })

  // Active = drafts and published assignments that are still open, nearest deadline first.
  const active = (list.data ?? []).filter((a) => a.status === 'draft' || !a.deadline || new Date(a.deadline).getTime() > Date.now()).slice(0, 6)
  const waitingCount = (list.data ?? []).filter((a) => a.status === 'published').reduce((n, a) => n + (a.waiting ?? 0), 0)
  // One primary action per page: "Start with …" when work is waiting, otherwise "Create assignment".
  const create = (
    <Button variant={waitingCount ? 'outline' : 'default'} onClick={() => navigate('/faculty/assignments/new')}>
      <Plus className="size-4" /> Create assignment
    </Button>
  )

  return (
    <>
      <PageHeader title={`${greeting()}, ${firstName(profile.name)}`} subtitle={cohortList(cohorts.map((c) => c.name)) || 'No batches yet'} actions={create} />
      <div className="flex flex-col gap-6">
        {list.isPending ? (
          <TableSkeleton rows={2} cols={4} />
        ) : list.isError ? (
          <EmptyState title="Couldn't load your work" description={list.error.message} action={<Button variant="outline" onClick={() => list.refetch()}>Try again</Button>} />
        ) : (
          <>
            <NextActions rows={list.data} />
            <Scheduled rows={list.data} />
            <AssignmentTable
              title="Assignment progress"
              headerAction={
                <Link to="/faculty/assignments" className="font-medium text-link hover:underline">
                  View all
                </Link>
              }
              rows={active}
              empty={
                <EmptyState
                  icon={ClipboardList}
                  title="No active assignments"
                  description="Create one: describe it and the AI drafts the questions and rubric, or start from a template."
                  action={create}
                />
              }
            />
          </>
        )}
        <Batches cohorts={cohorts} />
      </div>
    </>
  )
}

/** a) What to do now. */
function NextActions({ rows }: { rows: AssignmentListItem[] }) {
  const published = rows.filter((a) => a.status === 'published')
  const waiting = published.filter((a) => (a.waiting ?? 0) > 0).sort((x, y) => (y.waiting ?? 0) - (x.waiting ?? 0))
  const total = waiting.reduce((n, a) => n + (a.waiting ?? 0), 0)
  const ready = published.reduce((n, a) => n + (a.ready ?? 0), 0)
  const closer = published.reduce((n, a) => n + (a.closer_look ?? 0), 0)
  // Each bucket card opens the queue of the assignment with the most of that kind, already filtered.
  const most = (k: 'ready' | 'closer_look') => [...published].sort((x, y) => (y[k] ?? 0) - (x[k] ?? 0))[0]
  const inHowMany = (k: 'ready' | 'closer_look') => published.filter((a) => (a[k] ?? 0) > 0).length
  const where = (k: 'ready' | 'closer_look', n: number) => {
    if (!n) return k === 'ready' ? 'Nothing to release right now' : 'Nothing flagged right now'
    const m = inHowMany(k)
    return m > 1 ? `Across ${plural(m, 'assignment')}` : most(k)!.title
  }
  const first = waiting[0]

  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col justify-between gap-4 rounded-xl border bg-card px-[18px] py-4 sm:flex-row sm:items-center" data-testid="start-reviewing">
        {first ? (
          <>
            <div className="flex min-w-0 flex-col gap-1">
              {/* Round 13.3: the total is "not released yet"; "waiting for review" means what it means in the admin reports. */}
              <span className="text-[13px] font-medium text-muted-foreground">Not released yet</span>
              <span className="text-[26px] leading-8 font-semibold tabular-nums">{total}</span>
              <span className="text-meta">
                {total === 1 ? 'submission' : 'submissions'} across {plural(waiting.length, 'assignment')}
              </span>
              <span className="text-meta tabular-nums" data-testid="waiting-split">
                {splitLine(waiting.reduce((n, a) => n + (a.waiting_review ?? 0), 0), waiting.reduce((n, a) => n + (a.reviewed_unreleased ?? 0), 0))}
              </span>
              {waiting.length === 1 && <Overdue days={first.overdue_days} />}
            </div>
            <Button asChild size="lg" className="h-auto min-h-11 max-w-full px-6 py-2 text-[15px] whitespace-normal">
              <Link to={`/faculty/review/${first.id}`}>
                Start with {first.title} · {first.waiting}
              </Link>
            </Button>
          </>
        ) : (
          // d) Nothing waiting: say so, and point at the rest of the work.
          <div className="flex items-center gap-3">
            <CheckCircle2 className="size-6 shrink-0 text-link" aria-hidden />
            <div className="flex flex-col">
              <span className="font-semibold">You're all caught up</span>
              <span className="text-meta">
                Nothing is waiting for review.{' '}
                <Link to="/faculty/assignments" className="font-medium text-link hover:underline">
                  See all assignments
                </Link>
              </span>
            </div>
          </div>
        )}
      </section>
      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard
          label="Ready to release"
          value={ready}
          hint={where('ready', ready)}
          to={ready ? `/faculty/review/${most('ready')!.id}?f=ready` : undefined}
          action={ready ? 'Review and release' : undefined}
        />
        <StatCard
          label="Needs a closer look"
          value={closer}
          hint={where('closer_look', closer)}
          to={closer ? `/faculty/review/${most('closer_look')!.id}?f=closer_look` : undefined}
          action={closer ? 'Check them one by one' : undefined}
        />
        <Concerns />
      </div>
      {waiting.length > 1 && (
        <section className="overflow-hidden rounded-xl border bg-card">
          <h2 className="border-b px-4 py-2.5 text-[13px] font-semibold">To review by assignment</h2>
          <ul className="divide-y">
            {waiting.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2.5 text-sm">
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span>
                  <span className="font-medium">{a.title}</span>
                  <span className="text-meta tabular-nums">
                    {' · '}
                    {a.waiting} not released yet: {splitLine(a.waiting_review ?? 0, a.reviewed_unreleased ?? 0)}
                  </span>
                  </span>
                  <Overdue days={a.overdue_days} />
                </span>
                <Link to={`/faculty/review/${a.id}`} className="text-[13px] font-semibold text-link hover:underline">
                  Review {a.waiting} →
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

/** Round 13.3: "9 waiting for review · 3 reviewed" (the same words as the admin reports). */
function splitLine(waitingReview: number, reviewed: number): string {
  const parts = [`${waitingReview} waiting for review`]
  if (reviewed) parts.push(`${reviewed} reviewed`)
  return parts.join(' · ')
}

/** Round 13 #16a: the admin's "Results overdue" chip, with the days, on the assignment it is about. */
function Overdue({ days }: { days?: number | null }) {
  if (days === null || days === undefined) return null
  const d = Math.max(1, Math.round(days))
  return (
    <StatusBadge
      status="results_overdue"
      label={`Results overdue · ${plural(d, 'day')}`}
      title={`Closed ${plural(d, 'day')} ago; some results are not released or scheduled yet.`}
      className="self-start"
    />
  )
}

/** b) Releases already set for later (not waiting for anyone). */
function Scheduled({ rows }: { rows: AssignmentListItem[] }) {
  const items = rows.filter((a) => a.status === 'published' && (a.scheduled ?? 0) > 0 && a.scheduled_at)
  if (!items.length) return null
  return (
    <section className="overflow-hidden rounded-xl border bg-card">
      <h2 className="border-b px-4 py-2.5 text-[13px] font-semibold">Scheduled releases</h2>
      <ul className="divide-y">
        {items.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2.5 text-sm">
            <span className="min-w-0">
              <span className="font-medium">{a.title}</span>
              <span className="text-meta tabular-nums">
                {' · '}
                {plural(a.scheduled!, 'result')} go{a.scheduled === 1 ? 'es' : ''} out {formatIst(a.scheduled_at!)}
              </span>
            </span>
            <Link to={`/faculty/assignments/${a.id}`} className="text-[13px] font-semibold text-link hover:underline">
              View submissions →
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** "Student review requests": open concerns and how old the oldest is. Hidden until the API answers. */
function Concerns() {
  const q = useQuery({
    queryKey: ['faculty', 'concerns', 'summary'],
    queryFn: () => api<{ open_count: number; oldest_open_at: string | null }>('/faculty/concerns/summary'),
    refetchInterval: 30_000,
  })
  if (!q.data) return null
  const n = q.data.open_count
  const days = q.data.oldest_open_at ? Math.floor((Date.now() - new Date(q.data.oldest_open_at).getTime()) / 86_400_000) : 0
  const age = days < 1 ? 'Oldest is from today' : `Oldest is ${days} ${days === 1 ? 'day' : 'days'} old`
  return (
    <StatCard
      label="Student review requests"
      value={n}
      hint={n ? age : 'No open requests'}
      to="/faculty/concerns"
      action={n ? 'Answer them' : undefined}
    />
  )
}

/**
 * c) My batches, once: what "My batches" listed (domain, program, faculty, students, start date) and what
 * "Batches at a glance" showed (average, at risk, weakest skills, link to progress), in one card per batch.
 */
function Batches({ cohorts }: { cohorts: CohortSummary[] }) {
  const q = useQuery({ queryKey: ['faculty', 'cohorts-glance'], queryFn: () => api<{ items: Glance[] }>('/faculty/cohorts-glance') })
  if (!cohorts.length) return <EmptyState title="No batches yet" description="Ask an admin to add you to a batch." />
  const glance = new Map((q.data?.items ?? []).map((g) => [g.id, g]))
  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-semibold">My batches</h2>
      {q.isError && (
        <p className="text-meta">
          Couldn't load batch results. {q.error.message}{' '}
          <button type="button" className="font-medium text-link hover:underline" onClick={() => q.refetch()}>
            Try again
          </button>
        </p>
      )}
      <div className={cn('grid gap-4', cohorts.length === 1 ? 'max-w-xl' : cohorts.length === 2 ? 'sm:grid-cols-2' : 'sm:grid-cols-2 lg:grid-cols-3')}>
        {cohorts.map((c) => {
          const g = glance.get(c.id)
          return (
            <Link
              key={c.id}
              to={`/faculty/cohorts/${c.id}`}
              className="flex flex-col gap-2 rounded-xl border bg-card px-[18px] py-4 text-foreground no-underline transition-colors hover:border-link/50"
            >
              <span className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                <span className="min-w-0 font-semibold [text-wrap:balance]">{c.name}</span>
                <span className="text-meta whitespace-nowrap tabular-nums">{plural(c.student_count, 'student')}</span>
              </span>
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta">
                <StatusBadge label={c.domain} tone="neutral" />
                <span>
                  {c.program === 'ioi' ? 'IOI' : 'Skills'}
                  {c.start_date && <span className="whitespace-nowrap"> · Started {formatDate(c.start_date)}</span>}
                </span>
              </span>
              {c.faculty_names && <span className="text-meta">Faculty: {c.faculty_names}</span>}
              {q.isPending ? (
                <span className="text-meta">Loading results…</span>
              ) : g ? (
                <>
                  <span className="flex flex-wrap items-baseline gap-x-4">
                    <span className="whitespace-nowrap">
                      <span className="text-[26px] leading-8 font-semibold tabular-nums">{pctText(g.average)}</span> <span className="text-meta">average</span>
                    </span>
                    <span className="whitespace-nowrap">
                      <span className="text-[26px] leading-8 font-semibold tabular-nums">{g.at_risk_count}</span> <span className="text-meta">at risk</span>
                    </span>
                  </span>
                  <span className="text-meta">
                    {g.weakest.length ? `Weakest: ${g.weakest.map(weakText).join(' · ')}` : g.released ? 'All areas look even' : 'No released results yet'}
                  </span>
                </>
              ) : null}
              <span className="mt-auto pt-1 text-sm font-semibold text-primary">Open batch progress →</span>
            </Link>
          )
        })}
      </div>
    </section>
  )
}
