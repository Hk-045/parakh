import type { ReactNode } from 'react'
import { AlertTriangle, Info } from 'lucide-react'
import StatusBadge from '@/components/StatusBadge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { NO_DATA, type Health, type Line } from '@/lib/reports'
import { cn } from '@/lib/utils'

/**
 * Round 10: small pieces every admin report shares (one place each). The submission-rate bar was the head
 * command center's cohort-table bar; the one-line summary replaces its Priority insight card.
 */

/** A thin CSS bar beside a rate (no chart library). Coloured by the row's status; nothing when there is no rate. */
export function RateBar({ value, status }: { value: number | null; status: Health }) {
  return (
    <span className="inline-flex items-center justify-end gap-2">
      {value !== null && (
        <span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-muted sm:block" aria-hidden>
          <span
            className={cn('block h-full rounded-full', status === 'on_track' ? 'bg-verified' : status === 'no_data' ? 'bg-muted-foreground/40' : 'bg-warning-icon')}
            style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
          />
        </span>
      )}
      <span className={cn('tabular-nums', value === null && 'text-meta')}>{value === null ? '–' : `${Math.round(value)}%`}</span>
    </span>
  )
}

/** On track / Needs attention / Not enough data, with the reason on hover. */
export function HealthBadge({ status, reasons, help }: { status: Health; reasons?: string[]; help?: boolean }) {
  const badge = <StatusBadge status={status === 'needs_attention' && help ? 'needs_help' : status} />
  // Round 11 #6: "Not enough data" carries its short reason in view ("No closed assignments yet").
  if (status === 'no_data' && reasons?.length)
    return (
      <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
        {badge}
        <span className="text-meta">{reasons[0]}</span>
      </span>
    )
  if (!reasons?.length) return badge
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className="rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
          {badge}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{reasons.join('; ')}</TooltipContent>
    </Tooltip>
  )
}

/** The plain line on top of every report: what is going on, in one sentence. */
export function SummaryLine({ line }: { line: Line }) {
  const warn = line.tone === 'warning'
  return (
    <p
      className={cn(
        'flex items-start gap-2 rounded-xl border px-4 py-3 text-[15px] leading-6',
        warn ? 'border-status-warning-fg/25 bg-status-warning-bg text-status-warning-fg' : 'bg-card',
      )}
    >
      {warn && <AlertTriangle className="mt-1 size-4 shrink-0" aria-hidden />}
      <span>{line.text}</span>
    </p>
  )
}

/** A number tile: the number, or "Not enough data yet" (never 0% for missing data). At most 4 per page. */
export function Tile({ label, value, hint, definition }: { label: string; value: ReactNode | null; hint?: ReactNode; definition?: string }) {
  const empty = value === null
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl border bg-card px-[18px] py-4" title={definition}>
      <span className="text-meta">{label}</span>
      {empty ? (
        <span className="text-[15px] leading-8 font-medium text-muted-foreground">{NO_DATA}</span>
      ) : (
        <span className="text-[26px] leading-8 font-semibold tabular-nums">{value}</span>
      )}
      {hint && <span className="text-meta">{hint}</span>}
    </div>
  )
}

export function Tiles({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{children}</div>
}

/** Section title with an optional rule tooltip. */
export function SectionTitle({ children, rule }: { children: ReactNode; rule?: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {children}
      {rule && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" aria-label="How this is decided" className="text-muted-foreground hover:text-foreground">
              <Info className="size-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent className="max-w-xs">{rule}</TooltipContent>
        </Tooltip>
      )}
    </span>
  )
}

/** Segmented domain filter: All / DA / DS / FSD / GenAI. */
export function DomainFilter({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div role="radiogroup" aria-label="Domain" className="inline-flex flex-wrap rounded-lg border bg-card p-0.5">
      {['All', 'DA', 'DS', 'FSD', 'GenAI'].map((d) => (
        <button
          key={d}
          type="button"
          role="radio"
          aria-checked={value === d}
          onClick={() => onChange(d)}
          className={cn(
            'h-8 rounded-md px-3 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
            value === d ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {d}
        </button>
      ))}
    </div>
  )
}
