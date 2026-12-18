import { ShieldCheck, ScanText } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

const INFO = {
  verified: {
    label: 'Verified',
    icon: ShieldCheck,
    className: 'bg-status-success-bg text-status-success-fg',
    tip: 'Code checked the facts before the AI marked it: SQL was run against the reference output, or Excel values and formulas were checked.',
  },
  ai_read: {
    label: 'AI-read',
    icon: ScanText,
    className: 'bg-status-neutral-bg text-status-neutral-fg',
    tip: 'No automatic check exists for this type, so the AI read the work directly. Faculty review is recommended.',
  },
} as const

const CROSS_TIP =
  'Read by the AI from the dashboard export. Code then compared the KPI numbers the AI read with the values computed from the dataset. The dashboard itself is not verified by code.'

const STATIC_TIP =
  'The AI read the work. Before that, code read the files (without running them) for routes, auth, validation, leakage, notebook errors and similar signs. These static checks are hints, not proof, so the badge stays AI-read.'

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
  crossChecked?: boolean
  /** Repos, code, notebooks: how many static checks ran */
  staticChecks?: number
}) {
  const cross = kind === 'ai_read' && crossChecked
  const stat = kind === 'ai_read' && !cross && !!staticChecks
  const info = cross
    ? { ...INFO.ai_read, label: 'AI-read · cross-checked', tip: CROSS_TIP }
    : stat
      ? { ...INFO.ai_read, label: `AI-read · ${staticChecks} static checks`, tip: STATIC_TIP }
      : INFO[kind]
  const text = label ?? info.label
  const Icon = info.icon
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className={cn('inline-flex h-[22px] items-center gap-1 rounded-full px-2.5 text-xs font-medium', info.className, className)}
        >
          <Icon className="size-3.5" strokeWidth={2} />
          {text}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">{info.tip}</TooltipContent>
    </Tooltip>
  )
}
