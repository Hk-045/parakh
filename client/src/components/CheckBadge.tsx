import { ShieldCheck, ScanText } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

/** Plain-language meaning of each badge (shown in tooltips everywhere). */
export const VERIFIED_TIP = 'We ran your answer and compared it with the correct output.'
export const AI_READ_TIP = 'The AI read your work; nothing was run.'
const CROSS_TIP = `${AI_READ_TIP} Code then compared the numbers the AI read with the numbers worked out from the dataset.`
const STATIC_TIP = `${AI_READ_TIP} Before that, code read the files for common problems (for example a missing error handler, or data leakage). These are hints, not proof.`

const INFO = {
  verified: { label: 'Verified', icon: ShieldCheck, className: 'bg-status-success-bg text-status-success-fg', tip: VERIFIED_TIP },
  ai_read: { label: 'Read by AI', icon: ScanText, className: 'bg-status-neutral-bg text-status-neutral-fg', tip: AI_READ_TIP },
} as const

export default function CheckBadge({
  kind,
  className,
  crossChecked,
  staticChecks,
  label,
}: {
  kind: keyof typeof INFO
  className?: string
  /** Text override, e.g. "Verified · 5 queries run" (the tooltip still explains the kind) */
  label?: string
  /** Dashboards: code compared the numbers the AI read with the dataset (explained in the tooltip) */
  crossChecked?: boolean
  /** Repos, code, notebooks: code read the files first (explained in the tooltip) */
  staticChecks?: number
}) {
  const info = INFO[kind]
  const tip = kind === 'ai_read' && crossChecked ? CROSS_TIP : kind === 'ai_read' && staticChecks ? STATIC_TIP : info.tip
  const Icon = info.icon
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className={cn('inline-flex h-[22px] items-center gap-1 rounded-full px-2.5 text-xs font-medium', info.className, className)}>
          <Icon className="size-3.5" strokeWidth={2} />
          {label ?? info.label}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">{tip}</TooltipContent>
    </Tooltip>
  )
}
