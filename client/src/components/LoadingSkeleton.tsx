import { useEffect, useState } from 'react'
import { Skeleton } from '@/components/ui/skeleton'

/** "Still loading…" appears after 3 s, so a slow answer never looks like a frozen page. */
export function StillLoading({ after = 3000, className = '' }: { after?: number; className?: string }) {
  const [show, setShow] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setShow(true), after)
    return () => clearTimeout(t)
  }, [after])
  if (!show) return null
  return (
    <p className={`text-meta ${className}`} role="status">
      Still loading…
    </p>
  )
}

export function TableSkeleton({ rows = 6, cols = 4, hint = true }: { rows?: number; cols?: number; hint?: boolean }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-hidden rounded-xl border bg-card">
        <div className="border-b px-4 py-2.5">
          <Skeleton className="h-4 w-40" />
        </div>
        {Array.from({ length: rows }).map((_, r) => (
          <div key={r} className="flex gap-4 border-b px-4 py-3 last:border-0">
            {Array.from({ length: cols }).map((_, c) => (
              <Skeleton key={c} className="h-4 flex-1" />
            ))}
          </div>
        ))}
      </div>
      {hint && <StillLoading />}
    </div>
  )
}

export function StatsSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="rounded-xl border bg-card px-4 py-3">
          <Skeleton className="h-3.5 w-24" />
          <Skeleton className="mt-2 h-7 w-16" />
        </div>
      ))}
    </div>
  )
}

export function PageSkeleton() {
  return (
    <div className="space-y-6">
      <div>
        <Skeleton className="h-7 w-56" />
        <Skeleton className="mt-2 h-4 w-80" />
      </div>
      <StatsSkeleton />
      <TableSkeleton hint={false} />
      <StillLoading />
    </div>
  )
}
