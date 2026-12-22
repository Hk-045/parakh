import { Check, FileSearch, Info, Minus, ShieldCheck, TriangleAlert, X, type LucideIcon } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

/** Plain-language meaning of each badge (shown in tooltips everywhere). */
export const VERIFIED_TIP = 'We ran your answer and compared it with the correct output.'
export const AI_READ_TIP = 'The AI read your work; nothing was run.'
/** Round 14 B5: a workbook is read, not run: code checked its formulas and saved values. */
export const EXCEL_CHECKED_TIP = 'Code read the formulas and the values saved in the workbook and compared them with the expected values. Nothing was recalculated.'
const CROSS_TIP = `${AI_READ_TIP} Code then compared the numbers the AI read with the numbers worked out from the dataset.`
const STATIC_TIP = `${AI_READ_TIP} Before that, code read the files for common problems (for example a missing error handler, or data leakage). These are hints, not proof.`

const INFO = {
  verified: { label: 'Verified', icon: ShieldCheck, className: 'bg-status-success-bg text-status-success-fg', tip: VERIFIED_TIP },
  ai_read: { label: 'Read by AI', icon: FileSearch, className: 'bg-status-ai-bg text-status-ai-fg', tip: AI_READ_TIP },
} as const

export default function CheckBadge({
  kind,
  className,
  crossChecked,
  staticChecks,
  label,
  excel,
}: {
  kind: keyof typeof INFO
  /** Round 14 B5: an Excel workbook (checked by code, not run): the tooltip says so */
  excel?: boolean
  className?: string
  /** Text override, e.g. "Verified · 5 queries run" (the tooltip still explains the kind) */
  label?: string
  /** Dashboards: code compared the numbers the AI read with the dataset (explained in the tooltip) */
  crossChecked?: boolean
  /** Repos, code, notebooks: code read the files first (explained in the tooltip) */
  staticChecks?: number
}) {
  const info = INFO[kind]
  const tip = kind === 'verified' && excel ? EXCEL_CHECKED_TIP : kind === 'ai_read' && crossChecked ? CROSS_TIP : kind === 'ai_read' && staticChecks ? STATIC_TIP : info.tip
  const Icon = info.icon
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className={cn('inline-flex h-[22px] items-center gap-1 rounded-full px-2.5 text-xs font-medium whitespace-nowrap focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', info.className, className)}>
          <Icon className={cn('size-3.5', kind === 'verified' && 'text-verified')} strokeWidth={2} aria-hidden />
          {label ?? info.label}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">{tip}</TooltipContent>
    </Tooltip>
  )
}

/**
 * Round 6 §2: one chip for every check result in the app. One meaning per colour:
 * green = passed / checked by code, slate blue-grey = read by AI, grey = not run, red = failed, amber = needs a look.
 * The label text is the caller's (unchanged wording); the icon says the same thing for anyone who can't see colour.
 * With a tip, the chip is focusable and the tip opens from the keyboard too.
 */
export type VerifyKind = 'passed' | 'ai_read' | 'not_run' | 'failed' | 'warning' | 'info'
const KIND: Record<VerifyKind, { icon: LucideIcon; className: string; iconClass?: string }> = {
  passed: { icon: Check, className: 'bg-status-success-bg text-status-success-fg', iconClass: 'text-verified' },
  ai_read: { icon: FileSearch, className: 'bg-status-ai-bg text-status-ai-fg' },
  not_run: { icon: Minus, className: 'bg-status-neutral-bg text-status-neutral-fg' },
  failed: { icon: X, className: 'bg-status-error-bg text-status-error-fg' },
  warning: { icon: TriangleAlert, className: 'bg-status-warning-bg text-status-warning-fg', iconClass: 'text-warning-icon' },
  info: { icon: Info, className: 'bg-status-neutral-bg text-status-neutral-fg' },
}
export function VerifyChip({ kind, label, tip, className }: { kind: VerifyKind; label: string; tip?: string; className?: string }) {
  const k = KIND[kind]
  const Icon = k.icon
  const chip = (
    <span
      tabIndex={tip ? 0 : undefined}
      className={cn(
        'inline-flex h-[22px] items-center gap-1 rounded-full px-2 text-xs font-medium whitespace-nowrap focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        k.className,
        className,
      )}
    >
      <Icon className={cn('size-3.5 shrink-0', k.iconClass)} strokeWidth={2.25} aria-hidden />
      {label}
    </span>
  )
  if (!tip) return chip
  return (
    <Tooltip>
      <TooltipTrigger asChild>{chip}</TooltipTrigger>
      <TooltipContent className="max-w-64">{tip}</TooltipContent>
    </Tooltip>
  )
}
