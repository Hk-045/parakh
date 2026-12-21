/**
 * The final total, as the server computes it (routes/review.ts buildFinal, routes/concerns.ts resolve):
 * sum the marks, take the late penalty off the sum, round to 2 places at each step.
 */
const round2 = (n: number) => Math.round(n * 100) / 100

export function finalTotal(marks: number[], penaltyPct: number) {
  const total = round2(marks.reduce((t, m) => t + m, 0))
  const pct = penaltyPct > 0 ? penaltyPct : 0
  const penalty = round2((total * pct) / 100)
  return { total, pct, penalty, after: round2(total - penalty) }
}
