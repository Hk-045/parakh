// Run: npm run test:lost -w client. Round 11 #1: "Where you lost marks" reconciles with the score, or hides.
import { feedbackPoints, lostMarks, matchImprovements, specificStrengths, type LostCriterion } from './lostMarks'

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

// Round 11.1 (a): the live case, Harish's "QA20 · Excel reconciliation" (submission 2860ab1d…). Text as stored.
{
  const xl: LostCriterion[] = [
    {
      criterion_id: 'formulas', name: 'Formulas', marks: 4, max_marks: 6,
      lost_because: 'Incorrect number: Total revenue is 8,626,150, should be 11,585,000; SUM(B14:D14) omits West column E.',
      reason: 'Partial: Total revenue in Calc!I2 is =SUM(B14:D14), which leaves out West (E14), so it shows 8,626,150 instead of 11,585,000.',
      evidence: [{ sheet: 'Calc', cell: 'I2' }],
    },
    {
      criterion_id: 'summary', name: 'Revenue summary', marks: 3, max_marks: 4,
      lost_because: 'Calc!D12 is a typed number inside the SUMIFS grid instead of a formula.',
      reason: 'Partial: Calc!D12 (East, 2024-11) is a typed number while every other cell in the grid is a SUMIFS formula. Its grand total F14 equals the expected 11,585,000.',
      evidence: [{ sheet: 'Calc', cell: 'D12' }, { sheet: 'Calc', cell: 'B2' }, { sheet: 'Calc', cell: 'F14' }],
    },
    {
      criterion_id: 'charts', name: 'Charts and layout', marks: 2.5, max_marks: 4,
      lost_because: 'The region bar chart has no title and no axis titles.',
      evidence: [],
    },
  ]
  const live = [
    'Change Calc!I2 to =SUM(B14:E14) or =F14 so total revenue includes West (11,585,000).',
    'Replace the typed value in Calc!D12 with the same SUMIFS formula used in the rest of column D.',
    "Give the bar chart a title such as 'Revenue by region 2024' and label both axes.",
    'Add Top region to the Dashboard KPI row, and add figures to the East and May insights (e.g. East ₹33.8 lakh).',
  ]
  const r = matchImprovements(live, xl)
  check('(a) live: the Calc!I2 fix goes to Formulas', JSON.stringify(r.byCriterion.get('formulas')) === JSON.stringify([live[0]]), JSON.stringify([...r.byCriterion]))
  check('(a) live: Revenue summary gets only the D12 fix', JSON.stringify(r.byCriterion.get('summary')) === JSON.stringify([live[1]]), JSON.stringify([...r.byCriterion]))
  check('(a) live: the chart fix goes to Charts and layout', JSON.stringify(r.byCriterion.get('charts')) === JSON.stringify([live[2]]))
  check('(a) live: the line with no place and no clear skill stays general', r.rest.length === 1 && r.rest[0] === live[3], JSON.stringify(r.rest))
  check('(a) every line shows once', [...r.byCriterion.values()].flat().length + r.rest.length === live.length)
}

// (b) notebook: "cell 14" goes to the skill whose evidence cites cell 14 (either citation form).
{
  const nb: LostCriterion[] = [
    { criterion_id: 'model', name: 'Model building', marks: 3, max_marks: 5, lost_because: 'The scaler is fitted on all the data before the split.', evidence: [{ cell: '14' }] },
    { criterion_id: 'eda', name: 'Exploratory analysis', marks: 2, max_marks: 4, lost_because: 'No plot of the target distribution.', evidence: [{ file: 'cell 7', line_start: 1, line_end: 4 }] },
  ]
  const imp = ['In cell 14, fit the scaler on the training split only, then transform the test split.', 'Add a histogram of the target in cell 7 to show the class balance.']
  const r = matchImprovements(imp, nb)
  check('(b) notebook: the cell 14 line goes to the skill citing cell 14', JSON.stringify(r.byCriterion.get('model')) === JSON.stringify([imp[0]]), JSON.stringify([...r.byCriterion]))
  check('(b) notebook: {file: "cell 7"} counts as cell 7', JSON.stringify(r.byCriterion.get('eda')) === JSON.stringify([imp[1]]), JSON.stringify([...r.byCriterion]))
}

// (c) ambiguous → no skill (stays in the general list); a place no losing skill cites → no skill, no word guess.
{
  const two: LostCriterion[] = [
    { criterion_id: 'x', name: 'Formulas', marks: 1, max_marks: 2, lost_because: 'Calc!B5 is typed.', evidence: [{ sheet: 'Calc', cell: 'B5' }] },
    { criterion_id: 'y', name: 'Revenue summary', marks: 1, max_marks: 2, lost_because: 'The grid total in Calc!B5 is wrong.', evidence: [{ sheet: 'Calc', cell: 'B5' }] },
  ]
  const r1 = matchImprovements(['Fix Calc!B5 so it is a formula.'], two)
  check('(c) a place cited by two skills → no skill', r1.byCriterion.size === 0 && r1.rest.length === 1, JSON.stringify([...r1.byCriterion]))
  const r2 = matchImprovements(['Check the revenue summary formulas once more for every region.'], two)
  check('(c) words matching two skills → no skill', r2.byCriterion.size === 0 && r2.rest.length === 1, JSON.stringify([...r2.byCriterion]))
  const r3 = matchImprovements(['Format Dashboard!A8 as a heading so the formulas summary reads better.'], two)
  check('(c) a place no losing skill cites → no skill (no fallback to words)', r3.byCriterion.size === 0 && r3.rest.length === 1, JSON.stringify([...r3.byCriterion]))
  const files: LostCriterion[] = [
    { criterion_id: 'api', name: 'Routes', marks: 1, max_marks: 3, evidence: [{ file: 'server/routes/todos.js', line_start: 10, line_end: 30 }] },
    { criterion_id: 'val', name: 'Validation', marks: 1, max_marks: 3, evidence: [{ file: 'server/routes/todos.js', line_start: 40, line_end: 52 }] },
  ]
  const r4 = matchImprovements(['Validate the body in routes/todos.js:44 before saving.'], files)
  check('file:line picks the skill whose cited lines contain it', JSON.stringify(r4.byCriterion.get('val')) === JSON.stringify(['Validate the body in routes/todos.js:44 before saving.']), JSON.stringify([...r4.byCriterion]))
  const r5 = matchImprovements(['Split routes/todos.js into smaller modules.'], files)
  check('a file cited by two skills, no line → no skill', r5.byCriterion.size === 0, JSON.stringify([...r5.byCriterion]))
}

// Strengths: max 3, generic ones dropped, text unchanged.
const s = specificStrengths(['Good work.', 'Clean INNER JOINs between orders and customers in Q1–Q3.', 'Great job!', 'Correct GROUP BY on region in Q2.', 'Readable aliases on every column.', 'Sorted output by revenue as asked.'])
check('strengths: generic dropped, max 3, unchanged', s.length === 3 && s[0] === 'Clean INNER JOINs between orders and customers in Q1–Q3.' && !s.some((x) => /good work|great job/i.test(x)), JSON.stringify(s))

// Round 12D #12: nothing unique is dropped: short points stay, repeats and filler go, order kept.
{
  const all = feedbackPoints(['Good work.', 'Clean aliases.', 'Correct GROUP BY on region in Q2.', 'correct group by on region in Q2', 'Well done!', 'Sorted output by revenue as asked.', 'Readable aliases on every column.'])
  check('feedback points: short ones kept, repeats and filler dropped, order kept', JSON.stringify(all) === JSON.stringify(['Clean aliases.', 'Correct GROUP BY on region in Q2.', 'Sorted output by revenue as asked.', 'Readable aliases on every column.']), JSON.stringify(all))
  check('specificStrengths = the first 3 of the same list (the rest is "Show more")', JSON.stringify(specificStrengths(['Clean aliases.', 'A b c d.', 'E f g h.', 'I j k l.'])) === JSON.stringify(['Clean aliases.', 'A b c d.', 'E f g h.']))
}

console.log(failures ? `\n${failures} failed` : '\nAll passed')
process.exit(failures ? 1 : 0)
