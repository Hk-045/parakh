import { useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { FileUp, Pencil, Plus, UserCheck, UserX } from 'lucide-react'
import { api } from '@/lib/api'
import { patchPerson, useAdminMutation } from '@/lib/adminMutation'
import type { FacultyPerson, PeopleBatch, StudentRow } from '@/lib/people'
import { dateText } from '@/lib/reports'
import PageHeader from '@/components/PageHeader'
import DataTable, { type Column } from '@/components/DataTable'
import EmptyState from '@/components/EmptyState'
import StatusBadge from '@/components/StatusBadge'
import ConfirmDialog from '@/components/ConfirmDialog'
import { TableSkeleton } from '@/components/LoadingSkeleton'
import { DomainFilter, LINK, NameList, Segmented } from '@/components/ReportBits'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import PersonDialog, { type EditablePerson } from './PersonDialog'
import ImportCsvDialog from './ImportCsvDialog'
import CohortFormDialog from './CohortFormDialog'

type Tab = 'students' | 'faculty' | 'batches'
const TABS: Tab[] = ['students', 'faculty', 'batches']

function BatchNames({ batches }: { batches: { id: string; name: string }[] }) {
  return <NameList names={batches.map((b) => b.name)} empty="No batch" what="batches" nowrap={false} />
}

/** Round 12 #17: one identity column, the name (a link) on top and the email under it. */
function Identity({ name, email, to }: { name: string; email: string; to: string }) {
  return (
    <span className="flex min-w-0 flex-col">
      <Link to={to} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>
        {name}
      </Link>
      <span className="text-meta [overflow-wrap:anywhere]">{email}</span>
    </span>
  )
}

type PersonStatus = 'active' | 'inactive' | 'all'
const PERSON_STATUS: { value: PersonStatus; label: string }[] = [
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
  { value: 'all', label: 'All' },
]
const statusOk = (inactive: boolean, s: PersonStatus) => s === 'all' || (s === 'inactive') === inactive

/** Round 12 #1: the row changes at once, the lists refetch, and the button stays busy until they are back. */
function useToggleActive() {
  return useAdminMutation({
    fn: ({ id, active }: { id: string; name: string; active: boolean }) => api(`/admin/people/${id}/${active ? 'reactivate' : 'deactivate'}`, { method: 'POST' }),
    patch: (qc, v) => patchPerson(qc, v.id, { inactive: !v.active }),
    alsoRefresh: [['demo-personas']],
    success: (_r, v) => `${v.name} ${v.active ? 'reactivated' : 'deactivated'}`,
  })
}

/** Round 10: People — Students · Faculty · Batches. Add, edit, deactivate (never delete), CSV import. */
export default function PeoplePage() {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const tab: Tab = (TABS as string[]).includes(params.get('tab') ?? '') ? (params.get('tab') as Tab) : 'students'
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<EditablePerson | null>(null)
  const [importing, setImporting] = useState(false)
  const [creatingBatch, setCreatingBatch] = useState(false)

  const setTab = (t: string) => {
    const next = new URLSearchParams()
    next.set('tab', t)
    setParams(next, { replace: true })
  }

  const action =
    tab === 'students' ? (
      <>
        <Button variant="outline" onClick={() => setImporting(true)}>
          <FileUp className="size-4" /> Import CSV
        </Button>
        <Button onClick={() => setAdding(true)}>
          <Plus className="size-4" /> Add student
        </Button>
      </>
    ) : tab === 'faculty' ? (
      <Button onClick={() => setAdding(true)}>
        <Plus className="size-4" /> Add faculty
      </Button>
    ) : (
      <Button onClick={() => setCreatingBatch(true)}>
        <Plus className="size-4" /> New batch
      </Button>
    )

  return (
    <>
      <PageHeader title="People" subtitle="Students, faculty and batches. Nobody is deleted: deactivate keeps their history." actions={action} />
      <Tabs value={tab} onValueChange={setTab} className="mb-4">
        <TabsList>
          <TabsTrigger value="students">Students</TabsTrigger>
          <TabsTrigger value="faculty">Faculty</TabsTrigger>
          <TabsTrigger value="batches">Batches</TabsTrigger>
        </TabsList>
      </Tabs>
      {tab === 'students' && <StudentsTab onAdd={() => setAdding(true)} onEdit={setEditing} />}
      {tab === 'faculty' && <FacultyTab onAdd={() => setAdding(true)} onEdit={setEditing} />}
      {tab === 'batches' && <BatchesTab onCreate={() => setCreatingBatch(true)} />}

      {tab !== 'batches' && (
        <PersonDialog
          open={adding || editing !== null}
          onOpenChange={(o) => {
            if (!o) {
              setAdding(false)
              setEditing(null)
            }
          }}
          role={tab === 'faculty' ? 'faculty' : 'student'}
          person={editing}
        />
      )}
      <ImportCsvDialog open={importing} onOpenChange={setImporting} />
      <CohortFormDialog open={creatingBatch} onOpenChange={setCreatingBatch} onSaved={(c) => navigate(`/admin/people/batches/${c.id}`)} />
    </>
  )
}

function StudentsTab({ onAdd, onEdit }: { onAdd: () => void; onEdit: (p: EditablePerson) => void }) {
  const [domain, setDomain] = useState('All')
  const [batch, setBatch] = useState('all')
  const [status, setStatus] = useState<PersonStatus>('active')
  const [confirm, setConfirm] = useState<StudentRow | null>(null)
  const toggle = useToggleActive()
  const q = useQuery({ queryKey: ['admin', 'people', 'students'], queryFn: () => api<{ items: StudentRow[] }>('/admin/people/students') })

  const batchOptions = useMemo(() => {
    const m = new Map<string, string>()
    for (const s of q.data?.items ?? []) for (const b of s.batches) if (domain === 'All' || b.domain === domain) m.set(b.id, b.name)
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]))
  }, [q.data, domain])

  const rows = useMemo(
    () =>
      (q.data?.items ?? []).filter(
        (s) =>
          statusOk(s.inactive, status) && (domain === 'All' || s.batches.some((b) => b.domain === domain)) && (batch === 'all' || s.batches.some((b) => b.id === batch)),
      ),
    [q.data, domain, batch, status],
  )

  const columns: Column<StudentRow>[] = [
    { key: 'name', header: 'Name', sortValue: (s) => s.name, className: 'min-w-[200px]', cell: (s) => <Identity name={s.name} email={s.email} to={`/admin/students/${s.id}`} /> },
    { key: 'batches', header: 'Batches', sortValue: (s) => s.batches.length, hideOnMobile: true, className: 'min-w-[180px] max-w-[300px]', cell: (s) => <BatchNames batches={s.batches} /> },
    { key: 'status', header: 'Status', sortValue: (s) => (s.inactive ? 1 : 0), cell: (s) => <StatusBadge status={s.inactive ? 'inactive' : 'active'} /> },
    {
      key: 'actions',
      header: '',
      align: 'right',
      cell: (s) => (
        <span className="inline-flex gap-1">
          <Button variant="ghost" size="sm" aria-label={`Edit ${s.name}`} onClick={() => onEdit(s)}>
            <Pencil className="size-4" />
            <span className="hidden lg:inline">Edit</span>
          </Button>
          {s.inactive ? (
            <Button variant="ghost" size="sm" aria-label={`Reactivate ${s.name}`} disabled={toggle.isPending} onClick={() => toggle.mutate({ id: s.id, name: s.name, active: true })}>
              <UserCheck className="size-4" />
              <span className="hidden lg:inline">Reactivate</span>
            </Button>
          ) : (
            <Button variant="ghost" size="sm" aria-label={`Deactivate ${s.name}`} disabled={toggle.isPending} onClick={() => setConfirm(s)}>
              <UserX className="size-4" />
              <span className="hidden lg:inline">Deactivate</span>
            </Button>
          )}
        </span>
      ),
    },
  ]

  if (q.isPending) return <TableSkeleton rows={8} cols={4} />
  if (q.isError)
    return <EmptyState title="Couldn't load students" description={q.error.message} action={<Button variant="outline" onClick={() => q.refetch()}>Try again</Button>} />

  return (
    <>
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(s) => s.id}
        searchText={(s) => `${s.name} ${s.email}`}
        searchPlaceholder="Search by name or email"
        initialSort={{ key: 'name', dir: 'asc' }}
        toolbar={
          <div className="flex flex-wrap items-center gap-2">
            <Segmented label="Status" value={status} options={PERSON_STATUS} onChange={setStatus} />
            <DomainFilter
              value={domain}
              onChange={(d) => {
                setDomain(d)
                setBatch('all')
              }}
            />
            <Select value={batch} onValueChange={setBatch}>
              <SelectTrigger aria-label="Filter by batch" className="h-8 w-52">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All batches</SelectItem>
                {batchOptions.map(([id, name]) => (
                  <SelectItem key={id} value={id}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        }
        empty={
          q.data.items.length === 0 ? (
            <EmptyState title="No students yet" description="Add a student, or import many at once from a CSV file." action={<Button onClick={onAdd}><Plus className="size-4" /> Add student</Button>} />
          ) : undefined
        }
      />
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`Deactivate ${confirm?.name ?? ''}?`}
        description="They are signed out and can't sign in. They won't get new assignments. Past submissions and results stay; you can reactivate them later."
        confirmLabel="Deactivate"
        destructive
        onConfirm={() => toggle.mutateAsync({ id: confirm!.id, name: confirm!.name, active: false })}
      />
    </>
  )
}

function FacultyTab({ onAdd, onEdit }: { onAdd: () => void; onEdit: (p: EditablePerson) => void }) {
  const [domain, setDomain] = useState('All')
  const [status, setStatus] = useState<PersonStatus>('active')
  const [confirm, setConfirm] = useState<FacultyPerson | null>(null)
  const toggle = useToggleActive()
  const q = useQuery({ queryKey: ['admin', 'people', 'faculty'], queryFn: () => api<{ items: FacultyPerson[] }>('/admin/people/faculty') })
  const rows = useMemo(
    () =>
      (q.data?.items ?? []).filter(
        (f) => statusOk(f.inactive, status) && (domain === 'All' || f.domains.includes(domain as never) || f.batches.some((b) => b.domain === domain)),
      ),
    [q.data, domain, status],
  )

  const columns: Column<FacultyPerson>[] = [
    { key: 'name', header: 'Name', sortValue: (f) => f.name, className: 'min-w-[200px]', cell: (f) => <Identity name={f.name} email={f.email} to={`/admin/faculty/${f.id}`} /> },
    {
      key: 'domains',
      header: 'Domains',
      hideOnMobile: true,
      cell: (f) => {
        const ds = f.domains.length ? f.domains : [...new Set(f.batches.map((b) => b.domain))]
        return ds.length ? (
          <span className="flex flex-wrap gap-1">
            {ds.map((d) => (
              <StatusBadge key={d} label={d} tone="neutral" />
            ))}
          </span>
        ) : (
          <span className="text-meta">–</span>
        )
      },
    },
    { key: 'batches', header: 'Batches', sortValue: (f) => f.batches.length, hideOnMobile: true, className: 'min-w-[180px] max-w-[300px]', cell: (f) => <BatchNames batches={f.batches} /> },
    { key: 'status', header: 'Status', sortValue: (f) => (f.inactive ? 1 : 0), cell: (f) => <StatusBadge status={f.inactive ? 'inactive' : 'active'} /> },
    {
      key: 'actions',
      header: '',
      align: 'right',
      cell: (f) => (
        <span className="inline-flex gap-1">
          <Button variant="ghost" size="sm" aria-label={`Edit ${f.name}`} onClick={() => onEdit(f)}>
            <Pencil className="size-4" />
            <span className="hidden lg:inline">Edit</span>
          </Button>
          {f.inactive ? (
            <Button variant="ghost" size="sm" aria-label={`Reactivate ${f.name}`} disabled={toggle.isPending} onClick={() => toggle.mutate({ id: f.id, name: f.name, active: true })}>
              <UserCheck className="size-4" />
              <span className="hidden lg:inline">Reactivate</span>
            </Button>
          ) : (
            <Button variant="ghost" size="sm" aria-label={`Deactivate ${f.name}`} disabled={toggle.isPending} onClick={() => setConfirm(f)}>
              <UserX className="size-4" />
              <span className="hidden lg:inline">Deactivate</span>
            </Button>
          )}
        </span>
      ),
    },
  ]

  if (q.isPending) return <TableSkeleton rows={6} cols={4} />
  if (q.isError)
    return <EmptyState title="Couldn't load faculty" description={q.error.message} action={<Button variant="outline" onClick={() => q.refetch()}>Try again</Button>} />

  return (
    <>
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(f) => f.id}
        searchText={(f) => `${f.name} ${f.email}`}
        searchPlaceholder="Search by name or email"
        initialSort={{ key: 'name', dir: 'asc' }}
        toolbar={
          <>
            <Segmented label="Status" value={status} options={PERSON_STATUS} onChange={setStatus} />
            <DomainFilter value={domain} onChange={setDomain} />
          </>
        }
        empty={
          q.data.items.length === 0 ? (
            <EmptyState title="No faculty yet" description="Add faculty and pick the batches they teach." action={<Button onClick={onAdd}><Plus className="size-4" /> Add faculty</Button>} />
          ) : undefined
        }
      />
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`Deactivate ${confirm?.name ?? ''}?`}
        description="They are signed out and can't sign in. Their assignments, reviews and reports stay; you can reactivate them later."
        confirmLabel="Deactivate"
        destructive
        onConfirm={() => toggle.mutateAsync({ id: confirm!.id, name: confirm!.name, active: false })}
      />
    </>
  )
}

function BatchesTab({ onCreate }: { onCreate: () => void }) {
  const navigate = useNavigate()
  const [domain, setDomain] = useState('All')
  const [status, setStatus] = useState<'active' | 'archived' | 'all'>('active')
  const q = useQuery({ queryKey: ['admin', 'people', 'batches'], queryFn: () => api<{ items: PeopleBatch[] }>('/admin/people/batches') })
  const rows = useMemo(
    () => (q.data?.items ?? []).filter((b) => (status === 'all' || (status === 'archived') === b.archived) && (domain === 'All' || b.domain === domain)),
    [q.data, domain, status],
  )

  const columns: Column<PeopleBatch>[] = [
    {
      key: 'name',
      header: 'Batch',
      sortValue: (b) => b.name,
      className: 'min-w-[220px] max-w-[320px]',
      cell: (b) => (
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-medium [text-wrap:balance]">{b.name}</span>
          {b.archived && <StatusBadge status="archived" />}
        </span>
      ),
    },
    { key: 'domain', header: 'Domain', sortValue: (b) => b.domain, cell: (b) => <StatusBadge label={b.domain} tone="neutral" /> },
    { key: 'start', header: 'Started', sortValue: (b) => b.start_date, hideOnMobile: true, cell: (b) => <span className="whitespace-nowrap tabular-nums">{dateText(b.start_date) ?? '–'}</span> },
    { key: 'students', header: 'Students', align: 'right', sortValue: (b) => b.students, cell: (b) => <span className="tabular-nums">{b.students}</span> },
    {
      key: 'faculty',
      header: 'Faculty',
      hideOnMobile: true,
      className: 'min-w-[150px]',
      cell: (b) => (b.faculty.length ? <NameList names={b.faculty.map((f) => f.name)} what="faculty" /> : <StatusBadge status="missing" label="No faculty" />),
    },
    {
      key: 'report',
      header: '',
      align: 'right',
      cell: (b) => (
        <Link to={`/admin/batches/${b.id}`} className={`text-sm whitespace-nowrap ${LINK}`} onClick={(e) => e.stopPropagation()}>
          View report
        </Link>
      ),
    },
  ]

  if (q.isPending) return <TableSkeleton rows={5} cols={5} />
  if (q.isError)
    return <EmptyState title="Couldn't load batches" description={q.error.message} action={<Button variant="outline" onClick={() => q.refetch()}>Try again</Button>} />

  return (
    <>
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(b) => b.id}
        onRowClick={(b) => navigate(`/admin/people/batches/${b.id}`)}
        searchText={(b) => b.name}
        searchPlaceholder="Search batches"
        toolbar={
          <>
            <Segmented
              label="Status"
              value={status}
              options={[
                { value: 'active', label: 'Active' },
                { value: 'archived', label: 'Archived' },
                { value: 'all', label: 'All' },
              ]}
              onChange={setStatus}
            />
            <DomainFilter value={domain} onChange={setDomain} />
          </>
        }
        empty={
          q.data.items.length === 0 ? (
            <EmptyState title="No batches yet" description="Create a batch, then add faculty and students to it." action={<Button onClick={onCreate}><Plus className="size-4" /> New batch</Button>} />
          ) : undefined
        }
      />
    </>
  )
}
