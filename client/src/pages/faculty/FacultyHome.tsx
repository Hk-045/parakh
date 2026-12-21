import { Link, useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ClipboardList, Plus } from 'lucide-react'
import { useAuth } from '@/auth/AuthProvider'
import { api } from '@/lib/api'
import { formatIst } from '@/lib/deadline'
import type { AssignmentListItem } from '@/lib/assignments'
import PageHeader from '@/components/PageHeader'
import CohortTable from '@/components/CohortTable'
import StatCard from '@/components/StatCard'
import EmptyState from '@/components/EmptyState'
import AssignmentTable from '@/components/AssignmentTable'
import { TableSkeleton } from '@/components/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import { cohortList, firstName, greeting } from '@/lib/greeting'
import { pctText, type Glance, weakText } from '@/lib/analytics'

// Late card, "Coming up" and "Recent activity" come back with their APIs. No placeholder numbers.
export default function FacultyHome() {
  const { me } = useAuth()
  const navigate = useNavigate()
  const { profile, cohorts } = me!
  const list = useQuery({ queryKey: ['faculty', 'assignments'], queryFn: () => api<AssignmentListItem[]>('/faculty/assignments') })

  // Active = drafts and published assignments that are still open, nearest deadline first.
  const active = (list.data ?? []).filter((a) => a.status === 'draft' || !a.deadline || new Date(a.deadline).getTime() > Date.now()).slice(0, 6)
  const waitingCount = (list.data ?? []).filter((a) => a.status === 'published').reduce((n, a) => n + (a.to_review ?? 0), 0)
  // One primary action per page: "Start reviewing" when work is waiting, otherwise "Create assignment".
  const create = (
    <Button variant={waitingCount ? 'outline' : 'default'} onClick={() => navigate('/faculty/assignments/new')}>
      <Plus className="size-4" /> Create assignment
    </Button>
  )

  return (
    <>
      <PageHeader title={`${greeting()}, ${firstName(profile.name)}`} subtitle={cohortList(cohorts.map((c) => c.name)) || 'No batches yet'} actions={create} />
      <div className="flex flex-col gap-6">
        {list.data && <ToReview rows={list.data} />}
        <CohortsAtAGlance />
        {list.isPending ? (
          <TableSkeleton rows={3} cols={5} />
        ) : list.isError ? (
          <EmptyState title="Couldn't load assignments" description={list.error.message} action={<Button variant="outline" onClick={() => list.refetch()}>Try again</Button>} />
        ) : (
          <AssignmentTable
            title="Active assignments"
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
        )}
        <CohortTable
          title="My batches"
          cohorts={cohorts}
          empty={<EmptyState title="No batches yet" description="Ask an admin to add you to a batch." />}
        />
      </div>
    </>
  )
}

/** "To review": AI drafts and manual reviews waiting in my cohorts, then one row per assignment (closed ones too), each with its own Review link. */
function ToReview({ rows }: { rows: AssignmentListItem[] }) {
  const waiting = rows
    .filter((a) => a.status === 'published' && (a.to_review ?? 0) > 0)
    .sort((x, y) => (y.needs_attention ?? 0) - (x.needs_attention ?? 0) || (y.to_review ?? 0) - (x.to_review ?? 0))
  const count = waiting.reduce((n, a) => n + (a.to_review ?? 0), 0)
  const attention = waiting.reduce((n, a) => n + (a.needs_attention ?? 0), 0)
  const first = waiting[0]
  // Round 7: reviewed work scheduled to release is done for now; said on its own line, not counted above.
  const scheduled = rows.filter((a) => a.status === 'published').reduce((n, a) => n + (a.scheduled ?? 0), 0)
  const scheduledAt = rows
    .map((a) => a.scheduled_at)
    .filter((x): x is string => !!x)
    .sort()[0]
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <section className="flex flex-col justify-between gap-4 rounded-xl border bg-card px-[18px] py-4 sm:col-span-2 sm:flex-row sm:items-center">
          <div className="flex flex-col gap-1">
            <span className="text-[13px] font-medium text-muted-foreground">To review</span>
            <span className="text-[26px] leading-8 font-semibold tabular-nums">{count}</span>
            <span className="text-meta">
              {count
                ? `${attention ? `${attention} need a closer look · ` : ''}${waiting.length} ${waiting.length === 1 ? 'assignment' : 'assignments'}`
                : 'Nothing is waiting for you'}
            </span>
            {scheduled > 0 && scheduledAt && (
              <span className="text-meta tabular-nums">
                {scheduled} scheduled to release {formatIst(scheduledAt)}
              </span>
            )}
          </div>
          {first && (
            <Button asChild size="lg" className="h-11 px-6 text-[15px]">
              <Link to={`/faculty/review/${first.id}`}>Start reviewing ({count})</Link>
            </Button>
          )}
        </section>
        <Concerns />
      </div>
      {waiting.length > 0 && (
        <section className="overflow-hidden rounded-xl border bg-card">
          <h2 className="border-b px-4 py-2.5 text-[13px] font-semibold">To review by assignment</h2>
          <ul className="divide-y">
            {waiting.map((a) => {
              const manual = a.manual_review ?? 0
              const closed = !!a.deadline && Date.parse(a.deadline) < Date.now()
              return (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2.5 text-sm">
                  <span className="min-w-0">
                    <span className="font-medium">{a.title}</span>
                    <span className="text-meta">
                      {' '}
                      · <span className="tabular-nums">{a.to_review}</span>
                      {manual ? ` (${manual} manual)` : ''}
                      {(a.needs_attention ?? 0) - manual > 0 ? ` · ${(a.needs_attention ?? 0) - manual} flagged or low` : ''}
                      {closed ? ' · closed' : ''}
                    </span>
                  </span>
                  <Link to={`/faculty/review/${a.id}`} className="text-[13px] font-semibold text-link hover:underline">
                    Review →
                  </Link>
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </div>
  )
}

/** "Student concerns": open count and how old the oldest is. Hidden until the API answers. */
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
      label="Student concerns"
      value={n}
      hint={n ? age : 'No open concerns'}
      to="/faculty/concerns"
      action={n ? 'Answer concerns' : undefined}
    />
  )
}

/** Each of my cohorts at a glance: average, at-risk count, two weakest rubric areas. Hidden until the API answers. */
function CohortsAtAGlance() {
  const q = useQuery({ queryKey: ['faculty', 'cohorts-glance'], queryFn: () => api<{ items: Glance[] }>('/faculty/cohorts-glance') })
  // Loading and errors are visible (a slow answer used to leave the card silently missing).
  if (q.isPending) return <TableSkeleton rows={2} cols={3} />
  if (q.isError)
    return <EmptyState title="Couldn't load your batches at a glance" description={q.error.message} action={<Button variant="outline" onClick={() => q.refetch()}>Try again</Button>} />
  if (!q.data.items.length) return null
  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-semibold">Batches at a glance</h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {q.data.items.map((c) => (
          <Link key={c.id} to={`/faculty/cohorts/${c.id}`} className="flex flex-col gap-2 rounded-xl border bg-card px-[18px] py-4 text-foreground no-underline transition-colors hover:border-link/50">
            <span className="flex items-baseline justify-between gap-2">
              <span className="font-semibold">{c.name}</span>
              <span className="text-meta">{c.students} students</span>
            </span>
            <span className="flex items-baseline gap-4">
              <span>
                <span className="text-[26px] leading-8 font-semibold tabular-nums">{pctText(c.average)}</span> <span className="text-meta">average</span>
              </span>
              <span>
                <span className="text-[26px] leading-8 font-semibold tabular-nums">{c.at_risk_count}</span> <span className="text-meta">at risk</span>
              </span>
            </span>
            <span className="text-meta">
              {c.weakest.length ? `Weakest: ${c.weakest.map(weakText).join(' · ')}` : c.released ? 'All areas look even' : 'No released results yet'}
            </span>
            <span className="mt-1 text-sm font-semibold text-primary">Open batch progress →</span>
          </Link>
        ))}
      </div>
    </section>
  )
}
