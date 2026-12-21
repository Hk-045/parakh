/**
 * Round 12 #5: one place that turns counts into a percentage for the admin screens, rounded ONCE, for display.
 * The server sends raw counts (and unrounded rates); rounding a rate that was already rounded to 0.1 turned
 * 26 of 34 (76.47%) into 76.5 and then "77%".
 */

/** Whole percent of num out of den, or null when there is nothing to count (never 0% for missing data). */
export function ratePct(num: number, den: number): number | null {
  if (!(den > 0)) return null
  // num * 100 / den is exact when the true value is whole (7 of 10 → 70, not 70.00000000000001).
  return Math.round((num * 100) / den)
}

/** "76%" from counts, or null. */
export function rateText(num: number, den: number): string | null {
  const p = ratePct(num, den)
  return p === null ? null : `${p}%`
}

/** "76%" from an unrounded percentage the server computed (averages, which have no single count), or null. */
export function pctText(n: number | null | undefined): string | null {
  return n === null || n === undefined ? null : `${Math.round(n)}%`
}

/** "72 of 82 submitted" */
export const ofText = (num: number, den: number, what = 'submitted') => `${num} of ${den} ${what}`
