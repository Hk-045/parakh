import { useNavigate, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { UserRound } from 'lucide-react'
import { api } from '@/lib/api'
import type { FacultyRow } from '@/lib/reports'
import { ratePct } from '@/lib/rate'
import PageHeader from '@/components/PageHeader'
import EmptyState from '@/components/EmptyState'
import DataTable, { type Column } from '@/components/DataTable'
import { TableSkeleton } from '@/components/LoadingSkeleton'
import { DomainFilter, HealthBadge, NameList, RateBar, SectionTitle } from '@/components/ReportBits'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'

const ORDER = { needs_attention: 0, on_track: 1, no_data: 2 } as const

/** Round 10: every active faculty member; a row opens their report. */
export default function FacultyPage() {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const domain = params.get('domain') ?? 'All'
  // Round 12 #7: the Overview's "Waiting for review" tile opens this list with ?waiting=1 (only faculty with reviews waiting, most first).
  const waitingOnly = params.get('waiting') === '1'
  const q = useQuery({ queryKey: ['admin', 'reports', 'faculty'], queryFn: () => api<{ rule: string; items: FacultyRow[] }>('/admin/reports/faculty') })
  const rows = (q.data?.items ?? []).filter((f) => (domain === 'All' || f.domains.includes(domain)) && (!waitingOnly || f.waiting > 0))
  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params)
    if (value === null) next.delete(key)
    else next.set(key, value)
    setParams(next, { replace: true })
  }

  const columns: Column<FacultyRow>[] = [
    {
      key: 'name',
      header: 'Faculty',
      sortValue: (r) => r.name,
      // Round 12 #13: ~160px, name on top and domains below; the name never breaks into "Prof. Neha / Rao".
      className: 'min-w-[160px] w-[180px]',
      cell: (r) => (
        <span className="flex min-w-0 flex-col">
          <span className="font-medium [text-wrap:balance]">{r.name}</span>
          <span className="text-meta">{r.domains.length ? r.domains.join(' · ') : 'No domain yet'}</span>
        </span>
      ),
    },
    {
      key: 'batches',
      header: 'Batches',
      hideOnMobile: true,
      sortValue: (r) => r.batches.length,
      className: 'min-w-[180px] max-w-[260px]',
      cell: (r) => <NameList names={r.batches.map((b) => b.name)} what="batches" nowrap={false} />,
    },
    {
      key: 'assignments',
      header: 'Assignments',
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
    {
      key: 'rate',
      header: 'Submitted',
      align: 'right',
      hideOnMobile: true,
      sortValue: (r) => r.submission_rate,
      cell: (r) => <RateBar pct={ratePct(r.submitted, r.expected)} title={r.expected ? `${r.submitted} of ${r.expected} submitted` : undefined} />,
    },
    { key: 'waiting', header: 'Waiting', align: 'right', sortValue: (r) => r.waiting, cell: (r) => <span className="tabular-nums" title="Waiting for review">{r.waiting}</span> },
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
            <>
              <DomainFilter value={domain} onChange={(v) => setParam('domain', v === 'All' ? null : v)} />
              <label className="inline-flex h-8 cursor-pointer items-center gap-2 rounded-lg border bg-card px-3 text-sm">
                <Checkbox className="border-muted-foreground/60" checked={waitingOnly} onCheckedChange={(c) => setParam('waiting', c ? '1' : null)} />
                Reviews waiting only
              </label>
            </>
          }
          key={waitingOnly ? 'waiting' : 'all'}
          initialSort={waitingOnly ? { key: 'waiting', dir: 'desc' } : { key: 'status', dir: 'asc' }}
          onRowClick={(r) => navigate(`/admin/faculty/${r.id}`)}
          empty={q.data.items.length ? undefined : <EmptyState icon={UserRound} title="No faculty yet" description="Add faculty in People, then assign them to batches." />}
        />
      )}
    </>
  )
}
