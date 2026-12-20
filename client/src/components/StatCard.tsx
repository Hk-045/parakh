import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { cn } from '@/lib/utils'

interface Props {
  label: string
  value: ReactNode
  hint?: ReactNode
  /** Small change marker beside the number, e.g. "↓ 4.4 pts" */
  trend?: ReactNode
  /** Every number opens its filtered list (CLAUDE.md §18.7) */
  to?: string
  /** Next-step link text shown under the number, e.g. "Start reviewing" */
  action?: string
  /** Round 6 §6: one line saying what the number counts (hover title, and read by screen readers) */
  definition?: string
  className?: string
}

export default function StatCard({ label, value, hint, trend, to, action, definition, className }: Props) {
  const body = (
    <>
      <span className="text-meta">{label}</span>
      <span className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-[26px] leading-8 font-semibold tabular-nums">{value}</span>
        {trend && <span className="text-[12px] text-muted-foreground tabular-nums">{trend}</span>}
      </span>
      {hint && <span className="text-meta">{hint}</span>}
      {action && to && <span className="mt-1 text-sm font-semibold text-primary">{action} →</span>}
    </>
  )
  const base = 'flex flex-col gap-1 rounded-xl border bg-card px-[18px] py-4'
  if (!to) return <div title={definition} className={cn(base, className)}>{body}</div>
  return (
    <Link to={to} title={definition} aria-description={definition} className={cn(base, 'text-foreground no-underline transition-colors hover:border-link/50', className)}>
      {body}
    </Link>
  )
}
