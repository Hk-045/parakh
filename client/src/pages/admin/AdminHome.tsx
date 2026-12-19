import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { api } from '@/lib/api'
import { useApiMutation } from '@/lib/useApiMutation'
import type { AdminCohort, Overview, ResetSummary } from '@/lib/types'
import PageHeader from '@/components/PageHeader'
import ConfirmDialog from '@/components/ConfirmDialog'
import EmptyState from '@/components/EmptyState'
import { TableSkeleton } from '@/components/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import CohortFormDialog from './CohortFormDialog'
import AdminCohortTable from './AdminCohortTable'

/** "4 cohorts · 5 faculty · 55 students", each number opens its list. */
function Counts({ o }: { o: Overview }) {
  const items = [
    { n: o.cohorts, label: 'cohorts', to: '/admin/cohorts' },
    { n: o.faculty, label: 'faculty', to: '/admin/users?role=faculty' },
    { n: o.students, label: 'students', to: '/admin/users?role=student' },
    { n: o.heads, label: o.heads === 1 ? 'head' : 'heads', to: '/admin/users?role=head' },
  ]
  return (
    <>
      {items.map((i, idx) => (
        <span key={i.label}>
          {idx > 0 && ' · '}
          <Link to={i.to} className="tabular-nums text-muted-foreground hover:text-foreground hover:underline">
            {i.n} {i.label}
          </Link>
        </span>
      ))}
      {o.students_without_cohort > 0 && <span className="text-status-warning-fg"> · {o.students_without_cohort} students not in any cohort</span>}
    </>
  )
}

export default function AdminHome() {
  const navigate = useNavigate()
  const [creating, setCreating] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)

  const overview = useQuery({ queryKey: ['admin', 'overview'], queryFn: () => api<Overview>('/admin/overview') })
  const cohorts = useQuery({ queryKey: ['admin', 'cohorts'], queryFn: () => api<AdminCohort[]>('/admin/cohorts') })

  const reset = useApiMutation({
    fn: () => api<ResetSummary>('/admin/reset-demo', { method: 'POST' }),
    success: (s) => `Demo data restored: ${s.cohorts} cohorts, ${s.students} students, ${s.story.submissions} submissions.`,
    invalidate: [['admin'], ['me']],
  })

  return (
    <>
      <PageHeader
        title="Overview"
        subtitle={overview.data ? <Counts o={overview.data} /> : overview.isError ? "Couldn't load the counts." : 'Loading counts…'}
        actions={
          <Button onClick={() => setCreating(true)}>
            <Plus className="size-4" /> New cohort
          </Button>
        }
      />

      <div className="flex flex-col gap-5">
        {cohorts.isPending ? (
          <TableSkeleton rows={4} cols={6} />
        ) : cohorts.isError ? (
          <EmptyState
            title="Couldn't load cohorts"
            description={cohorts.error.message}
            action={<Button variant="outline" onClick={() => cohorts.refetch()}>Try again</Button>}
          />
        ) : (
          <AdminCohortTable
            cohorts={cohorts.data}
            searchable
            onRowClick={(c) => navigate(`/admin/cohorts/${c.id}`)}
            empty={
              <EmptyState
                title="No cohorts yet"
                description="Create a cohort, then add faculty and students to it."
                action={<Button onClick={() => setCreating(true)}><Plus className="size-4" /> New cohort</Button>}
              />
            }
          />
        )}

        <section aria-labelledby="demo-data" className="flex max-w-xl flex-col gap-2.5 rounded-xl border bg-card px-5 py-[18px]">
          <h2 id="demo-data" className="text-[15px] font-semibold">
            Demo data
          </h2>
          <p className="text-meta">
            Restores demo cohorts, demo users and everything they created. Real users and real cohorts are never touched.
          </p>
          <Button
            variant="outline"
            className="self-start border-destructive text-destructive hover:bg-status-error-bg hover:text-destructive"
            onClick={() => setConfirmReset(true)}
            disabled={reset.isPending}
          >
            Reset demo data
          </Button>
          {reset.isSuccess && (
            <p className="text-sm text-status-success-fg" role="status">
              Demo data restored: {reset.data.cohorts} cohorts, {reset.data.students} students, {reset.data.story.submissions} submissions.
            </p>
          )}
        </section>
      </div>

      <CohortFormDialog open={creating} onOpenChange={setCreating} onSaved={(c) => navigate(`/admin/cohorts/${c.id}`)} />
      <ConfirmDialog
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title="Reset demo data?"
        description="Demo cohorts, demo users and everything they created go back to the starting state. Real users and their data are not touched."
        confirmLabel="Reset demo data"
        destructive
        busyText="Resetting demo data… this takes about a minute."
        onConfirm={() => reset.mutateAsync(undefined)}
      />
    </>
  )
}
