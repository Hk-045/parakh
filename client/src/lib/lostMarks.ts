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
  /** The skill's citations (sheet/cell, notebook cell, file:line, question): used to place improvement lines */
  evidence?: LostEvidence[]
}

export interface LostEvidence {
  file?: string
  line_start?: number
  line_end?: number
  question?: string
  sheet?: string
  cell?: string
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

/** A place in the work: a spreadsheet cell, a notebook cell, a file (and line) or a SQL question. */
type Loc =
  | { k: 'xl'; sheet: string | null; cell: string }
  | { k: 'nb'; n: number }
  | { k: 'file'; name: string; from: number | null; to: number | null }
  | { k: 'q'; q: string }

const FILE_EXT = 'py|js|jsx|ts|tsx|ipynb|sql|md|json|html|css|java|go|rb|txt|env|ya?ml|toml|cfg|ini|sh'
const sheetName = (s: string) => s.replace(/^'|'$/g, '').trim().toLowerCase()
const base = (f: string) => f.replace(/\\/g, '/').split('/').pop()!.toLowerCase()

/**
 * Places named in a piece of text. Sheet-qualified cells (Calc!I2) win; bare cells (D12) count only when no
 * qualified one is named, and never inside a formula or a range (=SUM(B14:E14), =F14 are the fix, not the place).
 */
function locsIn(text: string): Loc[] {
  const out: Loc[] = []
  for (const m of text.matchAll(/('[^']+'|[A-Za-z_][\w]*)!\$?([A-Z]{1,3})\$?(\d+)\b/g)) out.push({ k: 'xl', sheet: sheetName(m[1]), cell: `${m[2]}${m[3]}` })
  if (!out.length) {
    const plain = text.replace(/=[^\s,;]+/g, ' ').replace(/\b[A-Z]{1,3}\d+:[A-Z]{1,3}\d+\b/g, ' ')
    for (const m of plain.matchAll(/\b([A-Z]{1,3})(\d+)\b/g)) if (m[1] !== 'Q') out.push({ k: 'xl', sheet: null, cell: `${m[1]}${m[2]}` })
  }
  for (const m of text.matchAll(/\bcell\s*#?\s*(\d+)\b/gi)) out.push({ k: 'nb', n: Number(m[1]) })
  for (const m of text.matchAll(new RegExp(`([\\w./-]+\\.(?:${FILE_EXT}))(?::(\\d+)(?:-(\\d+))?|,? line (\\d+))?\\b`, 'gi'))) {
    const from = m[2] ?? m[4]
    out.push({ k: 'file', name: base(m[1]), from: from ? Number(from) : null, to: m[3] ? Number(m[3]) : from ? Number(from) : null })
  }
  for (const m of text.matchAll(/\bQ(\d+)\b/g)) out.push({ k: 'q', q: `Q${m[1]}` })
  return out
}

/** Places a skill is about: its citations, and the places named in what cost the marks. */
function skillLocs(c: LostCriterion): Loc[] {
  const out: Loc[] = []
  for (const e of c.evidence ?? []) {
    if (e.question) out.push({ k: 'q', q: e.question.toUpperCase() })
    if (e.cell !== undefined && e.cell !== null && e.cell !== '') {
      const cell = String(e.cell).trim()
      if (/^\d+$/.test(cell)) out.push({ k: 'nb', n: Number(cell) })
      else out.push({ k: 'xl', sheet: e.sheet ? sheetName(e.sheet) : null, cell: cell.replace(/\$/g, '').toUpperCase() })
    }
    if (e.file) {
      const nb = /^cell\s*(\d+)$/i.exec(e.file.trim())
      if (nb) out.push({ k: 'nb', n: Number(nb[1]) })
      else out.push({ k: 'file', name: base(e.file), from: e.line_start ?? null, to: e.line_end ?? e.line_start ?? null })
    }
  }
  if (c.lost_because) out.push(...locsIn(c.lost_because))
  return out
}

function same(a: Loc, b: Loc): boolean {
  if (a.k === 'xl' && b.k === 'xl') return a.cell === b.cell && (a.sheet === null || b.sheet === null || a.sheet === b.sheet)
  if (a.k === 'nb' && b.k === 'nb') return a.n === b.n
  if (a.k === 'q' && b.k === 'q') return a.q === b.q
  if (a.k === 'file' && b.k === 'file') {
    if (a.name !== b.name) return false
    if (a.from === null || b.from === null) return true
    return a.from <= (b.to ?? b.from) && b.from <= (a.to ?? a.from)
  }
  return false
}

/**
 * Round 11.1: each improvement line from the result's own feedback goes to at most one skill that lost marks.
 * 1. By place first: the cell / sheet / notebook cell / file:line / Q-number it names, against each skill's
 *    citations and "lost because". Exactly one skill → there; several → none; a place that belongs to no skill
 *    that lost marks → none (no guessing by words).
 * 2. Only when it names no place: by words (a skill's name or what cost the marks, quoted examples ignored);
 *    one skill scoring 3+ while every other scores at most 1 → there, otherwise none.
 * A line placed nowhere stays in the general "Also improve next" list. A line in the wrong skill is worse than
 * none, so every doubt keeps it out. Lines are never rewritten.
 */
export function matchImprovements(improvements: string[], lost: LostCriterion[]): { byCriterion: Map<string, string[]>; rest: string[] } {
  const byCriterion = new Map<string, string[]>()
  const rest: string[] = []
  const prof = lost.map((c) => ({ id: c.criterion_id, locs: skillLocs(c), name: words(c.name), why: words(`${c.lost_because ?? ''}`) }))
  for (const line of improvements) {
    const places = locsIn(line)
    let target: string | null = null
    if (places.length) {
      const hits = prof.filter((p) => places.some((l) => p.locs.some((x) => same(l, x))))
      target = hits.length === 1 ? hits[0].id : null
    } else {
      // Quoted text is an example (a chart title, a value), not a reference to a skill.
      const w = words(line.replace(/'[^']*'|"[^"]*"|‘[^’]*’|“[^”]*”/g, ' '))
      const scored = prof
        .map((p) => {
          let s = 0
          for (const x of w) s += p.name.has(x) ? 2 : p.why.has(x) ? 1 : 0
          return { id: p.id, s }
        })
        .sort((a, b) => b.s - a.s)
      // One clear skill: 3 or more, and no other skill named or matched twice (2+). Otherwise ambiguous.
      target = scored[0] && scored[0].s >= 3 && !scored.slice(1).some((x) => x.s >= 2) ? scored[0].id : null
    }
    const list = target ? (byCriterion.get(target) ?? []) : null
    if (target && list && list.length < 2) byCriterion.set(target, [...list, line])
    else rest.push(line)
  }
  return { byCriterion, rest }
}

const GENERIC = /^(?:overall,?\s*)?(?:good|great|nice|excellent|solid|decent|fine)\s+(?:work|job|effort|attempt|submission)\b[.!]*$|^well done[.!]*$/i

/** "What you did well": at most 3, specific ones only (no bare "Good work"). Text unchanged. */
export function specificStrengths(strengths: string[], max = 3): string[] {
  return feedbackPoints(strengths).slice(0, max)
}

/**
 * Round 12D #12: every distinct point, in order: pure filler ("Good work.") and exact repeats go, nothing else.
 * The result page shows the first few and keeps the rest one click away ("Show N more"), never dropped.
 */
export function feedbackPoints(points: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of points) {
    const t = raw.trim()
    const key = t.toLowerCase().replace(/[\s.!]+$/g, '').replace(/\s+/g, ' ')
    if (!t || GENERIC.test(t) || seen.has(key)) continue
    seen.add(key)
    out.push(t)
  }
  return out
}
