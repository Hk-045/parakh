import { useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { HeaderSlotContext } from '@/components/AppShell'

/**
 * Page title + subtitle, with the page's primary action on the right.
 * Inside AppShell it renders in the white header bar; elsewhere, inline.
 */
export default function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  const slot = useContext(HeaderSlotContext)
  const content = (
    <>
      <div className="min-w-0">
        <h1 className="line-clamp-2 text-[22px] leading-7 font-semibold tracking-tight break-words" title={title}>{title}</h1>
        {subtitle && <p className="text-meta mt-0.5 truncate">{subtitle}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2.5">{actions}</div>}
    </>
  )
  if (slot) return createPortal(content, slot)
  return <div className="mb-6 flex flex-wrap items-center justify-between gap-3">{content}</div>
}
