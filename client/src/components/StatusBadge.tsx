import type { ReactNode } from 'react'
import { humanize } from '@/lib/plural'
import { cn } from '@/lib/utils'

/** The only place status colors live (CLAUDE.md §17). Always color + text label. */
export type Tone = 'success' | 'warning' | 'error' | 'neutral' | 'ai'

const toneClass: Record<Tone, string> = {
  success: 'bg-status-success-bg text-status-success-fg',
  warning: 'bg-status-warning-bg text-status-warning-fg',
  // Only for real errors (our failures, destructive actions). Never for low marks.
  error: 'bg-status-error-bg text-status-error-fg',
  neutral: 'bg-status-neutral-bg text-status-neutral-fg',
  // Round 6: the AI's own number or reading (slate blue-grey), next to what faculty or code decided.
  ai: 'bg-status-ai-bg text-status-ai-fg',
}

export const STATUS: Record<string, { label: string; tone: Tone }> = {
  verified: { label: 'Verified', tone: 'success' },
  ai_draft_ready: { label: 'AI draft ready', tone: 'success' },
  released: { label: 'Released', tone: 'success' },
  on_time: { label: 'On time', tone: 'success' },
  active: { label: 'Active', tone: 'success' },
  flagged: { label: 'Flagged', tone: 'warning' },
  late: { label: 'Late', tone: 'warning' },
  under_review: { label: 'Under review', tone: 'warning' },
  reviewed: { label: 'Reviewed', tone: 'success' },
  low_confidence: { label: 'Low confidence', tone: 'warning' },
  medium_confidence: { label: 'Medium confidence', tone: 'neutral' },
  high_confidence: { label: 'High confidence', tone: 'success' },
  missing: { label: 'Missing', tone: 'warning' },
  at_risk: { label: 'At risk', tone: 'warning' },
  watch: { label: 'Watch', tone: 'warning' },
  on_track: { label: 'On track', tone: 'success' },
  no_data: { label: 'Not enough data', tone: 'neutral' },
  // Round 10: admin reports (lib/metrics.ts on the server decides; these only name it).
  needs_attention: { label: 'Needs attention', tone: 'warning' },
  needs_help: { label: 'Needs help', tone: 'warning' },
  waiting: { label: 'Waiting for review', tone: 'warning' },
  eval_failed: { label: 'Evaluation failed', tone: 'error' },
  results_overdue: { label: 'Results overdue', tone: 'warning' },
  scheduled: { label: 'Release scheduled', tone: 'neutral' },
  not_submitted: { label: 'Not submitted yet', tone: 'neutral' },
  missed: { label: 'Missed', tone: 'warning' },
  submitted_on_time: { label: 'Submitted on time', tone: 'success' },
  inactive: { label: 'Inactive', tone: 'neutral' },
  archived: { label: 'Archived', tone: 'neutral' },
  demo_data: { label: 'Demo data', tone: 'neutral' },
  includes_demo_data: { label: 'Includes demo data', tone: 'neutral' },
  in_review: { label: 'In review', tone: 'warning' },
  open: { label: 'Open', tone: 'neutral' },
  closed: { label: 'Closed', tone: 'neutral' },
  resolved: { label: 'Resolved', tone: 'success' },
  manual_review: { label: 'Manual review', tone: 'error' },
  needs_manual_review: { label: 'Needs manual review', tone: 'error' },
  error: { label: 'Error', tone: 'error' },
  submitted: { label: 'Submitted', tone: 'neutral' },
  processing: { label: 'Processing', tone: 'neutral' },
  ready_for_evaluation: { label: 'Ready for evaluation', tone: 'neutral' },
  evaluating: { label: 'Evaluating', tone: 'neutral' },
  ai_read: { label: 'Read by AI', tone: 'neutral' },
  neutral: { label: '', tone: 'neutral' },
}

interface Props {
  /** A key of STATUS, e.g. "ai_draft_ready" */
  status?: keyof typeof STATUS | string
  /** Override the label (or give one for a custom tone) */
  label?: ReactNode
  tone?: Tone
  className?: string
  /** Round 11 #3: a plain-text tooltip (e.g. why a draft is flagged) */
  title?: string
}

export default function StatusBadge({ status = 'neutral', label, tone, className, title }: Props) {
  // Round 12D #19: an unknown key is shown as words, never as the raw enum.
  const def = STATUS[status] ?? { label: humanize(status), tone: 'neutral' as Tone }
  return (
    <span
      title={title}
      className={cn(
        'inline-flex h-[22px] items-center rounded-full px-2.5 text-xs font-medium whitespace-nowrap',
        toneClass[tone ?? def.tone],
        className,
      )}
    >
      {label ?? def.label}
    </span>
  )
}
