import { Link, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { formatWhen } from '@/lib/student'
import { LIST_TITLE, pctText, periodText, type AtRiskStudent, type ListKind, type ListRow } from '@/lib/head'
import PageHeader from '@/components/PageHeader'
import StatusBadge from '@/components/StatusBadge'
import EmptyState from '@/components/EmptyState'
import DataTable, { type Column } from '@/components/DataTable'
import { TableSkeleton } from '@/components/LoadingSkeleton'
import { Button } from '@/components/ui/button'
import { HeadFilters, useHeadFilters } from './HeadHome'

/** At-risk students in scope, with the reason. Every published assignment counts here, not just the date range. */
export function HeadAtRisk() {
  const f = useHeadFilters()
  const q = useQuery({ queryKey: ['head', 'at-risk', f.domain], queryFn: () => api<{ domains: string[]; items: AtRiskStudent[] }>(`/head/at-risk?domain=${encodeURIComponent(f.domain)}`) })
  const columns: Column<AtRiskStudent>[] = [
    { key: 'name', header: 'Student', sortValue: (r) => r.name, cell: (r) => (
        <Link to={`/head/cohorts/${r.cohort_id}?student=${r.student_id}&${f.qs}`} className="font-medium text-link hover:underline">
          {r.name}
        </Link>
      ) },
    { key: 'cohort', header: 'Cohort', sortValue: (r) => r.cohort_name, cell: (r) => <Link to={`/head/cohorts/${r.cohort_id}?${f.qs}`} className="text-link hover:underline">{r.cohort_name}</Link> },
    { key: 'missing', header: 'Missing', align: 'right', sortValue: (r) => r.missing, cell: (r) => <span className="tabular-nums">{r.missing}</span> },
    { key: 'avg', header: 'Last 3 results', align: 'right', sortValue: (r) => r.recent_avg, cell: (r) => <span className="tabular-nums">{pctText(r.recent_avg)}</span> },
    { key: 'reasons', header: 'Why', cell: (r) => <StatusBadge label={r.reasons.join(' · ')} tone="warning" /> },
  ]
  return (
    <>
      <PageHeader title="At-risk students" subtitle="2 or more missing, or a low average over the last 3 results · all assignments so far" actions={<HeadFilters domains={q.data?.domains ?? []} showDays={false} />} />
      {q.isPending ? (
        <TableSkeleton rows={5} cols={5} />
      ) : q.isError ? (
        <EmptyState title="Couldn't load at-risk students" description={q.error.message} action={<Button variant="outline" onClick={() => q.refetch()}>Try again</Button>} />
      ) : (
        <DataTable
          columns={columns}
          rows={q.data.items}
          rowKey={(r) => `${r.student_id}|${r.cohort_id}`}
          searchText={(r) => `${r.name} ${r.cohort_name}`}
          searchPlaceholder="Search students"
          empty={<EmptyState title="No student is at risk" description="Students show up here with 2 or more missing submissions, or a low average over their last 3 results." />}
        />
      )}
    </>
  )
}

/** Says what one row is, so the list reconciles with the card's number. */
function countingLine(k: ListKind, rows: ListRow[]) {
  if (k === 'assignments') {
    const unique = new Set(rows.map((r) => r.key.split('|')[0])).size
    return `Counting: one row per assignment × cohort (${rows.length}) · ${unique} unique ${unique === 1 ? 'assignment' : 'assignments'}`
  }
  if (k === 'concerns') return `Counting: one row per concern (${rows.length})`
  return `Counting: one row per student × assignment (${rows.length})`
}

/** The rows behind a KPI card, with the same filters. */
export function HeadList() {
  const { kind = 'submissions' } = useParams()
  const k = (kind in LIST_TITLE ? kind : 'submissions') as ListKind
  const f = useHeadFilters()
  const q = useQuery({ queryKey: ['head', 'list', k, f.domain, f.days], queryFn: () => api<{ items: ListRow[] }>(`/head/list?kind=${k}&${f.qs}`) })
  const columns: Column<ListRow>[] = [
    ...(k === 'assignments' ? [] : [{ key: 'student', header: 'Student', sortValue: (r: ListRow) => r.student ?? '', cell: (r: ListRow) => <span className="font-medium">{r.student}</span> }]),
    { key: 'assignment', header: 'Assignment', sortValue: (r) => r.assignment, cell: (r) => r.assignment },
    { key: 'cohort', header: 'Cohort', sortValue: (r) => r.cohort, cell: (r) => r.cohort, hideOnMobile: true },
    { key: 'status', header: 'Status', sortValue: (r) => r.status, cell: (r) => <StatusBadge status={r.status} /> },
    { key: 'detail', header: 'Detail', cell: (r) => <span className="text-muted-foreground">{r.detail}</span>, hideOnMobile: true },
    ...(k === 'released' ? [{ key: 'score', header: 'Score', align: 'right' as const, sortValue: (r: ListRow) => r.score, cell: (r: ListRow) => <span className="tabular-nums">{pctText(r.score)}</span> }] : []),
    { key: 'when', header: k === 'assignments' ? 'Deadline' : 'When', sortValue: (r) => r.when, cell: (r) => <span className="tabular-nums">{formatWhen(r.when)}</span> },
  ]
  return (
    <>
      <PageHeader
        title={LIST_TITLE[k]}
        subtitle={
          <span>
            <Link to={`/head?${f.qs}`} className="text-link hover:underline">
              ← Command center
            </Link>
            {/* Round 7 #11: the reporting period, with dates. */}
            <span className="tabular-nums"> · Reporting period: {periodText(f.days)}</span>
          </span>
        }
      />
      {q.isPending ? (
        <TableSkeleton rows={6} cols={5} />
      ) : q.isError ? (
        <EmptyState title="Couldn't load this list" description={q.error.message} action={<Button variant="outline" onClick={() => q.refetch()}>Try again</Button>} />
      ) : (
        <>
        <p className="mb-2 text-meta tabular-nums">{countingLine(k, q.data.items)}</p>
        <DataTable
          columns={columns}
          rows={q.data.items}
          rowKey={(r) => r.key}
          searchText={(r) => `${r.student ?? ''} ${r.assignment} ${r.cohort}`}
          initialSort={{ key: 'when', dir: 'desc' }}
          empty={<EmptyState title="Nothing here" description={`No rows for "${LIST_TITLE[k]}" in the last ${f.days} days. Try a longer date range.`} />}
        />
        </>
      )}
    </>
  )
}
