import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { AlertTriangle, Info } from 'lucide-react'
import StatusBadge from '@/components/StatusBadge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { NO_DATA, type Health, type Line } from '@/lib/reports'
import { cn } from '@/lib/utils'

/**
 * Round 10: small pieces every admin report shares (one place each). The submission-rate bar was the head
 * command center's cohort-table bar; the one-line summary replaces its Priority insight card.
 */

/** Round 12 #2: an admin text link that is visible without hover (#317A58 on white, 5.2:1), with the global focus ring. */
export const LINK = 'font-medium text-link underline-offset-2 hover:underline'

/**
 * A thin CSS bar beside a submission rate (no chart library). Round 12 #4: the bar shows the rate only, in one neutral
 * green everywhere; the status chip and the reasons say whether a row needs attention (a bar coloured by status made
 * 88% look worse than 79%). `pct` is already rounded once (lib/rate.ts); nothing when there is no rate.
 */
export function RateBar({ pct, title }: { pct: number | null; title?: string }) {
  return (
    <span className="inline-flex items-center justify-end gap-2" title={title}>
      {pct !== null && (
        <span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-muted sm:block" aria-hidden data-testid="rate-bar">
          <span className="block h-full rounded-full bg-link" style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
        </span>
      )}
      <span className={cn('tabular-nums', pct === null && 'text-meta')}>{pct === null ? '–' : `${pct}%`}</span>
    </span>
  )
}

/**
 * Round 12 #8: an "i" button that explains a rule. A popover, so it opens with a click, a tap or the keyboard
 * (a hover tooltip does not open on touch). Never put it inside another button.
 */
export function InfoTip({ text, label = 'How this is decided' }: { text: string; label?: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label={label} className="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
          <Info className="size-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-72 text-[13px] leading-5" role="note">
        {text}
      </PopoverContent>
    </Popover>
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

/**
 * A number tile: the number, or "Not enough data yet" (never 0% for missing data). At most 4 per page.
 * Round 12 #7: `to` makes the whole tile a link to the list behind the number (only where that list exists).
 */
export function Tile({ label, value, hint, definition, to }: { label: string; value: ReactNode | null; hint?: ReactNode; definition?: string; to?: string }) {
  const empty = value === null
  const cls = 'flex min-w-0 flex-col gap-1 rounded-xl border bg-card px-[18px] py-4'
  const body = (
    <>
      <span className="text-meta">{label}</span>
      {empty ? (
        <span className="text-[15px] leading-8 font-medium text-muted-foreground">{NO_DATA}</span>
      ) : (
        <span className="text-[26px] leading-8 font-semibold tabular-nums">{value}</span>
      )}
      {hint && <span className="text-meta">{hint}</span>}
    </>
  )
  if (to)
    return (
      <Link to={to} title={definition} className={cn(cls, 'text-foreground no-underline transition-colors hover:border-link/60')}>
        {body}
      </Link>
    )
  return (
    <div className={cls} title={definition}>
      {body}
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
      {rule && <InfoTip text={rule} />}
    </span>
  )
}

/**
 * Round 12 #12/#13: a compact list of names: the first one in full (never broken inside a name), then "+N", a button
 * whose popover lists every name (click, tap or keyboard). The full list is also in the button's accessible name.
 */
export function NameList({ names, empty = 'None yet', what = 'names', nowrap = true }: { names: string[]; empty?: string; what?: string; nowrap?: boolean }) {
  if (!names.length) return <span className="text-meta">{empty}</span>
  const [first, ...rest] = names
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm">
      <span className={nowrap ? 'whitespace-nowrap' : '[text-wrap:balance]'}>{first}</span>
      {rest.length > 0 && (
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={`${rest.length} more ${what}: ${rest.join(', ')}`}
              className="rounded-full bg-muted px-1.5 text-xs leading-5 font-medium text-foreground tabular-nums hover:bg-border"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
            >
              +{rest.length}
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-auto max-w-72" onClick={(e) => e.stopPropagation()}>
            <ul className="space-y-1">
              {names.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </PopoverContent>
        </Popover>
      )}
    </span>
  )
}

/** Round 12 #17: a small segmented filter (Active / Inactive / All, Active / Archived / All). */
export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex flex-wrap rounded-lg border bg-card p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'h-8 rounded-md px-3 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
            value === o.value ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** Segmented domain filter: All / DA / DS / FSD / GenAI. */
export function DomainFilter({ value, onChange, labels, label = 'Domain' }: { value: string; onChange: (v: string) => void; labels?: Record<string, string>; label?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex flex-wrap rounded-lg border bg-card p-0.5">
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
          {labels?.[d] ?? d}
        </button>
      ))}
    </div>
  )
}

/** Round 12C: closed 5+ days ago with results neither released nor scheduled (server rule: lib/metrics overdueResults). */
export function OverdueChip({ days }: { days: number | null }) {
  if (days === null) return null
  const d = Math.round(days)
  return <StatusBadge status="results_overdue" title={`Closed ${d} ${d === 1 ? 'day' : 'days'} ago; some results are not released or scheduled yet.`} />
}
