import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Info } from 'lucide-react'
import { api } from '@/lib/api'
import { DAY_OPTIONS, pctText, periodText, scoreTone, shareText, type Accuracy, type CohortRow, type HeatCell, type Overview } from '@/lib/head'
import PageHeader from '@/components/PageHeader'
import StatCard from '@/components/StatCard'
import StatusBadge from '@/components/StatusBadge'
import EmptyState from '@/components/EmptyState'
import DataTable, { type Column } from '@/components/DataTable'
import { StillLoading } from '@/components/LoadingSkeleton'
import { Skeleton } from '@/components/ui/skeleton'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { summaryLines, type SummaryLine } from '@/lib/headSummary'

/** Filters live in the URL, so every drill-down keeps them. */
export function useHeadFilters() {
  const [params, setParams] = useSearchParams()
  const domain = params.get('domain') ?? 'all'
  const raw = Number(params.get('days'))
  const days = (DAY_OPTIONS as readonly number[]).includes(raw) ? raw : 30
  const set = (k: 'domain' | 'days', v: string) => {
    const next = new URLSearchParams(params)
    next.set(k, v)
    setParams(next, { replace: true })
  }
  const qs = `domain=${encodeURIComponent(domain)}&days=${days}`
  return { domain, days, set, qs }
}

export function HeadFilters({ domains, showDays = true }: { domains: string[]; showDays?: boolean }) {
  const f = useHeadFilters()
  return (
    <div className="flex flex-wrap items-center gap-2">
      {domains.length > 1 && (
        <Select value={f.domain} onValueChange={(v) => f.set('domain', v)}>
          <SelectTrigger aria-label="Filter by domain" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Domain: All</SelectItem>
            {domains.map((d) => (
              <SelectItem key={d} value={d}>
                Domain: {d}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {showDays && (
        <Select value={String(f.days)} onValueChange={(v) => f.set('days', v)}>
          <SelectTrigger aria-label="Date range" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {DAY_OPTIONS.map((d) => (
              <SelectItem key={d} value={String(d)}>
                Last {d} days
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  )
}

/** "↓ 4.4 pts": only when the server sent a trend (it does only when the previous period had data). The period is in the tooltip. */
function Trend({ value, unit, days }: { value: number | undefined; unit: string; days: number }) {
  if (value === undefined) return null
  // Round 6 §6: one wording on every card: "<change> vs previous N days".
  if (value === 0) return <span className="whitespace-nowrap">no change vs previous {days} days</span>
  const Icon = value > 0 ? ArrowUp : ArrowDown
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1">
      <span className="inline-flex items-center gap-0.5 whitespace-nowrap font-medium text-foreground">
        <Icon className="size-3.5" aria-hidden />
        <span className="sr-only">{value > 0 ? 'Up' : 'Down'}</span>
        {Math.abs(value)}
        {unit}
      </span>
      <span className="whitespace-nowrap">vs previous {days} days</span>
    </span>
  )
}

export default function HeadHome() {
  const f = useHeadFilters()
  const q = useQuery({ queryKey: ['head', 'overview', f.domain, f.days], queryFn: () => api<Overview>(`/head/overview?${f.qs}`) })
  const d = q.data
  const scopeText = d ? (d.scope.kind === 'org' ? (f.domain === 'all' ? 'All domains' : `${f.domain} domain`) : `${d.scope.domain} domain`) : 'Loading…'

  return (
    <>
      <PageHeader
        title="Command center"
        subtitle={`${scopeText} · ${periodText(f.days)} · read-only${d?.scope.is_demo ? ' · demo data' : ''}`}
        actions={<HeadFilters domains={d?.scope.kind === 'org' ? d.scope.domains : []} />}
      />
      {q.isPending ? (
        <div className="flex flex-col gap-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-24" />
            ))}
          </div>
          <Skeleton className="h-64" />
          <StillLoading />
        </div>
      ) : q.isError ? (
        <EmptyState title="Couldn't load the command center" description={q.error.message} action={<Button variant="outline" onClick={() => q.refetch()}>Try again</Button>} />
      ) : (
        <Body d={d!} days={f.days} qs={f.qs} />
      )}
    </>
  )
}

function Body({ d, days, qs }: { d: Overview; days: number; qs: string }) {
  const k = d.kpis
  const list = (kind: string) => `/head/list/${kind}?${qs}`
  return (
    <div className="flex flex-col gap-5">
      {k.assignments === 0 && (
        <p className="rounded-lg border bg-card px-4 py-3 text-sm">
          No assignments were published in the last {days} days in this scope. Try a longer date range.
        </p>
      )}
      <SummaryCard d={d} pendingTo={list('pending')} />
      {/* Round 7 #11: the period the KPI cards below cover, said plainly. */}
      <p className="-mb-2 text-[13px] font-medium text-muted-foreground">
        Reporting period: <span className="text-foreground tabular-nums">{periodText(days)}</span>
      </p>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
        <StatCard label="Assignments" definition="Assignments published to cohorts in scope in this period." value={k.assignments} trend={<Trend value={d.trends.assignments} unit="" days={days} />} hint={`in ${days} days`} to={list('assignments')} />
        {/* The trend is in points of the submission rate, so the card leads with the rate. */}
        <StatCard
          label="Submitted"
          definition="Share of due submissions that came in, across cohorts in scope."
          value={k.submission_rate === null ? k.submissions : pctText(k.submission_rate)}
          trend={k.submission_rate === null ? undefined : <Trend value={d.trends.submission_rate} unit=" pts" days={days} />}
          hint={k.submission_rate === null ? `${k.submissions} submissions · no deadline yet` : `of ${k.expected_due} due`}
          to={list('submissions')}
        />
        <StatCard
          label="Pending review" definition="Submissions with an AI draft or a review that is not released yet."
          value={k.pending_review}
          hint={
            [k.reviewed_not_released ? `${k.reviewed_not_released} reviewed, not released` : '', k.scheduled_release ? `${k.scheduled_release} release after deadline` : '']
              .filter(Boolean)
              .join(' · ') || (k.pending_review ? 'With faculty now' : 'Nothing waiting')
          }
          to={list('pending')}
        />
        <StatCard
          label="Late or missing" definition="Submitted after the deadline, or not submitted by a passed deadline."
          value={k.late_or_missing}
          trend={<Trend value={d.trends.late_or_missing} unit="" days={days} />}
          hint={<>{k.late} late · {k.missing} missing</>}
          to={list('late_missing')}
        />
        <StatCard
          label="Average score" definition="Mean final score of released results, as a share of total marks."
          value={pctText(k.average)}
          trend={<Trend value={d.trends.average} unit=" pts" days={days} />}
          hint={<>{k.released ? `${k.released} results` : 'No results yet'}</>}
          to={list('released')}
        />
        <StatCard
          label="Concerns" definition="Concerns students raised on released results."
          value={k.concerns_total}
          trend={<Trend value={d.trends.concerns_total} unit="" days={days} />}
          hint={<>{k.concerns_open} open</>}
          to={list('concerns')}
        />
      </div>

      <div id="cohorts" className="scroll-mt-4">
        <CohortsTable rows={d.cohorts} rule={d.status_rule} qs={qs} />
      </div>

      {/* The heatmap gets the full width so all seven categories fit at 1366px.
          minmax(0, …): long names truncate inside the cards instead of widening the page */}
      <Heatmap d={d} />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Distribution d={d.distribution} />
        <AtRiskCard d={d} qs={qs} />
      </div>
      <AccuracyCard a={d.accuracy} days={days} data={d.scope.data} />
    </div>
  )
}

function CohortsTable({ rows, rule, qs }: { rows: CohortRow[]; rule: string; qs: string }) {
  const navigate = useNavigate()
  const columns: Column<CohortRow>[] = [
    {
      key: 'name',
      header: 'Cohort',
      sortValue: (r) => r.name,
      cell: (r) => (
        <span className="flex flex-col">
          <span className="font-medium">{r.name}</span>
          <span className="text-meta">
            {r.domain} · {r.students} students
          </span>
        </span>
      ),
    },
    { key: 'faculty', header: 'Faculty', hideOnMobile: true, cell: (r) => r.faculty ?? '–' },
    {
      key: 'rate',
      header: 'Submission rate',
      align: 'right',
      sortValue: (r) => r.submission_rate,
      // Round 6 §6: a plain CSS bar beside the number (no chart library).
      cell: (r) => (
        <span className="inline-flex items-center justify-end gap-2">
          {r.submission_rate !== null && (
            <span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-muted sm:block" aria-hidden>
              <span
                className={cn('block h-full rounded-full', r.status === 'on_track' ? 'bg-verified' : r.status === 'no_data' ? 'bg-muted-foreground/40' : 'bg-warning-icon')}
                style={{ width: `${Math.max(0, Math.min(100, r.submission_rate))}%` }}
              />
            </span>
          )}
          <span className="tabular-nums">{pctText(r.submission_rate)}</span>
        </span>
      ),
    },
    { key: 'pending', header: 'Pending', align: 'right', sortValue: (r) => r.pending, cell: (r) => <span className="tabular-nums">{r.pending}</span> },
    { key: 'late', header: 'Late', align: 'right', sortValue: (r) => r.late, cell: (r) => <span className="tabular-nums">{r.late}</span>, hideOnMobile: true },
    { key: 'average', header: 'Average', align: 'right', sortValue: (r) => r.average, cell: (r) => <span className="tabular-nums">{pctText(r.average)}</span> },
    {
      key: 'status',
      header: 'Status',
      sortValue: (r) => ({ at_risk: 0, watch: 1, on_track: 2, no_data: 3 })[r.status],
      // The reason sits on the badge, so the status never needs the tooltip to make sense.
      cell: (r) => <StatusBadge status={r.status} label={r.status_reason ? `${r.status === 'at_risk' ? 'At risk' : 'Watch'} · ${r.status_reason}` : undefined} />,
    },
  ]
  return (
    <DataTable
      title={
        <span className="inline-flex items-center gap-1.5">
          Cohorts
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" aria-label="How status is decided" className="text-muted-foreground hover:text-foreground">
                <Info className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent className="max-w-xs">{rule}</TooltipContent>
          </Tooltip>
        </span>
      }
      columns={columns}
      rows={rows}
      rowKey={(r) => r.id}
      initialSort={{ key: 'status', dir: 'asc' }}
      onRowClick={(r) => navigate(`/head/cohorts/${r.id}?${qs}`)}
      empty={<EmptyState title="No cohorts in your scope" description="Cohorts appear here once an admin creates them." />}
    />
  )
}

function Heatmap({ d }: { d: Overview }) {
  const [open, setOpen] = useState<{ cell: HeatCell; cohort: string; category: string } | null>(null)
  const { categories, cells } = d.heatmap
  const rows = d.cohorts.filter((c) => cells.some((x) => x.cohort_id === c.id))
  return (
    <section id="weak-areas" className="scroll-mt-4 rounded-xl border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold">Weak rubric areas</h2>
        <span className="text-meta">Average marks per category, by cohort (released results)</span>
      </div>
      {!rows.length ? (
        <p className="text-meta">Appears once results are released in this period.</p>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full border-separate border-spacing-0.5 text-sm">
              <thead>
                <tr>
                  <th className="px-2 py-1 text-left text-meta font-medium">Cohort</th>
                  {categories.map((c) => (
                    <th key={c.key} className="px-2 py-1 text-center text-meta font-medium">
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <th scope="row" className="px-2 py-1 text-left font-medium whitespace-nowrap">
                      {r.name}
                    </th>
                    {categories.map((c) => {
                      const cell = cells.find((x) => x.cohort_id === r.id && x.category === c.key)
                      return (
                        <td key={c.key} className="p-0">
                          {cell ? (
                            <button
                              type="button"
                              title={`${r.name} · ${c.label}: ${pctText(cell.pct)} over ${cell.criteria} marked criteria. Click for the assignments.`}
                              onClick={() => setOpen({ cell, cohort: r.name, category: c.label })}
                              className={cn('h-9 w-full rounded-md font-medium tabular-nums hover:ring-2 hover:ring-primary/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', scoreTone(cell.pct))}
                            >
                              {pctText(cell.pct)}
                            </button>
                          ) : (
                            <span className="flex h-9 items-center justify-center text-muted-foreground">–</span>
                          )}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 flex flex-wrap items-center gap-3 text-meta">
            <span className="inline-flex items-center gap-1.5">
              <span className={cn('size-3 rounded-sm', scoreTone(0))} /> below 60%
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className={cn('size-3 rounded-sm', scoreTone(65))} /> 60–70%
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className={cn('size-3 rounded-sm', scoreTone(80))} /> 70% and above
            </span>
          </p>
        </>
      )}
      <Dialog open={!!open} onOpenChange={(o) => !o && setOpen(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {open?.cohort} · {open?.category}
            </DialogTitle>
            <DialogDescription>
              {open && `${pctText(open.cell.pct)} of the marks available, over ${open.cell.criteria} marked criteria in these assignments:`}
            </DialogDescription>
          </DialogHeader>
          <ul className="flex flex-col gap-1.5 text-sm">
            {open?.cell.assignments.map((a) => (
              <li key={a.id} className="flex justify-between gap-3">
                <span>{a.title}</span>
                <span className="text-meta tabular-nums">{a.criteria} marked</span>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </section>
  )
}

/** One series, so no legend: the count sits on each bar, and hovering a bar names its range. */
function Distribution({ d }: { d: Overview['distribution'] }) {
  const max = Math.max(1, ...d.buckets.map((b) => b.count))
  return (
    <section className="rounded-xl border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold">Score distribution</h2>
        <span className="text-meta">{d.total ? `${d.total} released ${d.total === 1 ? 'result' : 'results'}` : 'No released results yet'}</span>
      </div>
      {d.total ? (
        <div className="flex h-36 items-end gap-2" role="img" aria-label={`Score distribution: ${d.buckets.map((b) => `${b.label}%: ${b.count}`).join(', ')}`}>
          {d.buckets.map((b) => (
            <div key={b.label} className="group flex h-full flex-1 flex-col items-center justify-end gap-1" title={`${b.label}%: ${b.count} ${b.count === 1 ? 'result' : 'results'}`}>
              <span className="text-[12px] font-medium tabular-nums">{b.count}</span>
              <div className="w-full rounded-t bg-link transition-opacity group-hover:opacity-80" style={{ height: `${Math.max((b.count / max) * 100, b.count ? 4 : 0)}%` }} />
              <span className="border-t pt-1 text-[12px] text-muted-foreground tabular-nums">{b.label}</span>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-meta">Appears once results are released in this period.</p>
      )}
    </section>
  )
}

function AtRiskCard({ d, qs }: { d: Overview; qs: string }) {
  return (
    <section id="at-risk" className="scroll-mt-4 rounded-xl border bg-card p-4">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h2 className="inline-flex items-center gap-1.5 font-semibold">
          At-risk students
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" aria-label="How at risk is decided" className="text-muted-foreground hover:text-foreground">
                <Info className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent className="max-w-xs">{d.at_risk.rule}</TooltipContent>
          </Tooltip>
        </h2>
        <span className="text-meta tabular-nums">{d.at_risk.total}</span>
      </div>
      {d.at_risk.top.length ? (
        <ul className="flex flex-col divide-y text-sm">
          {d.at_risk.top.map((s) => (
            <li key={`${s.student_id}|${s.cohort_id}`} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0 truncate">
                {s.name} <span className="text-muted-foreground">· {s.cohort_name}</span>
              </span>
              <StatusBadge label={s.reasons.join(' · ')} tone="warning" className="shrink-0" />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-meta">No student is at risk right now.</p>
      )}
      {d.at_risk.total > 0 && (
        <Link to={`/head/at-risk?${qs}`} className="mt-2 inline-block text-sm font-semibold text-link hover:underline">
          See all at-risk →
        </Link>
      )}
    </section>
  )
}

function AccuracyCard({ a, days, data }: { a: Accuracy; days: number; data: Overview['scope']['data'] }) {
  return (
    <section className="rounded-xl border bg-card p-4">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold">
          AI and faculty agreement
          {/* Honest label: on the seeded demo the faculty changes are part of the demo story, not real reviews. */}
          {data === 'demo' && (
            <span title="These numbers come from the seeded demo data, not from real faculty reviews.">
              <StatusBadge status="demo_data" />
            </span>
          )}
          {data === 'mixed' && (
            <span title="Part of these numbers comes from the seeded demo data.">
              <StatusBadge status="includes_demo_data" />
            </span>
          )}
        </h2>
        <span className="text-meta">AI draft marks vs the faculty's final marks, released results</span>
      </div>
      {a.enough ? (
        <div className="flex flex-col gap-2">
          <p className="text-[15px]">
            Faculty kept AI marks on <span className="font-semibold tabular-nums">{pctText(a.kept_pct)}</span> of{' '}
            <span className="tabular-nums">{a.criteria}</span> criteria · last {days} days
          </p>
          <p className="text-meta tabular-nums">
            Average change {a.avg_change} marks ·{' '}
            {a.within_1_count !== undefined ? `${shareText(a.within_1_count, a.criteria)} within 1 mark (${a.within_1_count} of ${a.criteria})` : `${pctText(a.within_1_pct)} within 1 mark`}
            {a.most_changed && ` · most changed: ${a.most_changed.label} (${pctText(a.most_changed.changed_pct)} of its criteria)`}
          </p>
        </div>
      ) : (
        <p className="text-meta">
          Not enough reviewed results yet: {a.criteria} of {a.min_criteria} criteria with both AI and faculty marks. Try a longer date range.
        </p>
      )}
    </section>
  )
}

/** Round 5 P3-21: each summary line's link says where it goes. */
const LINK_TEXT: Record<string, string> = {
  cohorts: 'View cohort performance →',
  'weak-areas': 'View weak areas →',
  'at-risk': 'View affected students →',
  pending: 'Open review list →',
}

/** Plain-language summary from the numbers below (simple rules, no AI). Each line jumps to its section. */
function SummaryCard({ d, pendingTo }: { d: Overview; pendingTo: string }) {
  const navigate = useNavigate()
  const lines = summaryLines(d)
  if (!lines.length) return null
  const go = (l: SummaryLine) => {
    if (l.target === 'pending') return navigate(pendingTo)
    const el = document.getElementById(l.target)
    if (!el) return
    el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    // Mark where the line pointed for 2 seconds, so the eye lands on the right section.
    el.classList.add('ring-2', 'ring-link', 'ring-offset-2', 'rounded-xl')
    window.setTimeout(() => el.classList.remove('ring-2', 'ring-link', 'ring-offset-2'), 2000)
  }
  return (
    // Round 6 §6: the same lines as "In short", the first one called out as the priority.
    <section className="rounded-xl border bg-card px-4 py-3.5" aria-label="Priority insight">
      <h2 className="mb-2 text-[13px] font-medium text-muted-foreground">Priority insight</h2>
      <ul className="flex flex-col gap-1.5">
        {lines.map((l, i) => (
          <li key={l.target} className={cn(i === 0 && 'mb-1 rounded-lg border-l-4 px-3 py-2', i === 0 && (l.tone === 'warning' ? 'border-l-warning-icon bg-status-warning-bg/60' : 'border-l-verified bg-status-success-bg/60'))}>
            <button
              type="button"
              onClick={() => go(l)}
              className={cn(
                'group inline-flex flex-wrap items-baseline gap-x-2 rounded text-left hover:text-link focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                i === 0 ? 'text-[16px] font-semibold' : 'text-[15px]',
              )}
            >
              {i > 0 && <span className={cn('size-2 shrink-0 translate-y-[-1px] rounded-full', l.tone === 'warning' ? 'bg-warning-icon' : 'bg-verified')} aria-hidden />}
              {l.text}
              <span className={cn('text-[13px] font-medium text-link', i > 0 && 'opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100')}>
                {LINK_TEXT[l.target] ?? 'Open review list →'}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
