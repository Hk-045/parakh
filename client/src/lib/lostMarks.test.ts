// Run: npm run test:lost -w client. Round 11 #1: "Where you lost marks" reconciles with the score, or hides.
import { lostMarks, matchImprovements, specificStrengths, type LostCriterion } from './lostMarks'

declare const process: { exit(code: number): never }
let failures = 0
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  (${detail})`}`)
}

const c = (id: string, name: string, marks: number, max: number, lost_because = '', reason = ''): LostCriterion => ({ criterion_id: id, name, marks, max_marks: max, lost_because, reason })
const crit = [
  c('a', 'Query correctness', 6, 10, "Q4's year filter compares text to a number, so it returns no rows."),
  c('b', 'Readability', 4.5, 5, 'Column aliases missing in Q2.'),
  c('c', 'Joins', 5, 5),
  c('d', 'Business insight', 3, 5, 'Insight on revenue trend is not backed by a number.'),
]

// Reconciles, no penalty.
const r1 = lostMarks({ criteria: crit, total: 18.5, max_total: 25, penalty_applied: 0, total_after_penalty: 18.5 })
check('reconciles: shown', r1.ok, JSON.stringify(r1))
if (r1.ok) {
  check('sorted by marks lost, largest first', r1.items.map((x) => x.criterion_id).join() === 'a,d,b', r1.items.map((x) => `${x.criterion_id}:${x.lost}`).join())
  check('full-marks skill not listed', !r1.items.some((x) => x.criterion_id === 'c'))
  check('one deduction per skill', new Set(r1.items.map((x) => x.criterion_id)).size === r1.items.length)
  check('deductions add up to max − score', r1.totalLost === 6.5 && r1.skillsLost === 6.5 && r1.penalty === 0, `${r1.totalLost}`)
}

// Late penalty applied on top of the skill marks: a separate line, counted once.
const r2 = lostMarks({ criteria: crit, total: 18.5, max_total: 25, penalty_applied: 1.85, total_after_penalty: 16.65 })
check('late penalty: separate, reconciles', r2.ok && r2.penalty === 1.85 && r2.skillsLost === 6.5 && r2.totalLost === 8.35, JSON.stringify(r2))

// Ties: same marks lost → the smaller share first.
const r3 = lostMarks({ criteria: [c('x', 'X', 8, 10), c('y', 'Y', 3, 5)], total: 11, max_total: 15, penalty_applied: 0, total_after_penalty: 11 })
check('tie on marks lost: smaller share first', r3.ok && r3.items.map((x) => x.criterion_id).join() === 'y,x', JSON.stringify(r3))

// Faculty edit already in the skill marks (final awarded) — counted once, from the awarded value.
const r4 = lostMarks({ criteria: [c('a', 'A', 9, 10), c('b', 'B', 5, 5)], total: 14, max_total: 15, penalty_applied: 0, total_after_penalty: 14 })
check('faculty-edited marks: deduction is max − awarded', r4.ok && r4.items[0].lost === 1)

// Fallbacks: does not reconcile → hidden (the existing breakdown stays).
const bad = [
  { label: 'skill marks do not add to the total', v: { criteria: crit, total: 19, max_total: 25, penalty_applied: 0, total_after_penalty: 19 } },
  { label: 'skill maximums do not add to the max', v: { criteria: crit, total: 18.5, max_total: 30, penalty_applied: 0, total_after_penalty: 18.5 } },
  { label: 'penalty does not match the final score', v: { criteria: crit, total: 18.5, max_total: 25, penalty_applied: 1, total_after_penalty: 18.5 } },
  { label: 'marks above the maximum', v: { criteria: [c('a', 'A', 12, 10)], total: 12, max_total: 10, penalty_applied: 0, total_after_penalty: 12 } },
  { label: 'no skills', v: { criteria: [], total: 0, max_total: 0, penalty_applied: 0, total_after_penalty: 0 } },
]
for (const b of bad) {
  const r = lostMarks(b.v)
  check(`fallback: ${b.label}`, !r.ok, JSON.stringify(r))
}

// Full marks → nothing to list.
const full = lostMarks({ criteria: [c('a', 'A', 10, 10), c('b', 'B', 5, 5)], total: 15, max_total: 15, penalty_applied: 0, total_after_penalty: 15 })
check('full marks: no items (section hidden)', full.ok && full.items.length === 0)

// Improvements: placed under a skill only on a clear match, text unchanged; the rest stays general.
const imp = [
  'In Q4, compare the year as a number (WHERE year = 2024) so the filter returns rows.',
  'Give every column a clear alias so the readability of results improves.',
  'Keep practising.',
]
const m = matchImprovements(imp, crit.filter((x) => x.marks < x.max_marks))
check('improvement with Q4 goes to the skill whose loss names Q4', m.byCriterion.get('a')?.[0] === imp[0], JSON.stringify([...m.byCriterion]))
check('improvement naming the skill goes to it', m.byCriterion.get('b')?.[0] === imp[1], JSON.stringify([...m.byCriterion]))
check('no clear match stays general', m.rest.length === 1 && m.rest[0] === imp[2], JSON.stringify(m.rest))
check('no improvement for a skill → none invented', !m.byCriterion.has('d'))

// Strengths: max 3, generic ones dropped, text unchanged.
const s = specificStrengths(['Good work.', 'Clean INNER JOINs between orders and customers in Q1–Q3.', 'Great job!', 'Correct GROUP BY on region in Q2.', 'Readable aliases on every column.', 'Sorted output by revenue as asked.'])
check('strengths: generic dropped, max 3, unchanged', s.length === 3 && s[0] === 'Clean INNER JOINs between orders and customers in Q1–Q3.' && !s.some((x) => /good work|great job/i.test(x)), JSON.stringify(s))

console.log(failures ? `\n${failures} failed` : '\nAll passed')
process.exit(failures ? 1 : 0)
