import type { ReactNode } from 'react'
import type { AdminCohort } from '@/lib/types'
import { PROGRAM_LABEL } from '@/lib/types'
import DataTable, { type Column } from '@/components/DataTable'
import StatusBadge from '@/components/StatusBadge'
import { formatDate } from '@/components/CohortTable'

const columns: Column<AdminCohort>[] = [
  { key: 'name', header: 'Cohort', sortValue: (c) => c.name, cell: (c) => <span className="font-medium">{c.name}</span> },
  { key: 'domain', header: 'Domain', sortValue: (c) => c.domain, cell: (c) => <StatusBadge label={c.domain} tone="slate" /> },
  { key: 'program', header: 'Program', sortValue: (c) => c.program, cell: (c) => PROGRAM_LABEL[c.program], hideOnMobile: true },
  {
    key: 'faculty',
    header: 'Faculty',
    sortValue: (c) => c.faculty_names,
    cell: (c) => (c.faculty_names ? <span className="text-slate-600">{c.faculty_names}</span> : <StatusBadge status="missing" label="No faculty" />),
    hideOnMobile: true,
  },
  { key: 'students', header: 'Students', align: 'right', sortValue: (c) => c.student_count, cell: (c) => <span className="tabular-nums">{c.student_count}</span> },
  { key: 'start', header: 'Started', sortValue: (c) => c.start_date, cell: (c) => <span className="tabular-nums">{formatDate(c.start_date)}</span>, hideOnMobile: true },
]

export default function AdminCohortTable({
  cohorts,
  onRowClick,
  empty,
  searchable,
}: {
  cohorts: AdminCohort[]
  onRowClick: (c: AdminCohort) => void
  empty: ReactNode
  searchable?: boolean
}) {
  return (
    <DataTable
      columns={columns}
      rows={cohorts}
      rowKey={(c) => c.id}
      onRowClick={onRowClick}
      searchText={searchable ? (c) => `${c.name} ${c.domain} ${c.faculty_names}` : undefined}
      searchPlaceholder="Search cohorts or faculty"
      initialSort={{ key: 'start', dir: 'asc' }}
      empty={empty}
    />
  )
}
