import { flagReason } from '../SubmissionPanel'
import { TYPED_IN_PREFIX, typedInReason } from '@/lib/typedIn'

/** What the reason reads from a waiting submission (a queue row, or a row the bulk-release preview left behind). */
export interface ReasonRow {
  status: string | null
  confidence: string | null
  flags: { type: string; detail: string }[]
  injection?: unknown
}

/**
 * Round 12C: why a submission needs a closer look, in one label. The single source for the review queue's badge
 * (ReviewWorkspace rowBadge) and the bulk-release breakdown (BulkRelease), so the dialog says "2 Partial match"
 * exactly where the queue says "Partial match". The most telling reason first; one label per submission, so counts
 * built from it never overlap.
 */
export function closerLookReason(r: ReasonRow): { label: string; tone: 'warning' | 'error' } {
  if (r.status === 'needs_manual_review' || r.status === 'manual_review') return { label: 'Needs manual review', tone: 'error' }
  if (r.flags.some((f) => f.type === 'off_topic')) return { label: r.status === 'reviewed' ? 'Off-topic · release on its own' : 'Off-topic · needs manual review', tone: 'warning' }
  if (r.injection || r.flags.some((f) => f.type === 'prompt_injection')) return { label: 'Flagged: hidden instruction', tone: 'warning' }
  // Every flag says why; the most telling one goes on the badge.
  // Round 14.2 #1: "Outputs match, but Q2 and Q5 look typed in"
  const typed = r.flags.find((f) => f.type === 'hardcoded_output' && f.detail.startsWith(TYPED_IN_PREFIX))
  if (typed && !r.flags.some((f) => f.type === 'ai_code_disagree')) return { label: typedInReason(typed.detail), tone: 'warning' }
  const first = r.flags.find((f) => f.type === 'ai_code_disagree') ?? r.flags.find((f) => f.type !== 'partial_match')
  if (first) return { label: `Flagged: ${flagReason(first)}`, tone: 'warning' }
  if (r.flags.some((f) => f.type === 'partial_match')) return { label: 'Partial match', tone: 'warning' }
  if (r.confidence === 'low') return { label: 'Low confidence', tone: 'warning' }
  if (r.confidence === 'medium') return { label: 'Medium confidence', tone: 'warning' }
  return { label: 'Needs a closer look', tone: 'warning' }
}

/** Counts per label, most first (ties alphabetical): "2 Partial match, 1 Needs manual review". */
export function reasonBreakdown(rows: ReasonRow[]): { count: number; text: string } {
  const by = new Map<string, number>()
  for (const r of rows) {
    const l = closerLookReason(r).label
    by.set(l, (by.get(l) ?? 0) + 1)
  }
  const text = [...by.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([l, n]) => `${n} ${l}`)
    .join(', ')
  return { count: rows.length, text }
}
