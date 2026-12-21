/**
 * Round 11 #1: "Where you lost marks" on the student result. Pure (no @/ imports) so lostMarks.test.ts runs
 * with tsx. Nothing here invents text: deductions come from the final awarded skill marks (max − awarded),
 * the late penalty from the stored penalty, and "How to improve" only reuses the result's own improvement lines.
 */

export interface LostCriterion {
  criterion_id: string
  name: string
  marks: number
  max_marks: number
  reason?: string | null
  lost_because?: string | null
}

export interface LostInput {
  criteria: LostCriterion[]
  total: number
  max_total: number
  penalty_applied: number
  total_after_penalty: number
}

export type LostMarks =
  | { ok: true; items: { criterion_id: string; lost: number }[]; skillsLost: number; penalty: number; totalLost: number }
  | { ok: false; why: string }

const EPS = 0.01
const near = (a: number, b: number) => Math.abs(a - b) < EPS
const round2 = (n: number) => Math.round(n * 100) / 100
const num = (n: unknown) => typeof n === 'number' && Number.isFinite(n)

/**
 * One deduction per skill, largest first (ties: the smaller share of its marks first, then rubric order).
 * Shown only when everything adds up: Σ max = max total, Σ awarded = total, total − penalty = final score.
 * Anything else → { ok: false } and the page keeps its existing breakdown.
 */
export function lostMarks(r: LostInput): LostMarks {
  if (!r.criteria.length) return { ok: false, why: 'no skills' }
  if (![r.total, r.max_total, r.penalty_applied, r.total_after_penalty].every(num)) return { ok: false, why: 'missing totals' }
  for (const c of r.criteria) {
    if (!num(c.marks) || !num(c.max_marks)) return { ok: false, why: `${c.name}: marks missing` }
    if (c.marks < -EPS || c.marks > c.max_marks + EPS) return { ok: false, why: `${c.name}: ${c.marks} outside 0–${c.max_marks}` }
  }
  const sumMax = r.criteria.reduce((s, c) => s + c.max_marks, 0)
  const sumMarks = r.criteria.reduce((s, c) => s + c.marks, 0)
  if (!near(sumMax, r.max_total)) return { ok: false, why: `skill maximums add to ${round2(sumMax)}, not ${r.max_total}` }
  if (!near(sumMarks, r.total)) return { ok: false, why: `skill marks add to ${round2(sumMarks)}, not ${r.total}` }
  if (r.penalty_applied < -EPS) return { ok: false, why: 'negative penalty' }
  if (!near(r.total - r.penalty_applied, r.total_after_penalty)) return { ok: false, why: `${r.total} − ${r.penalty_applied} ≠ ${r.total_after_penalty}` }

  const items = r.criteria
    .map((c, i) => ({ criterion_id: c.criterion_id, lost: round2(c.max_marks - c.marks), share: c.max_marks > 0 ? c.marks / c.max_marks : 1, i }))
    .filter((x) => x.lost >= EPS)
    .sort((a, b) => b.lost - a.lost || a.share - b.share || a.i - b.i)
    .map(({ criterion_id, lost }) => ({ criterion_id, lost }))
  const skillsLost = round2(items.reduce((s, x) => s + x.lost, 0))
  const penalty = round2(Math.max(0, r.penalty_applied))
  const totalLost = round2(skillsLost + penalty)
  if (!near(totalLost, r.max_total - r.total_after_penalty)) return { ok: false, why: `deductions ${totalLost} ≠ ${round2(r.max_total - r.total_after_penalty)}` }
  return { ok: true, items, skillsLost, penalty, totalLost }
}

const STOP = new Set(
  'the a an and or of to in on for with your you is are was were be been this that these those it its as at by from not but only all any each more most into than then also use used using some their there which what when where how should could would make made add data marks mark work answer answers question questions'.split(
    ' ',
  ),
)
const words = (t: string) =>
  new Set(
    t
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !STOP.has(w))
      .map((w) => w.replace(/(ies|es|s)$/, '')),
  )
const labels = (t: string) => new Set((t.match(/\bQ\d+\b/gi) ?? []).map((x) => x.toUpperCase()))

/**
 * Each improvement line from the result's own feedback goes to at most one skill that lost marks: the one it
 * clearly refers to (a shared question label such as Q4, or words of the skill's name / what cost the marks).
 * No clear single match → it stays in the general list. Lines are never rewritten.
 */
export function matchImprovements(improvements: string[], lost: LostCriterion[]): { byCriterion: Map<string, string[]>; rest: string[] } {
  const byCriterion = new Map<string, string[]>()
  const rest: string[] = []
  const prof = lost.map((c) => ({
    id: c.criterion_id,
    name: words(c.name),
    why: words(`${c.lost_because ?? ''}`),
    q: labels(`${c.lost_because ?? ''} ${c.reason ?? ''}`),
  }))
  for (const line of improvements) {
    const w = words(line)
    const q = labels(line)
    const scored = prof
      .map((p) => {
        let s = 0
        for (const x of q) if (p.q.has(x)) s += 3
        for (const x of w) {
          if (p.name.has(x)) s += 2
          else if (p.why.has(x)) s += 1
        }
        return { id: p.id, s }
      })
      .sort((a, b) => b.s - a.s)
    const best = scored[0]
    if (best && best.s >= 3 && (scored.length < 2 || best.s > scored[1].s)) {
      const list = byCriterion.get(best.id) ?? []
      if (list.length < 2) {
        byCriterion.set(best.id, [...list, line])
        continue
      }
    }
    rest.push(line)
  }
  return { byCriterion, rest }
}

const GENERIC = /^(?:overall,?\s*)?(?:good|great|nice|excellent|solid|decent|fine)\s+(?:work|job|effort|attempt|submission)\b[.!]*$|^well done[.!]*$/i

/** "What you did well": at most 3, specific ones only (no bare "Good work"). Text unchanged. */
export function specificStrengths(strengths: string[], max = 3): string[] {
  return strengths
    .map((s) => s.trim())
    .filter((s) => s && !GENERIC.test(s) && s.split(/\s+/).length >= 4)
    .slice(0, max)
}
