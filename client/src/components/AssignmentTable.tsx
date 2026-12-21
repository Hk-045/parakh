import { useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import DataTable, { type Column } from '@/components/DataTable'
import StatusBadge from '@/components/StatusBadge'
import { NameList } from '@/components/ReportBits'
import BulkRelease from '@/pages/faculty/review/BulkRelease'
import { formatIst, relativeDeadline } from '@/lib/deadline'
import { TYPE_LABEL, assignmentStatus, type AssignmentListItem } from '@/lib/assignments'
import { cn } from '@/lib/utils'

/** Faculty assignment lists (Today's "Active assignments" and the Assignments page). */
type Filter = 'all' | 'draft' | 'open' | 'closed'
const FILTERS: [Filter, string][] = [
  ['all', 'All'],
  ['draft', 'Drafts'],
  ['open', 'Open'],
  ['closed', 'Closed'],
]
const isClosed = (a: AssignmentListItem) => a.status === 'published' && !!a.deadline && Date.parse(a.deadline) < Date.now()
const matches = (a: AssignmentListItem, f: Filter) =>
  f === 'all' || (f === 'draft' ? a.status === 'draft' : f === 'closed' ? isClosed(a) : a.status === 'published' && !isClosed(a))

const actionClass = 'inline-flex h-8 items-center rounded-md px-2.5 text-[13px] font-semibold whitespace-nowrap no-underline'

/**
 * Round 12B #10/#13: one action per row, from the row's state. Waiting reviews → "Review N" (N = the queue's
 * "To do": ready + needs a closer look). After the deadline, results ready to release → "Release N results",
 * which opens the same confirm as the review queue (nothing goes out without it). Drafts → "Continue editing".
 */
function RowAction({ a }: { a: AssignmentListItem }) {
  if (a.status === 'draft') {
    return (
      <Link
        to={`/faculty/assignments/${a.id}`}
        onClick={(e) => e.stopPropagation()}
        className={cn(actionClass, a.mine ? 'border border-primary text-primary hover:bg-primary/5' : 'text-link hover:underline')}
      >
        {a.mine ? 'Continue editing' : 'View draft'}
      </Link>
    )
  }
  const waiting = a.waiting ?? 0
  const release = isClosed(a) && (a.ready ?? 0) > 0
  return (
    // The release confirm is portaled, but React events still bubble here: keep them off the row's click.
    <span className="inline-flex flex-wrap items-center justify-end gap-2" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      {waiting > (release ? (a.ready ?? 0) : 0) && (
        <Link to={`/faculty/review/${a.id}`} className={cn(actionClass, 'bg-primary text-primary-foreground hover:bg-primary/90')}>
          Review {waiting}
        </Link>
      )}
      {release && <BulkRelease assignmentId={a.id} deadline={a.deadline} concernDays={a.concern_window_days} />}
      {!waiting && !release && (
        <Link to={`/faculty/assignments/${a.id}`} className={cn(actionClass, 'px-0 text-link hover:underline')}>
          View submissions
        </Link>
      )}
    </span>
  )
}

const columns: Column<AssignmentListItem>[] = [
  {
    key: 'title',
    header: 'Assignment',
    sortValue: (a) => a.title,
    className: 'min-w-[220px]',
    cell: (a) => (
      <div className="flex flex-col">
        <span className="font-semibold [text-wrap:pretty]">{a.title}</span>
        <span className="text-meta">
          {TYPE_LABEL[a.submission_type]}
          {a.total_marks ? ` · ${a.total_marks} marks` : ''}
        </span>
      </div>
    ),
  },
  {
    key: 'cohorts',
    header: 'Batch',
    sortValue: (a) => a.cohorts.map((c) => c.name).join(', '),
    className: 'max-w-[240px]',
    cell: (a) => <NameList names={a.cohorts.map((c) => c.name)} empty="–" what="batches" nowrap={false} />,
    hideOnMobile: true,
  },
  {
    key: 'submitted',
    header: 'Submitted',
    align: 'right',
    sortValue: (a) => (a.students ? a.submitted / a.students : -1),
    cell: (a) => <span className="whitespace-nowrap tabular-nums">{a.status === 'draft' ? '–' : `${a.submitted} / ${a.students}`}</span>,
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
    header: 'Deadline (IST)',
    sortValue: (a) => a.deadline ?? '',
    hideOnMobile: true,
    cell: (a) => {
      if (a.status === 'draft' || !a.deadline) return <span className="text-muted-foreground">Not published</span>
      const r = relativeDeadline(a.deadline, Date.now())
      return (
        <span className="flex flex-col whitespace-nowrap tabular-nums">
          {formatIst(a.deadline).replace(/ IST$/, '')}
          {/* The status column says Open or Closed; only an open deadline adds how far away it is. */}
          {!r.passed && r.days <= 7 && <span className="text-meta">{r.days === 0 ? 'Today' : r.days === 1 ? 'Tomorrow' : `In ${r.days} days`}</span>}
        </span>
      )
    },
  },
  {
    key: 'open',
    header: 'Action',
    align: 'right',
    cell: (a) => <RowAction a={a} />,
  },
]

export default function AssignmentTable({
  rows,
  title,
  headerAction,
  empty,
  searchable,
  filterable,
}: {
  rows: AssignmentListItem[]
  title?: string
  headerAction?: ReactNode
  empty: ReactNode
  searchable?: boolean
  /** All / Drafts / Open / Closed */
  filterable?: boolean
}) {
  const navigate = useNavigate()
  const [filter, setFilter] = useState<Filter>('all')
  const shown = useMemo(() => rows.filter((a) => matches(a, filter)), [rows, filter])
  const count = (f: Filter) => rows.filter((a) => matches(a, f)).length
  return (
    <DataTable
      title={title}
      headerAction={headerAction}
      columns={columns}
      rows={shown}
      rowKey={(a) => a.id}
      onRowClick={(a) => navigate(`/faculty/assignments/${a.id}`)}
      searchText={searchable ? (a) => `${a.title} ${a.submission_type} ${a.cohorts.map((c) => c.name).join(' ')}` : undefined}
      searchPlaceholder="Search assignments or batches"
      // The empty state is for "no assignments at all"; a filter with no matches keeps the table and offers to clear it.
      empty={rows.length === 0 ? empty : undefined}
      filtersActive={filter !== 'all'}
      onClearFilters={filterable ? () => setFilter('all') : undefined}
      toolbar={
        filterable ? (
          <div role="group" aria-label="Show" className="inline-flex rounded-lg border bg-background p-0.5">
            {FILTERS.map(([f, label]) => (
              <button
                key={f}
                type="button"
                aria-pressed={filter === f}
                onClick={() => setFilter(f)}
                className={cn(
                  'h-7 rounded-md px-2.5 text-[13px] font-medium text-muted-foreground tabular-nums hover:text-foreground',
                  filter === f && 'bg-card text-foreground shadow-sm',
                )}
              >
                {label} <span className="text-muted-foreground">{count(f)}</span>
              </button>
            ))}
          </div>
        ) : undefined
      }
    />
  )
}
