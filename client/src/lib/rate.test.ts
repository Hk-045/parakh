// Round 12 #5: rates from raw counts, rounded once. Run: npm run test:rate -w client
import { ofText, pctText, ratePct, rateText } from './rate'
declare const process: { exit(code: number): never }

let failures = 0
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`)
}

check('26 of 34 → 76% (not 77%: no rounding to 76.5 first)', rateText(26, 34) === '76%', String(rateText(26, 34)))
check('the old double rounding would have said 77%', Math.round(Math.round((26 / 34) * 1000) / 10) === 77)
check('48 of 53 → 91%', rateText(48, 53) === '91%', String(rateText(48, 53)))
check('exactly 70%: 7 of 10 → 70 (exact, not 70.00000000000001)', ratePct(7, 10) === 70 && (7 * 100) / 10 === 70)
check('exactly 70%: 56 of 80 → 70', ratePct(56, 80) === 70)
check('zero expected → no rate (null), never 0%', ratePct(0, 0) === null && rateText(3, 0) === null)
check('late: 23 on time of 34 → 68%', rateText(23, 34) === '68%')
check('shared assignment counted once: 1 of 2 → 50%', rateText(1, 2) === '50%')
check('late enrollment does not lower the rate: 2 of 2 → 100%', rateText(2, 2) === '100%')
check('half rounds up: 1 of 8 = 12.5 → 13%', rateText(1, 8) === '13%')
check('an unrounded server percentage is rounded once', pctText(76.47058823529412) === '76%' && pctText(null) === null)
check('"72 of 82 submitted"', ofText(72, 82) === '72 of 82 submitted')

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll rate checks passed.')
process.exit(failures ? 1 : 0)
