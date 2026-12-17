import { useState, type ReactNode } from 'react'
import type { AdminCohort } from '@/lib/types'
import { DOMAINS, PROGRAM_LABEL } from '@/lib/types'
import DataTable, { type Column } from '@/components/DataTable'
import StatusBadge from '@/components/StatusBadge'
import { formatDate } from '@/components/CohortTable'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const columns: Column<AdminCohort>[] = [
  { key: 'name', header: 'Cohort', sortValue: (c) => c.name, cell: (c) => <span className="font-semibold">{c.name}</span> },
  { key: 'domain', header: 'Domain', sortValue: (c) => c.domain, cell: (c) => <StatusBadge label={c.domain} tone="neutral" /> },
  { key: 'program', header: 'Program', sortValue: (c) => c.program, cell: (c) => PROGRAM_LABEL[c.program], hideOnMobile: true },
  {
    key: 'faculty',
    header: 'Faculty',
    sortValue: (c) => c.faculty_names,
    cell: (c) => (c.faculty_names ? <span className="text-muted-foreground">{c.faculty_names}</span> : <StatusBadge status="missing" label="No faculty" />),
    hideOnMobile: true,
  },
  { key: 'students', header: 'Students', align: 'right', sortValue: (c) => c.student_count, cell: (c) => <span className="tabular-nums">{c.student_count}</span> },
  { key: 'start', header: 'Started', sortValue: (c) => c.start_date, cell: (c) => <span className="tabular-nums">{formatDate(c.start_date)}</span>, hideOnMobile: true },
  { key: 'manage', header: '', align: 'right', cell: () => <span className="font-semibold text-primary">Manage</span> },
]

export default function AdminCohortTable({
  cohorts,
  onRowClick,
  empty,
  searchable,
  title,
}: {
  cohorts: AdminCohort[]
  onRowClick: (c: AdminCohort) => void
  empty: ReactNode
  /** Search box plus domain and program filters */
  searchable?: boolean
  title?: string
}) {
  const [domain, setDomain] = useState('all')
  const [program, setProgram] = useState('all')
  const rows = cohorts.filter((c) => (domain === 'all' || c.domain === domain) && (program === 'all' || c.program === program))

  const filters = searchable ? (
    <>
      <Select value={domain} onValueChange={setDomain}>
        <SelectTrigger aria-label="Filter by domain" className="h-8 w-36">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">Domain: All</SelectItem>
          {DOMAINS.map((d) => (
            <SelectItem key={d} value={d}>
              {d}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select value={program} onValueChange={setProgram}>
        <SelectTrigger aria-label="Filter by program" className="h-8 w-36">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">Program: All</SelectItem>
          <SelectItem value="ioi">IOI</SelectItem>
          <SelectItem value="skills">Skills</SelectItem>
        </SelectContent>
      </Select>
    </>
  ) : undefined

  if (cohorts.length === 0) return <>{empty}</>
  return (
    <DataTable
      title={title}
      columns={columns}
      rows={rows}
      rowKey={(c) => c.id}
      onRowClick={onRowClick}
      searchText={searchable ? (c) => `${c.name} ${c.domain} ${c.faculty_names}` : undefined}
      searchPlaceholder="Search cohorts or faculty"
      toolbar={filters}
      initialSort={{ key: 'start', dir: 'asc' }}
    />
  )
}
