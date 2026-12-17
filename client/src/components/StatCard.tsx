import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { cn } from '@/lib/utils'

interface Props {
  label: string
  value: ReactNode
  hint?: ReactNode
  /** Every number opens its filtered list (CLAUDE.md §18.7) */
  to?: string
  className?: string
}

export default function StatCard({ label, value, hint, to, className }: Props) {
  const body = (
    <>
      <div className="text-meta">{label}</div>
      <div className="mt-1 text-2xl leading-8 font-semibold tabular-nums">{value}</div>
      {hint && <div className="text-meta mt-0.5">{hint}</div>}
    </>
  )
  const base = 'block rounded-xl border bg-card px-4 py-3'
  if (!to) return <div className={cn(base, className)}>{body}</div>
  return (
    <Link to={to} className={cn(base, 'transition-colors hover:border-primary/40 hover:bg-slate-50', className)}>
      {body}
    </Link>
  )
}
