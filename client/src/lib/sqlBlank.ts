/**
 * Round 14 A5: SQL questions left blank. A blank question is allowed (it gets no marks); all blank is not a
 * submission. The same words as the server's quick check (server/src/submissions/checks.ts blankQuestionsText).
 * No imports: tested on its own.
 */
export function blankLabels(labels: string[], answers: string[]): string[] {
  if (!answers.some((x) => (x ?? '').trim())) return []
  return labels.filter((_, i) => !(answers[i] ?? '').trim())
}

export function blankQuestionsText(labels: string[]): string {
  const list = labels.length < 2 ? labels[0] : `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`
  return `${list} ${labels.length === 1 ? 'is' : 'are'} blank. You can still submit; blank questions get no marks.`
}

/** One dialog before submitting with blank questions; a resubmit warning (reviewed result, late replace) rides along. */
export function blankConfirmText(labels: string[], extra: { scheduledReceipt?: string | null; lateReplace?: { receipt: string; pct: number } | null } = {}): string {
  const parts = [blankQuestionsText(labels)]
  if (extra.scheduledReceipt) parts.push(`Submitting again also cancels your reviewed result (receipt #${extra.scheduledReceipt}); the new submission is checked and reviewed from the start.`)
  if (extra.lateReplace) parts.push(`Your on-time submission #${extra.lateReplace.receipt} will be replaced by a late one (−${extra.lateReplace.pct}%).`)
  return parts.join(' ')
}
