import { useMemo, useState } from 'react'
import { Link, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Archive, ArchiveRestore, BarChart3, ChevronLeft, Pencil, UserMinus, UserPlus } from 'lucide-react'
import { api } from '@/lib/api'
import { useAdminMutation } from '@/lib/adminMutation'
import { PROGRAM_LABEL, type AdminCohort, type Person } from '@/lib/types'
import PageHeader from '@/components/PageHeader'
import DataTable, { type Column } from '@/components/DataTable'
import EmptyState from '@/components/EmptyState'
import ConfirmDialog from '@/components/ConfirmDialog'
import { PageSkeleton } from '@/components/LoadingSkeleton'
import { formatDate } from '@/components/CohortTable'
import StatusBadge from '@/components/StatusBadge'
import { Button } from '@/components/ui/button'
import CohortFormDialog from './CohortFormDialog'
import AddPeopleDialog from './AddPeopleDialog'

interface Detail {
  cohort: AdminCohort & { archived_at: string | null }
  faculty: Person[]
  students: (Person & { enrolled_at?: string; inactive?: boolean })[]
}

/**
 * Round 10: People → Batches → one batch. Add or remove students (they leave with their history kept) and faculty,
 * edit, archive. The batch's numbers live in its report (View report), not here.
 */
export default function AdminCohortDetail() {
  const { id = '' } = useParams()
  const [editing, setEditing] = useState(false)
  const [adding, setAdding] = useState<null | 'student' | 'faculty'>(null)
  const [removing, setRemoving] = useState<Person | null>(null)
  const [archiving, setArchiving] = useState(false)
  // Round 5 P2-18: the dialog keeps the last name while it animates closed (no "Remove ?" flash).
  const [shown, setShown] = useState<Person | null>(null)
  if (removing && removing !== shown) setShown(removing)

  const q = useQuery({ queryKey: ['admin', 'cohort', id], queryFn: () => api<Detail>(`/admin/cohorts/${id}`) })

  // Round 12 #1: the person leaves the list (and the count) at once; the lists refetch before the dialog closes.
  const remove = useAdminMutation({
    fn: (p: Person) => api(`/admin/cohorts/${id}/members/${p.id}`, { method: 'DELETE' }),
    patch: (qc, p) =>
      qc.setQueryData<Detail>(['admin', 'cohort', id], (d) => (d ? { ...d, faculty: d.faculty.filter((x) => x.id !== p.id), students: d.students.filter((x) => x.id !== p.id) } : d)),
    alsoRefresh: [['me']],
    success: (_r, p) => `${p.name} removed from the batch`,
  })

  // Round 12 #10: say what happened ("Batch archived"), not "Saved".
  const archive = useAdminMutation({
    fn: (restore: boolean) => api(`/admin/cohorts/${id}/${restore ? 'restore' : 'archive'}`, { method: 'POST' }),
    patch: (qc, restore) =>
      qc.setQueryData<Detail>(['admin', 'cohort', id], (d) => (d ? { ...d, cohort: { ...d.cohort, archived_at: restore ? null : new Date().toISOString() } } : d)),
    alsoRefresh: [['me']],
    success: (_r, restore) => (restore ? 'Batch restored' : 'Batch archived'),
  })

  const existingIds = useMemo(() => new Set([...(q.data?.faculty ?? []), ...(q.data?.students ?? [])].map((p) => p.id)), [q.data])

  // Round 12 #10: an archived batch is read-only here (restore it first), like "Add people".
  const archived = !!q.data?.cohort.archived_at
  const removeColumn: Column<Person> = {
    key: 'actions',
    header: '',
    align: 'right',
    cell: (p) => (
      <Button
        variant="ghost"
        size="sm"
        aria-label={`Remove ${p.name}`}
        disabled={archived || remove.isPending}
        title={archived ? 'Restore the batch to change who is in it' : undefined}
        onClick={() => setRemoving(p)}
      >
        <UserMinus className="size-4" /> Remove
      </Button>
    ),
  }
  const columns: Column<Person>[] = [
    { key: 'name', header: 'Name', sortValue: (p) => p.name, cell: (p) => <span className="font-medium">{p.name}</span> },
    { key: 'email', header: 'Email', sortValue: (p) => p.email, cell: (p) => <span className="text-muted-foreground">{p.email}</span>, hideOnMobile: true },
    removeColumn,
  ]
  const studentColumns: Column<Detail['students'][number]>[] = [
    {
      key: 'name',
      header: 'Name',
      sortValue: (p) => p.name,
      cell: (p) => (
        <span className="flex flex-wrap items-center gap-2">
          <Link to={`/admin/students/${p.id}`} className="font-medium hover:underline">
            {p.name}
          </Link>
          {p.inactive && <StatusBadge status="inactive" />}
        </span>
      ),
    },
    { key: 'email', header: 'Email', sortValue: (p) => p.email, cell: (p) => <span className="text-muted-foreground">{p.email}</span>, hideOnMobile: true },
    { key: 'joined', header: 'Joined', sortValue: (p) => p.enrolled_at ?? '', hideOnMobile: true, cell: (p) => <span className="tabular-nums">{formatDate(p.enrolled_at ?? null)}</span> },
    removeColumn,
  ]

  if (q.isPending) return <PageSkeleton />
  if (q.isError)
    return (
      <EmptyState
        title="Couldn't load this batch"
        description={q.error.message}
        action={
          <Button variant="outline" asChild>
            <Link to="/admin/people?tab=batches">Back to batches</Link>
          </Button>
        }
      />
    )

  const { cohort, faculty, students } = q.data
  return (
    <>
      <Link to="/admin/people?tab=batches" className="text-meta mb-2 inline-flex items-center gap-1 hover:text-foreground">
        <ChevronLeft className="size-4" /> People · Batches
      </Link>
      <PageHeader
        title={cohort.name}
        subtitle={`${cohort.domain} · ${PROGRAM_LABEL[cohort.program]} · Started ${formatDate(cohort.start_date)}${cohort.archived_at ? ' · Archived' : ''}`}
        actions={
          <>
            <Button variant="ghost" asChild>
              <Link to={`/admin/batches/${cohort.id}`} aria-label="View report">
                <BarChart3 className="size-4" /> <span className="hidden sm:inline">View report</span>
              </Link>
            </Button>
            <Button variant="outline" onClick={() => setEditing(true)} aria-label="Edit batch">
              <Pencil className="size-4" /> <span className="hidden sm:inline">Edit</span>
            </Button>
            {cohort.archived_at ? (
              <Button variant="outline" disabled={archive.isPending} onClick={() => archive.mutate(true)} aria-label="Restore batch">
                <ArchiveRestore className="size-4" /> <span className="hidden sm:inline">Restore</span>
              </Button>
            ) : (
              <Button variant="outline" onClick={() => setArchiving(true)} aria-label="Archive batch">
                <Archive className="size-4" /> <span className="hidden sm:inline">Archive</span>
              </Button>
            )}
            <Button onClick={() => setAdding('student')} disabled={!!cohort.archived_at}>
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
            <Button variant="link" size="sm" disabled={archived} title={archived ? 'Restore the batch to add faculty' : undefined} onClick={() => setAdding('faculty')}>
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
                description="Assign at least one faculty member so they can create assignments for this batch."
                action={
                  <Button disabled={archived} onClick={() => setAdding('faculty')}>
                    Add faculty
                  </Button>
                }
              />
            }
          />
        </div>
        <div>
          <h2 className="mb-2 font-semibold">
            Students <span className="text-meta tabular-nums">({students.length})</span>
          </h2>
          <DataTable
            columns={studentColumns}
            rows={students}
            rowKey={(p) => p.id}
            searchText={(p) => `${p.name} ${p.email}`}
            searchPlaceholder="Search students"
            initialSort={{ key: 'name', dir: 'asc' }}
            empty={
              <EmptyState
                title="No students yet"
                description="Add students so they see this batch's assignments."
                action={
                  <Button disabled={archived} onClick={() => setAdding('student')}>
                    Add students
                  </Button>
                }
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
        description="They stay in Parakh and keep their past results. They won't see this batch's assignments from now on."
        confirmLabel="Remove"
        destructive
        onConfirm={() => remove.mutateAsync(removing!)}
      />
      <ConfirmDialog
        open={archiving}
        onOpenChange={setArchiving}
        title={`Archive ${cohort.name}?`}
        description="It leaves the lists and reports. Its students, assignments and results stay, and you can restore it any time."
        confirmLabel="Archive"
        onConfirm={() => archive.mutateAsync(false)}
      />
    </>
  )
}
