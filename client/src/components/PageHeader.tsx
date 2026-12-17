import type { ReactNode } from 'react'

/** Page title + subtitle, with the page's primary action on the right. */
export default function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-2xl leading-8 font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="text-meta mt-1">{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  )
}
