import { useNavigate, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { UserRound } from 'lucide-react'
import { api } from '@/lib/api'
import type { FacultyRow } from '@/lib/reports'
import PageHeader from '@/components/PageHeader'
import EmptyState from '@/components/EmptyState'
import DataTable, { type Column } from '@/components/DataTable'
import { TableSkeleton } from '@/components/LoadingSkeleton'
import { DomainFilter, HealthBadge, RateBar, SectionTitle } from '@/components/ReportBits'
import { Button } from '@/components/ui/button'

const ORDER = { needs_attention: 0, on_track: 1, no_data: 2 } as const

/** Round 10: every active faculty member; a row opens their report. */
export default function FacultyPage() {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const domain = params.get('domain') ?? 'All'
  const q = useQuery({ queryKey: ['admin', 'reports', 'faculty'], queryFn: () => api<{ rule: string; items: FacultyRow[] }>('/admin/reports/faculty') })
  const rows = (q.data?.items ?? []).filter((f) => domain === 'All' || f.domains.includes(domain))

  const columns: Column<FacultyRow>[] = [
    {
      key: 'name',
      header: 'Faculty',
      sortValue: (r) => r.name,
      cell: (r) => (
        <span className="flex min-w-0 flex-col">
          <span className="font-medium">{r.name}</span>
          <span className="text-meta">{r.domains.length ? r.domains.join(', ') : 'No domain yet'}</span>
        </span>
      ),
    },
    {
      key: 'batches',
      header: 'Batches',
      hideOnMobile: true,
      sortValue: (r) => r.batches.length,
      cell: (r) => (r.batches.length ? <span className="text-sm">{r.batches.map((b) => b.name).join(', ')}</span> : <span className="text-meta">None yet</span>),
    },
    {
      key: 'assignments',
      header: 'Assignments given',
      align: 'right',
      hideOnMobile: true,
      sortValue: (r) => r.assignments,
      cell: (r) => (
        <span className="tabular-nums">
          {r.assignments}
          {r.open_assignments ? <span className="text-meta"> · {r.open_assignments} open</span> : null}
        </span>
      ),
    },
    { key: 'rate', header: 'Submitted', align: 'right', hideOnMobile: true, sortValue: (r) => r.submission_rate, cell: (r) => <RateBar value={r.submission_rate} status={r.status} /> },
    { key: 'waiting', header: 'Waiting for review', align: 'right', sortValue: (r) => r.waiting, cell: (r) => <span className="tabular-nums">{r.waiting}</span> },
    { key: 'status', header: 'Status', sortValue: (r) => ORDER[r.status], cell: (r) => <HealthBadge status={r.status} reasons={r.reasons} /> },
  ]

  return (
    <>
      <PageHeader title="Faculty" subtitle="Reviews, results and submissions for each faculty member." />
      {q.isPending ? (
        <TableSkeleton rows={5} cols={5} />
      ) : q.isError ? (
        <EmptyState title="Couldn't load faculty" description={q.error.message} action={<Button variant="outline" onClick={() => q.refetch()}>Try again</Button>} />
      ) : (
        <DataTable
          title={<SectionTitle rule={q.data.rule}>All faculty</SectionTitle>}
          columns={columns}
          rows={rows}
          rowKey={(r) => r.id}
          searchText={(r) => r.name}
          searchPlaceholder="Search faculty"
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
          onRowClick={(r) => navigate(`/admin/faculty/${r.id}`)}
          empty={q.data.items.length ? undefined : <EmptyState icon={UserRound} title="No faculty yet" description="Add faculty in People, then assign them to batches." />}
        />
      )}
    </>
  )
}
