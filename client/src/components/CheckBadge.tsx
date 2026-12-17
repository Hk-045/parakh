import { ShieldCheck, ScanText } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

const INFO = {
  verified: {
    label: 'Verified',
    icon: ShieldCheck,
    className: 'bg-status-success-bg text-status-success-fg',
    tip: 'Code checked the facts before the AI marked it: SQL was run against the reference output, Excel formulas or notebook outputs were inspected.',
  },
  ai_read: {
    label: 'AI-read',
    icon: ScanText,
    className: 'bg-status-neutral-bg text-status-neutral-fg',
    tip: 'No automatic check exists for this type, so the AI read the work directly. Faculty review is recommended.',
  },
} as const

export default function CheckBadge({ kind, className }: { kind: keyof typeof INFO; className?: string }) {
  const info = INFO[kind]
  const Icon = info.icon
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className={cn('inline-flex h-[22px] items-center gap-1 rounded-full px-2.5 text-xs font-medium', info.className, className)}
        >
          <Icon className="size-3.5" strokeWidth={2} />
          {info.label}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">{info.tip}</TooltipContent>
    </Tooltip>
  )
}
