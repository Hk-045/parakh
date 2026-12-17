import { cn } from '@/lib/utils'

/** The only place status colors live (CLAUDE.md §17). Always color + text label. */
export type Tone = 'teal' | 'green' | 'amber' | 'red' | 'slate'

const toneClass: Record<Tone, string> = {
  teal: 'bg-status-teal-bg text-status-teal-fg',
  green: 'bg-status-green-bg text-status-green-fg',
  amber: 'bg-status-amber-bg text-status-amber-fg',
  red: 'bg-status-red-bg text-status-red-fg',
  slate: 'bg-status-slate-bg text-status-slate-fg',
}

export const STATUS: Record<string, { label: string; tone: Tone }> = {
  verified: { label: 'Verified', tone: 'teal' },
  ai_draft_ready: { label: 'AI draft ready', tone: 'teal' },
  released: { label: 'Released', tone: 'green' },
  on_time: { label: 'On time', tone: 'green' },
  flagged: { label: 'Flagged', tone: 'amber' },
  late: { label: 'Late', tone: 'amber' },
  under_review: { label: 'Under review', tone: 'amber' },
  low_confidence: { label: 'Low confidence', tone: 'amber' },
  manual_review: { label: 'Manual review', tone: 'red' },
  error: { label: 'Error', tone: 'red' },
  missing: { label: 'Missing', tone: 'red' },
  submitted: { label: 'Submitted', tone: 'slate' },
  evaluating: { label: 'Evaluating', tone: 'slate' },
  ai_read: { label: 'AI-read', tone: 'slate' },
  neutral: { label: '', tone: 'slate' },
}

interface Props {
  /** A key of STATUS, e.g. "ai_draft_ready" */
  status?: keyof typeof STATUS | string
  /** Override the label (or give one for a custom tone) */
  label?: string
  tone?: Tone
  className?: string
}

export default function StatusBadge({ status = 'neutral', label, tone, className }: Props) {
  const def = STATUS[status] ?? { label: status, tone: 'slate' as Tone }
  return (
    <span
      className={cn(
        'inline-flex h-5 items-center rounded-md px-1.5 text-xs font-medium whitespace-nowrap',
        toneClass[tone ?? def.tone],
        className,
      )}
    >
      {label ?? def.label}
    </span>
  )
}
