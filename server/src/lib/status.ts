/**
 * Round 10: the one place that says where a submission is in its lifecycle. Every count that says
 * "waiting for review", "evaluation failed", "reviewed" or "released" (admin reports, faculty Today,
 * the review queue, analytics) reads these lists, so two screens can never disagree.
 *
 *   processing        submitted, processing, ready_for_evaluation, evaluating   (our pipeline is working)
 *   waiting           ai_draft_ready, under_review, needs_manual_review, manual_review   (a faculty member must act)
 *     of which failed needs_manual_review, manual_review   (we could not read or evaluate it; shown as "Evaluation failed")
 *   reviewed          reviewed   (saved by faculty, not released yet)
 *   scheduled         any of the above with a release time set (released by the scheduler at the deadline)
 *   released          released
 *
 * "Waiting for review" includes the AI drafts, the flagged ones and the failed ones; it leaves out processing,
 * reviewed, scheduled and released. Failed evaluations are also counted on their own.
 */
export const PROCESSING_STATUSES = ['submitted', 'processing', 'ready_for_evaluation', 'evaluating'] as const;
export const FAILED_STATUSES = ['needs_manual_review', 'manual_review'] as const;
export const WAITING_STATUSES = ['ai_draft_ready', 'under_review', ...FAILED_STATUSES] as const;
/** Statuses the review workspace can open (waiting + reviewed). */
export const REVIEWABLE_STATUSES = [...WAITING_STATUSES, 'reviewed'] as const;

export type ReviewState = 'processing' | 'waiting' | 'reviewed' | 'scheduled' | 'released' | 'none';

const has = (list: readonly string[], s: string | null | undefined) => !!s && list.includes(s);

/**
 * Where one (latest) submission stands. `releaseAt` is the evaluation's scheduled release time (null when none).
 * A scheduled release is out of every queue: nobody has to act on it any more.
 */
export function reviewState(status: string | null | undefined, releaseAt?: string | Date | null): ReviewState {
  if (!status) return 'none';
  if (status === 'released') return 'released';
  if (releaseAt) return 'scheduled';
  if (has(WAITING_STATUSES, status)) return 'waiting';
  if (status === 'reviewed') return 'reviewed';
  if (has(PROCESSING_STATUSES, status)) return 'processing';
  return 'none';
}

/** Waiting for review and failed: we could not evaluate it, a faculty member marks it by hand. */
export function isFailedEvaluation(status: string | null | undefined, releaseAt?: string | Date | null): boolean {
  return has(FAILED_STATUSES, status) && reviewState(status, releaseAt) === 'waiting';
}

/** SQL list literal for an `in (...)` clause, e.g. sqlList(WAITING_STATUSES) -> 'ai_draft_ready', ... */
export const sqlList = (list: readonly string[]) => list.map((s) => `'${s}'`).join(', ');
