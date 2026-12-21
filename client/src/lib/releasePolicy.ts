/**
 * Round 12B #6: what release means, said the same way everywhere (one release, bulk, scheduled, re-release).
 * The policy itself lives on the server (routes/review.ts, routes/concerns.ts):
 *  - Release: the student sees marks and feedback, gets a notification, and the concern window opens.
 *  - After release the faculty can still change marks: Edit marks, Save changes, then Re-release (the student is
 *    notified and sees "Updated"). The concern window is not restarted.
 *  - The student can ask for a review (a concern) while the window is open; the faculty's answer may change marks.
 *  - "Release after the deadline" holds the result until the deadline; it can be cancelled until then.
 */
const days = (n: number | null | undefined) => {
  const d = Number(n ?? 7)
  return `${d} ${d === 1 ? 'day' : 'days'}`
}

/** One sentence: what the student gets on release. */
export const releaseMeans = (concernDays: number | null | undefined, many = false) =>
  `${many ? 'Each student sees their' : 'The student sees their'} marks and feedback now, with a notification, and can ask for a review within ${days(concernDays)}.`

/** One sentence: how marks change after release. */
export const AFTER_RELEASE = 'You can still change a released result later: Edit marks, then Re-release (the student is notified).'

/** For a scheduled release. */
export const scheduledMeans = (when: string) => `Results stay hidden until ${when}, then go out automatically. You can cancel before then.`
