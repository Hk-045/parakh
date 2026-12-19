// Run: node client/src/lib/sentence.test.ts (Node strips the types). Headline of a criterion reason.
import { reasonHeadline, splitFirstSentence } from './sentence.ts'

declare const process: { exit(code: number): never }
let failures = 0
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  (${detail})`}`)
}

check('first sentence split keeps decimals', splitFirstSentence('Partial: 6.5 of 10 marks. Rest here.')[0] === 'Partial: 6.5 of 10 marks.')
const a = reasonHeadline('Partial: Q1 to Q3 use clean joins and correct GROUP BY, but Q4 sums every year instead of only 2024. Q5 is fine.', false)
check('"but" part becomes the headline, level kept', a.head === 'Partial: Q4 sums every year instead of only 2024.', a.head)
check('show more keeps the full reason', a.rest.startsWith('Partial: Q1 to Q3'), a.rest)
const b = reasonHeadline("Partial: Q4's year filter compares text to a number, so it returns no rows. The joins are right.", false)
check('already leads with the deduction: unchanged', b.head === "Partial: Q4's year filter compares text to a number, so it returns no rows.", b.head)
const c = reasonHeadline('Full: All five queries give the right result. However, Q2 could be shorter.', true)
check('full marks: first sentence stays positive', c.head === 'Full: All five queries give the right result.', c.head)
const d = reasonHeadline('Partial: The EDA covers churn rate and tenure. However, the charges histogram has no axis labels.', false)
check('"However" in a later sentence becomes the headline', d.head === 'Partial: The charges histogram has no axis labels.', d.head)
const e = reasonHeadline('Missing: No README run steps were found.', false)
check('no cut word: first sentence', e.head === 'Missing: No README run steps were found.' && e.rest === '', e.head)
const f = reasonHeadline('Partial: Good structure overall except the routes file, which mixes auth and CRUD handlers.', false)
check('"except" clause becomes the headline', f.head === 'Partial: The routes file, which mixes auth and CRUD handlers.', f.head)
const g = reasonHeadline('Partial: Data cleaning handles blanks and trims names. Several totals are typed numbers.', false, 'every value on the Summary sheet is typed in, not calculated')
check('lost_because is the headline (level kept), full reason after it', g.head === 'Partial: Every value on the Summary sheet is typed in, not calculated.' && g.rest.startsWith('Data cleaning'), `${g.head} | ${g.rest}`)
const h = reasonHeadline('Full: All five queries give the right result.', true, 'ignored at full marks')
check('full marks ignore lost_because', h.head === 'Full: All five queries give the right result.', h.head)

// Round 3 P2-10: a redacted reason equal to its redacted "lost because" shows once.
const dup = reasonHeadline("Partial: Q4's output differs from the expected result; the exact values open after the deadline.", false, "Q4's output differs from the expected result; the exact values open after the deadline.")
check('detail equal to the headline is not shown again', dup.rest === '' && dup.head.startsWith("Partial: Q4's output differs"), JSON.stringify(dup))
const keep = reasonHeadline('Partial: Q4 sums every year. The joins are right.', false, 'Q4 sums every year')
check('a longer detail stays', keep.rest === 'Q4 sums every year. The joins are right.', JSON.stringify(keep))
if (failures) {
  console.log(`${failures} check(s) failed`)
  process.exit(1)
}
console.log('All headline checks passed')
