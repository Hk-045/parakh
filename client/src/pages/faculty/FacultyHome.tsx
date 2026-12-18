import { Link, useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ClipboardList, Plus } from 'lucide-react'
import { useAuth } from '@/auth/AuthProvider'
import { api } from '@/lib/api'
import type { AssignmentListItem } from '@/lib/assignments'
import PageHeader from '@/components/PageHeader'
import CohortTable from '@/components/CohortTable'
import StatCard from '@/components/StatCard'
import EmptyState from '@/components/EmptyState'
import AssignmentTable from '@/components/AssignmentTable'
import { TableSkeleton } from '@/components/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import { cohortList, firstName, greeting } from '@/lib/greeting'

// Late card, cohort "at a glance", "Coming up" and "Recent activity"
// come back with their APIs. No placeholder numbers.
export default function FacultyHome() {
  const { me } = useAuth()
  const navigate = useNavigate()
  const { profile, cohorts } = me!
  const list = useQuery({ queryKey: ['faculty', 'assignments'], queryFn: () => api<AssignmentListItem[]>('/faculty/assignments') })

  // Active = drafts and published assignments that are still open, nearest deadline first.
  const active = (list.data ?? []).filter((a) => a.status === 'draft' || !a.deadline || new Date(a.deadline).getTime() > Date.now()).slice(0, 6)
  const create = (
    <Button onClick={() => navigate('/faculty/assignments/new')}>
      <Plus className="size-4" /> Create assignment
    </Button>
  )

  return (
    <>
      <PageHeader title={`${greeting()}, ${firstName(profile.name)}`} subtitle={cohortList(cohorts.map((c) => c.name)) || 'No cohorts yet'} actions={create} />
      <div className="flex flex-col gap-6">
        {list.data && <ToReview rows={list.data} />}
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
          title="My cohorts"
          cohorts={cohorts}
          empty={<EmptyState title="No cohorts yet" description="Ask an admin to add you to a cohort." />}
        />
      </div>
    </>
  )
}

/** "To review": AI drafts and manual reviews waiting in my cohorts; opens the assignment with the most to look at first. */
function ToReview({ rows }: { rows: AssignmentListItem[] }) {
  const waiting = rows.filter((a) => a.status === 'published' && (a.to_review ?? 0) > 0)
  const count = waiting.reduce((n, a) => n + (a.to_review ?? 0), 0)
  const attention = waiting.reduce((n, a) => n + (a.needs_attention ?? 0), 0)
  const first = [...waiting].sort((x, y) => (y.needs_attention ?? 0) - (x.needs_attention ?? 0) || (y.to_review ?? 0) - (x.to_review ?? 0))[0]
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <StatCard
        label="To review"
        value={count}
        hint={count ? `${attention} flagged or low confidence · ${waiting.length} ${waiting.length === 1 ? 'assignment' : 'assignments'}` : 'Nothing is waiting for you'}
        to={first ? `/faculty/review/${first.id}` : undefined}
        action={first ? 'Start reviewing' : undefined}
      />
      <Concerns />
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
