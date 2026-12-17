import type { ReactNode } from 'react'
import { useNavigate } from 'react-router'
import DataTable, { type Column } from '@/components/DataTable'
import StatusBadge from '@/components/StatusBadge'
import { TYPE_LABEL, assignmentStatus, formatDeadline, type AssignmentListItem } from '@/lib/assignments'

const columns: Column<AssignmentListItem>[] = [
  {
    key: 'title',
    header: 'Assignment',
    sortValue: (a) => a.title,
    cell: (a) => (
      <div className="flex flex-col">
        <span className="font-semibold">{a.title}</span>
        <span className="text-meta">
          {TYPE_LABEL[a.submission_type]}
          {a.total_marks ? ` · ${a.total_marks} marks` : ''}
        </span>
      </div>
    ),
  },
  {
    key: 'cohorts',
    header: 'Cohorts',
    sortValue: (a) => a.cohorts.map((c) => c.name).join(', '),
    cell: (a) => <span className="text-muted-foreground">{a.cohorts.length ? a.cohorts.map((c) => c.name).join(', ') : '–'}</span>,
    hideOnMobile: true,
  },
  {
    key: 'submitted',
    header: 'Submitted',
    align: 'right',
    sortValue: (a) => (a.students ? a.submitted / a.students : -1),
    cell: (a) => <span className="tabular-nums">{a.status === 'draft' ? '–' : `${a.submitted} / ${a.students}`}</span>,
  },
  {
    key: 'status',
    header: 'Status',
    sortValue: (a) => assignmentStatus(a).label,
    cell: (a) => {
      const s = assignmentStatus(a)
      return <StatusBadge label={s.label} tone={s.tone} />
    },
  },
  {
    key: 'deadline',
    header: 'Deadline',
    sortValue: (a) => a.deadline ?? '',
    cell: (a) => <span className="tabular-nums">{a.status === 'draft' ? 'Not published' : formatDeadline(a.deadline)}</span>,
    hideOnMobile: true,
  },
  {
    key: 'open',
    header: '',
    align: 'right',
    cell: (a) => <span className="font-semibold text-primary">{a.status === 'draft' && a.mine ? 'Continue' : 'Open'}</span>,
  },
]

export default function AssignmentTable({
  rows,
  title,
  headerAction,
  empty,
  searchable,
}: {
  rows: AssignmentListItem[]
  title?: string
  headerAction?: ReactNode
  empty: ReactNode
  searchable?: boolean
}) {
  const navigate = useNavigate()
  return (
    <DataTable
      title={title}
      headerAction={headerAction}
      columns={columns}
      rows={rows}
      rowKey={(a) => a.id}
      onRowClick={(a) => navigate(`/faculty/assignments/${a.id}`)}
      searchText={searchable ? (a) => `${a.title} ${a.submission_type} ${a.cohorts.map((c) => c.name).join(' ')}` : undefined}
      searchPlaceholder="Search assignments or cohorts"
      empty={empty}
    />
  )
}
