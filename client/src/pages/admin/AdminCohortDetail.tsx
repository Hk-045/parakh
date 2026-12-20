import { useMemo, useState } from 'react'
import { Link, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, Pencil, UserMinus, UserPlus } from 'lucide-react'
import { api } from '@/lib/api'
import { useApiMutation } from '@/lib/useApiMutation'
import { PROGRAM_LABEL, type AdminCohort, type Person } from '@/lib/types'
import PageHeader from '@/components/PageHeader'
import DataTable, { type Column } from '@/components/DataTable'
import EmptyState from '@/components/EmptyState'
import ConfirmDialog from '@/components/ConfirmDialog'
import { PageSkeleton } from '@/components/LoadingSkeleton'
import { formatDate } from '@/components/CohortTable'
import { Button } from '@/components/ui/button'
import CohortFormDialog from './CohortFormDialog'
import AddPeopleDialog from './AddPeopleDialog'

interface Detail {
  cohort: AdminCohort
  faculty: Person[]
  students: Person[]
}

export default function AdminCohortDetail() {
  const { id = '' } = useParams()
  const [editing, setEditing] = useState(false)
  const [adding, setAdding] = useState<null | 'student' | 'faculty'>(null)
  const [removing, setRemoving] = useState<Person | null>(null)
  // Round 5 P2-18: the dialog keeps the last name while it animates closed (no "Remove ?" flash).
  const [shown, setShown] = useState<Person | null>(null)
  if (removing && removing !== shown) setShown(removing)

  const q = useQuery({ queryKey: ['admin', 'cohort', id], queryFn: () => api<Detail>(`/admin/cohorts/${id}`) })

  const remove = useApiMutation({
    fn: (p: Person) => api(`/admin/cohorts/${id}/members/${p.id}`, { method: 'DELETE' }),
    success: 'Removed from cohort',
    invalidate: [['admin'], ['me']],
  })

  const existingIds = useMemo(() => new Set([...(q.data?.faculty ?? []), ...(q.data?.students ?? [])].map((p) => p.id)), [q.data])

  const columns: Column<Person>[] = [
    { key: 'name', header: 'Name', sortValue: (p) => p.name, cell: (p) => <span className="font-medium">{p.name}</span> },
    { key: 'email', header: 'Email', sortValue: (p) => p.email, cell: (p) => <span className="text-muted-foreground">{p.email}</span>, hideOnMobile: true },
    {
      key: 'actions',
      header: '',
      align: 'right',
      cell: (p) => (
        <Button variant="ghost" size="sm" aria-label={`Remove ${p.name}`} onClick={() => setRemoving(p)}>
          <UserMinus className="size-4" /> Remove
        </Button>
      ),
    },
  ]

  if (q.isPending) return <PageSkeleton />
  if (q.isError)
    return (
      <EmptyState
        title="Couldn't load this cohort"
        description={q.error.message}
        action={
          <Button variant="outline" asChild>
            <Link to="/admin/cohorts">Back to cohorts</Link>
          </Button>
        }
      />
    )

  const { cohort, faculty, students } = q.data
  return (
    <>
      <Link to="/admin/cohorts" className="text-meta mb-2 inline-flex items-center gap-1 hover:text-foreground">
        <ChevronLeft className="size-4" /> Cohorts
      </Link>
      <PageHeader
        title={cohort.name}
        subtitle={`${cohort.domain} · ${PROGRAM_LABEL[cohort.program]} · Started ${formatDate(cohort.start_date)}`}
        actions={
          <>
            <Button variant="outline" onClick={() => setEditing(true)}>
              <Pencil className="size-4" /> Edit
            </Button>
            <Button onClick={() => setAdding('student')}>
              <UserPlus className="size-4" /> Add people
            </Button>
          </>
        }
      />

      <section className="space-y-6">
        <div>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-semibold">
              Faculty <span className="text-meta tabular-nums">({faculty.length})</span>
            </h2>
            <Button variant="link" size="sm" onClick={() => setAdding('faculty')}>
              Add faculty
            </Button>
          </div>
          <DataTable
            columns={columns}
            rows={faculty}
            rowKey={(p) => p.id}
            empty={
              <EmptyState
                title="No faculty yet"
                description="Assign at least one faculty member so they can create assignments for this cohort."
                action={<Button onClick={() => setAdding('faculty')}>Add faculty</Button>}
              />
            }
          />
        </div>
        <div>
          <h2 className="mb-2 font-semibold">
            Students <span className="text-meta tabular-nums">({students.length})</span>
          </h2>
          <DataTable
            columns={columns}
            rows={students}
            rowKey={(p) => p.id}
            searchText={(p) => `${p.name} ${p.email}`}
            searchPlaceholder="Search students"
            initialSort={{ key: 'name', dir: 'asc' }}
            empty={
              <EmptyState
                title="No students yet"
                description="Add students so they see this cohort's assignments."
                action={<Button onClick={() => setAdding('student')}>Add students</Button>}
              />
            }
          />
        </div>
      </section>

      <CohortFormDialog open={editing} onOpenChange={setEditing} cohort={cohort} />
      <AddPeopleDialog
        open={adding !== null}
        onOpenChange={(o) => !o && setAdding(null)}
        cohortId={cohort.id}
        cohortName={cohort.name}
        existingIds={existingIds}
        initialRole={adding ?? 'student'}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`Remove ${(removing ?? shown)?.name ?? ''}?`}
        description="They stay in Parakh and keep their past results. They just won't see this cohort's new assignments."
        confirmLabel="Remove"
        destructive
        onConfirm={() => remove.mutateAsync(removing!)}
      />
    </>
  )
}
