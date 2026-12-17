import { useState } from 'react'
import { useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Plus, RotateCcw } from 'lucide-react'
import { api } from '@/lib/api'
import { useApiMutation } from '@/lib/useApiMutation'
import type { AdminCohort, Overview, ResetSummary } from '@/lib/types'
import PageHeader from '@/components/PageHeader'
import StatCard from '@/components/StatCard'
import ConfirmDialog from '@/components/ConfirmDialog'
import EmptyState from '@/components/EmptyState'
import { StatsSkeleton, TableSkeleton } from '@/components/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import CohortFormDialog from './CohortFormDialog'
import AdminCohortTable from './AdminCohortTable'

export default function AdminHome() {
  const navigate = useNavigate()
  const [creating, setCreating] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)

  const overview = useQuery({ queryKey: ['admin', 'overview'], queryFn: () => api<Overview>('/admin/overview') })
  const cohorts = useQuery({ queryKey: ['admin', 'cohorts'], queryFn: () => api<AdminCohort[]>('/admin/cohorts') })

  const reset = useApiMutation({
    fn: () => api<ResetSummary>('/admin/reset-demo', { method: 'POST' }),
    success: (s) => `Demo data reset in ${(s.ms / 1000).toFixed(1)}s`,
    invalidate: [['admin'], ['me']],
  })

  const o = overview.data
  return (
    <>
      <PageHeader
        title="Overview"
        subtitle="Cohorts, faculty and students across PW Skills and IOI."
        actions={
          <>
            <Button variant="outline" onClick={() => setConfirmReset(true)} disabled={reset.isPending}>
              <RotateCcw className="size-4" /> Reset demo data
            </Button>
            <Button onClick={() => setCreating(true)}>
              <Plus className="size-4" /> New cohort
            </Button>
          </>
        }
      />

      {overview.isPending ? (
        <StatsSkeleton />
      ) : overview.isError ? (
        <EmptyState title="Couldn't load the overview" description={overview.error.message} action={<Button variant="outline" onClick={() => overview.refetch()}>Try again</Button>} />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard label="Cohorts" value={o!.cohorts} to="/admin/cohorts" />
          <StatCard label="Faculty" value={o!.faculty} to="/admin/users?role=faculty" />
          <StatCard
            label="Students"
            value={o!.students}
            hint={o!.students_without_cohort > 0 ? `${o!.students_without_cohort} not in any cohort` : 'All in a cohort'}
            to="/admin/users?role=student"
          />
          <StatCard label="Heads" value={o!.heads} to="/admin/users?role=head" />
        </div>
      )}

      <h2 className="mt-8 mb-2 font-semibold">Cohorts</h2>
      {cohorts.isPending ? (
        <TableSkeleton rows={4} cols={5} />
      ) : cohorts.isError ? (
        <EmptyState title="Couldn't load cohorts" description={cohorts.error.message} action={<Button variant="outline" onClick={() => cohorts.refetch()}>Try again</Button>} />
      ) : (
        <AdminCohortTable
          cohorts={cohorts.data}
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

      <CohortFormDialog open={creating} onOpenChange={setCreating} onSaved={(c) => navigate(`/admin/cohorts/${c.id}`)} />
      <ConfirmDialog
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title="Reset demo data?"
        description="Demo cohorts, demo users and everything they created go back to the starting state. Real users and their data are not touched."
        confirmLabel="Reset demo data"
        destructive
        onConfirm={() => reset.mutateAsync(undefined)}
      />
    </>
  )
}
