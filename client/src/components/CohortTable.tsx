import type { CohortSummary } from '@/auth/AuthProvider'
import DataTable, { type Column } from '@/components/DataTable'
import StatusBadge from '@/components/StatusBadge'

export const formatDate = (d: string | null) =>
  d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '–'

const columns: Column<CohortSummary>[] = [
  { key: 'name', header: 'Cohort', sortValue: (c) => c.name, cell: (c) => <span className="font-medium">{c.name}</span> },
  { key: 'domain', header: 'Domain', sortValue: (c) => c.domain, cell: (c) => <StatusBadge label={c.domain} tone="slate" /> },
  { key: 'program', header: 'Program', sortValue: (c) => c.program, cell: (c) => (c.program === 'ioi' ? 'IOI' : 'Skills'), hideOnMobile: true },
  { key: 'students', header: 'Students', align: 'right', sortValue: (c) => c.student_count, cell: (c) => <span className="tabular-nums">{c.student_count}</span> },
  { key: 'faculty', header: 'Faculty', align: 'right', sortValue: (c) => c.faculty_count, cell: (c) => <span className="tabular-nums">{c.faculty_count}</span>, hideOnMobile: true },
  { key: 'start', header: 'Started', sortValue: (c) => c.start_date, cell: (c) => <span className="tabular-nums">{formatDate(c.start_date)}</span>, hideOnMobile: true },
]

export default function CohortTable({
  cohorts,
  onRowClick,
  empty,
}: {
  cohorts: CohortSummary[]
  onRowClick?: (c: CohortSummary) => void
  empty?: React.ReactNode
}) {
  return (
    <DataTable
      columns={columns}
      rows={cohorts}
      rowKey={(c) => c.id}
      onRowClick={onRowClick}
      initialSort={{ key: 'start', dir: 'asc' }}
      empty={empty}
    />
  )
}
