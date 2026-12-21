import { useNavigate, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { GraduationCap } from 'lucide-react'
import { api } from '@/lib/api'
import type { BatchRow } from '@/lib/reports'
import { ratePct } from '@/lib/rate'
import PageHeader from '@/components/PageHeader'
import EmptyState from '@/components/EmptyState'
import DataTable, { type Column } from '@/components/DataTable'
import { TableSkeleton } from '@/components/LoadingSkeleton'
import { DomainFilter, HealthBadge, NameList, RateBar, SectionTitle } from '@/components/ReportBits'
import { Button } from '@/components/ui/button'

const ORDER = { needs_attention: 0, on_track: 1, no_data: 2 } as const

/** Round 10: every active batch at a glance; a row opens its report. */
export default function BatchesPage() {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const domain = params.get('domain') ?? 'All'
  const q = useQuery({ queryKey: ['admin', 'reports', 'batches'], queryFn: () => api<{ rule: string; items: BatchRow[] }>('/admin/reports/batches') })
  const rows = (q.data?.items ?? []).filter((b) => domain === 'All' || b.domain === domain)

  const columns: Column<BatchRow>[] = [
    {
      key: 'name',
      header: 'Batch',
      sortValue: (r) => r.name,
      // Round 12 #12: wide enough for a batch name on two balanced lines ("2026" never alone); the name is shown as typed.
      className: 'min-w-[220px] max-w-[320px]',
      cell: (r) => (
        <span className="flex min-w-0 flex-col">
          <span className="font-medium [text-wrap:balance]">{r.name}</span>
          <span className="text-meta">
            {r.domain} · {r.students} {r.students === 1 ? 'student' : 'students'}
          </span>
        </span>
      ),
    },
    { key: 'faculty', header: 'Faculty', hideOnMobile: true, className: 'min-w-[190px]', cell: (r) => <NameList names={r.faculty.map((f) => f.name)} what="faculty" /> },
    {
      key: 'assignments',
      header: 'Assignments',
      align: 'right',
      hideOnMobile: true,
      sortValue: (r) => r.closed_assignments + r.open_assignments,
      cell: (r) => (
        <span className="flex flex-col items-end text-sm tabular-nums">
          <span className="whitespace-nowrap">{r.closed_assignments} closed</span>
          {r.open_assignments > 0 && <span className="text-meta whitespace-nowrap">{r.open_assignments} open now</span>}
        </span>
      ),
    },
    {
      key: 'rate',
      header: 'Submitted',
      align: 'right',
      sortValue: (r) => r.submission_rate,
      cell: (r) => <RateBar pct={ratePct(r.submitted, r.expected)} title={r.expected ? `${r.submitted} of ${r.expected} submitted` : undefined} />,
    },
    { key: 'average', header: 'Average', align: 'right', hideOnMobile: true, sortValue: (r) => r.average, cell: (r) => <span className="tabular-nums">{r.average === null ? '–' : `${Math.round(r.average)}%`}</span> },
    { key: 'status', header: 'Status', sortValue: (r) => ORDER[r.status], cell: (r) => <HealthBadge status={r.status} reasons={r.reasons} /> },
  ]

  return (
    <>
      <PageHeader title="Batches" subtitle="How each batch is doing. Open one for the full report." />
      {q.isPending ? (
        <TableSkeleton rows={5} cols={5} />
      ) : q.isError ? (
        <EmptyState title="Couldn't load batches" description={q.error.message} action={<Button variant="outline" onClick={() => q.refetch()}>Try again</Button>} />
      ) : (
        <DataTable
          title={<SectionTitle rule={q.data.rule}>All batches</SectionTitle>}
          columns={columns}
          rows={rows}
          rowKey={(r) => r.id}
          searchText={(r) => r.name}
          searchPlaceholder="Search batches"
          toolbar={
            <DomainFilter
              value={domain}
              onChange={(v) => {
                const next = new URLSearchParams(params)
                if (v === 'All') next.delete('domain')
                else next.set('domain', v)
                setParams(next, { replace: true })
              }}
            />
          }
          initialSort={{ key: 'status', dir: 'asc' }}
          onRowClick={(r) => navigate(`/admin/batches/${r.id}`)}
          // Only when there are no batches at all; a domain with none keeps the filter on screen ("Nothing matches").
          empty={q.data.items.length ? undefined : <EmptyState icon={GraduationCap} title="No batches yet" description="Create a batch in People, then add faculty and students." />}
        />
      )}
    </>
  )
}
