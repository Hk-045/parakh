import { useState } from 'react'
import { useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { api } from '@/lib/api'
import type { AdminCohort } from '@/lib/types'
import PageHeader from '@/components/PageHeader'
import EmptyState from '@/components/EmptyState'
import { TableSkeleton } from '@/components/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import CohortFormDialog from './CohortFormDialog'
import AdminCohortTable from './AdminCohortTable'

export default function AdminCohorts() {
  const navigate = useNavigate()
  const [creating, setCreating] = useState(false)
  const cohorts = useQuery({ queryKey: ['admin', 'cohorts'], queryFn: () => api<AdminCohort[]>('/admin/cohorts') })

  return (
    <>
      <PageHeader
        title="Batches"
        subtitle="Open a batch to add or remove faculty and students."
        actions={
          <Button onClick={() => setCreating(true)}>
            <Plus className="size-4" /> New batch
          </Button>
        }
      />
      {cohorts.isPending ? (
        <TableSkeleton rows={5} cols={5} />
      ) : cohorts.isError ? (
        <EmptyState title="Couldn't load batches" description={cohorts.error.message} action={<Button variant="outline" onClick={() => cohorts.refetch()}>Try again</Button>} />
      ) : (
        <AdminCohortTable
          cohorts={cohorts.data}
          searchable
          onRowClick={(c) => navigate(`/admin/cohorts/${c.id}`)}
          empty={
            <EmptyState
              title="No batches yet"
              description="Create a batch, then add faculty and students to it."
              action={<Button onClick={() => setCreating(true)}><Plus className="size-4" /> New batch</Button>}
            />
          }
        />
      )}
      <CohortFormDialog open={creating} onOpenChange={setCreating} onSaved={(c) => navigate(`/admin/cohorts/${c.id}`)} />
    </>
  )
}
