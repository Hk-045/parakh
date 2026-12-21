import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Send } from 'lucide-react'
import { api } from '@/lib/api'
import { formatIst } from '@/lib/deadline'
import { AFTER_RELEASE, releaseMeans } from '@/lib/releasePolicy'
import ConfirmDialog from '@/components/ConfirmDialog'
import { reasonBreakdown, type ReasonRow } from './queueReason'
import { Button } from '@/components/ui/button'

/** The server's bulk-release plan (mode "ready" = exactly the "Ready to release" queue bucket). */
export interface BulkPreview {
  mode: 'ready'
  count: number
  ids: string[]
  skipped: Record<'off_topic' | 'flagged' | 'low' | 'medium' | 'not_reviewed' | 'manual' | 'not_ready', number>
  /** Round 12B #9: students who can no longer resubmit once these go out (released before the deadline) */
  closes_resubmission?: number
  /** Round 12C: the rows that need a closer look (the queue's bucket), labelled with the queue's own reasons */
  behind?: ReasonRow[]
}

/** Why the rest stay behind: one reason per submission, so nothing is counted twice (fallback for an older server). */
const NEEDS_YOU: [keyof BulkPreview['skipped'], (n: number) => string][] = [
  ['off_topic', (n) => `${n} off-topic`],
  ['flagged', (n) => `${n} flagged`],
  ['manual', (n) => `${n} need${n === 1 ? 's' : ''} manual review`],
  ['low', (n) => `${n} low confidence`],
  ['medium', (n) => `${n} medium confidence`],
  ['not_reviewed', (n) => `${n} not reviewed yet`],
]

export function needsYouText(p: BulkPreview): { count: number; text: string } {
  // Round 12C: the queue's labels ("Partial match (2)"), from the same helper as the queue's badge.
  if (p.behind) return reasonBreakdown(p.behind)
  const parts = NEEDS_YOU.filter(([k]) => p.skipped[k] > 0)
  return { count: parts.reduce((n, [k]) => n + p.skipped[k], 0), text: parts.map(([k, f]) => f(p.skipped[k])).join(', ') }
}

export const bulkPreviewKey = (assignmentId: string) => ['review', 'queue', assignmentId, 'bulk', 'ready'] as const

/**
 * Round 12B #8: one bulk release, "Release N results", where N is the server's "Ready to release" list. The confirm
 * says what stays behind and why (server counts, one reason each), release now or after the deadline, and what
 * release means. There is no "release everything" shortcut: flagged, low/medium confidence, off-topic and manual
 * reviews go out one by one.
 */
export default function BulkRelease({
  assignmentId,
  deadline,
  concernDays,
  size = 'sm',
  hideWhenNothingWaits = true,
}: {
  assignmentId: string
  deadline: string | null
  concernDays?: number | null
  size?: 'sm' | 'default'
  hideWhenNothingWaits?: boolean
}) {
  const early = !!deadline && Date.now() < Date.parse(deadline)
  const qc = useQueryClient()
  const plan = useQuery({ queryKey: bulkPreviewKey(assignmentId), queryFn: () => api<BulkPreview>(`/faculty/review/assignments/${assignmentId}/release?mode=ready`) })
  // Round 5 P2-13: the plan is frozen when the dialog opens: a refetch must not change the numbers on screen.
  // The ids sent are the ones shown; the server releases only those still eligible.
  const [frozen, setFrozen] = useState<BulkPreview | null>(null)
  const p = plan.data
  if (!p) return null
  const behind = needsYouText(p)
  if (p.count === 0 && hideWhenNothingWaits) {
    if (!behind.count) return null
    // Something waits but nothing can go out in bulk: say why instead of a dead button.
    return (
      <Button size={size} variant="outline" disabled title={`Nothing is ready to release. ${behind.count} need${behind.count === 1 ? 's' : ''} individual review (${behind.text}).`}>
        <Send className="size-4" /> Release 0 results
      </Button>
    )
  }

  async function run(when: 'now' | 'after_deadline') {
    if (!frozen) return
    try {
      const r = await api<{ released: number; failed: number; changed_since_preview: number }>(`/faculty/review/assignments/${assignmentId}/release`, {
        method: 'POST',
        body: JSON.stringify({ mode: 'ready', ids: frozen.ids, when }),
      })
      const extra = r.failed + r.changed_since_preview
      const done = when === 'after_deadline' && deadline ? `scheduled for ${formatIst(deadline)}` : 'released'
      toast.success(`${r.released} ${r.released === 1 ? 'result' : 'results'} ${done}${extra ? `. ${extra} changed in the meantime and stayed in the queue.` : ''}`)
      // The queue, its counts, Today and the assignment lists all read again.
      await Promise.all([qc.invalidateQueries({ queryKey: ['review'] }), qc.invalidateQueries({ queryKey: ['faculty'] })])
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't release the results. Try again.")
      throw e
    }
  }

  const sel = frozen
  const n = sel?.count ?? 0
  const selBehind = sel ? needsYouText(sel) : { count: 0, text: '' }
  const results = (k: number) => `${k} ${k === 1 ? 'result' : 'results'}`
  return (
    <>
      <Button size={size} variant={size === 'sm' ? 'outline' : 'default'} disabled={p.count === 0} onClick={() => setFrozen(p)}>
        <Send className="size-4" /> Release {results(p.count)}
      </Button>
      <ConfirmDialog
        open={!!sel}
        onOpenChange={(o) => !o && setFrozen(null)}
        title={`Release ${results(n)}?`}
        description={
          sel && (
            <span className="flex flex-col gap-2" data-testid="bulk-confirm">
              <span className="font-medium text-foreground" data-testid="bulk-summary">
                Release {results(n)}
                {selBehind.count > 0 && ` · Needs individual review: ${selBehind.count} (${selBehind.text})`}
              </span>
              {sel.skipped.not_ready > 0 && <span>{sel.skipped.not_ready} still being evaluated: not included.</span>}
              <span>Only results ready to release go out: AI drafts with high confidence and no flags, and the ones you reviewed (off-topic work excepted).</span>
              <span>
                {releaseMeans(concernDays, true)} {AFTER_RELEASE}
              </span>
              {!!sel.closes_resubmission && (
                <span className="rounded-lg border border-[#FDE68A] bg-[#FEF3C7] px-3 py-2 text-[#92400E]" data-testid="closes-resubmission">
                  {sel.closes_resubmission} {sel.closes_resubmission === 1 ? 'student' : 'students'} can no longer resubmit after this.
                </span>
              )}
              {early && deadline && (
                <span className="rounded-lg border border-[#FDE68A] bg-[#FEF3C7] px-3 py-2 text-[#92400E]">
                  The deadline is {formatIst(deadline)}. Releasing now may hint at answers for students who haven't submitted. Release after the deadline to keep it fair.
                </span>
              )}
            </span>
          )
        }
        confirmLabel={early ? `Release ${n} now` : `Release ${n}`}
        onConfirm={() => run('now')}
        secondary={early ? { label: 'Release after the deadline', onConfirm: () => run('after_deadline') } : undefined}
      />
    </>
  )
}
