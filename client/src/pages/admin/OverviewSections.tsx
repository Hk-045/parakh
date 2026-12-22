import { useState } from 'react'
import { Link } from 'react-router'
import type { AdminOverview } from '@/lib/reports'
import { BAND_LABELS, DOMAIN_NAME, NO_RESULTS, bandText, domainCells, scoreLine } from '@/lib/overviewText'
import { DomainFilter, LINK } from '@/components/ReportBits'

/**
 * Round 14.3: two read-only sections under "Needs your attention". Numbers come from the overview request
 * (server lib/metrics domainRows and scoreBands: the same summarize() the tiles and batch reports use).
 */
export function DomainTable({ rows }: { rows: NonNullable<AdminOverview['domains']> }) {
  const cols = [
    ['assignments', 'Assignments given'],
    ['submitted', 'Work submitted'],
    ['late', 'Submitted late'],
    ['waiting', 'Waiting for faculty review'],
    ['average', 'Average marks'],
    ['weakest', 'Students struggle most with'],
  ] as const
  const cells = rows.map((r) => ({ r, c: domainCells(r) }))
  const to = (d: string) => `/admin/batches?domain=${encodeURIComponent(d)}`
  return (
    <section aria-labelledby="domains" className="rounded-xl border bg-card" data-testid="domain-table">
      <h2 id="domains" className="px-5 pt-4 pb-2 text-base font-semibold">
        How each domain is doing
      </h2>
      {/* Desktop and tablet: one table. */}
      <div className="hidden border-t md:block">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-[13px] text-muted-foreground">
              <th scope="col" className="px-5 py-2 font-medium">
                Domain
              </th>
              {cols.map(([k, label]) => (
                <th key={k} scope="col" className="px-3 py-2 font-medium">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {cells.map(({ r, c }) => (
              <tr key={r.domain} className="align-top">
                <th scope="row" className="px-5 py-2.5 text-left font-medium">
                  <Link to={to(r.domain)} className={LINK}>
                    {c.name}
                  </Link>
                </th>
                {cols.map(([k]) => (
                  <td key={k} className={k === 'weakest' ? 'px-3 py-2.5' : 'px-3 py-2.5 tabular-nums'}>
                    {c[k]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {/* Phone: one card per domain, each value with its label (no sideways scroll). */}
      <ul className="divide-y border-t md:hidden">
        {cells.map(({ r, c }) => (
          <li key={r.domain} className="flex flex-col gap-1.5 px-5 py-3">
            <Link to={to(r.domain)} className={`${LINK} text-[15px]`}>
              {c.name}
            </Link>
            <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-sm">
              {cols.map(([k, label]) => (
                <div key={k} className="contents">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className={k === 'weakest' ? 'text-right [overflow-wrap:anywhere]' : 'text-right tabular-nums'}>{c[k]}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
      <p className="text-meta border-t px-5 py-2.5">An assignment shared by two domains is counted in each.</p>
    </section>
  )
}

export function ScoreBands({ bands }: { bands: NonNullable<AdminOverview['score_bands']> }) {
  const [filter, setFilter] = useState<'All' | 'DA' | 'DS' | 'FSD' | 'GenAI'>('All')
  const counts = filter === 'All' ? bands.all : bands[filter]
  const total = counts.reduce((a, b) => a + b, 0)
  const line = scoreLine(counts)
  return (
    <section aria-labelledby="scores" className="flex flex-col gap-3 rounded-xl border bg-card px-5 py-4" data-testid="score-bands">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="scores" className="text-base font-semibold">
          How students are scoring
        </h2>
        <DomainFilter value={filter} onChange={(v) => setFilter(v as typeof filter)} labels={{ All: 'All', ...DOMAIN_NAME }} label="Show results for" />
      </div>
      {line ? (
        <>
          <p className="text-sm" data-testid="score-line">
            {line}
          </p>
          <ul className="flex flex-col gap-2">
            {counts.map((n, i) => (
              <li key={BAND_LABELS[i]} className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1 text-sm sm:grid-cols-[6rem_minmax(0,1fr)_9rem]">
                <span className="text-muted-foreground tabular-nums">{BAND_LABELS[i]}</span>
                <span className="h-3 rounded-full bg-muted" aria-hidden>
                  <span className="block h-3 rounded-full bg-primary" style={{ width: `${total ? (n / total) * 100 : 0}%` }} />
                </span>
                <span className="col-start-2 tabular-nums sm:col-start-auto">{bandText(n, total)}</span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{NO_RESULTS}</p>
      )}
    </section>
  )
}
