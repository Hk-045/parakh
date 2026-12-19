// Run: node client/src/lib/deadline.test.ts (Node strips the types). Deadline rule around the cutoff.
import { calendarDays, formatIst, relativeDeadline } from './deadline.ts'

declare const process: { exit(code: number): never }

let failures = 0
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  (${detail})`}`)
}
const at = (s: string) => Date.parse(s) // ISO with offset
const deadline = '2026-12-22T23:59:00+05:30'

check('absolute: date, time and the zone written out', formatIst(deadline) === '22 Dec, 23:59 IST', formatIst(deadline))
check('absolute: the same moment from a UTC string', formatIst('2026-12-22T18:29:00Z') === '22 Dec, 23:59 IST')
check('one minute before the cutoff: still open, "today"', relativeDeadline(deadline, at('2026-12-22T23:58:00+05:30')).text === 'today, 23:59 IST')
check('at the exact cutoff minute: still open', relativeDeadline(deadline, at('2026-12-22T23:59:00+05:30')).passed === false)
check('one second after the cutoff: passed', relativeDeadline(deadline, at('2026-12-22T23:59:01+05:30')).passed === true)
check('just after the cutoff: "passed today"', relativeDeadline(deadline, at('2026-12-22T23:59:30+05:30')).text === 'passed today')
check('next morning: "passed yesterday"', relativeDeadline(deadline, at('2026-12-23T08:00:00+05:30')).text === 'passed yesterday')
check('the evening before: "tomorrow"', relativeDeadline(deadline, at('2026-12-21T22:00:00+05:30')).text === 'tomorrow, 23:59 IST')
// The bug: 2 days 23 hours away was "2 days" for faculty (calendar) and "3 days" for students (ceil). Now both use calendar days.
check('20 Dec 01:00 → 22 Dec 23:59 is "in 2 days" (calendar days, not rounded hours)', relativeDeadline(deadline, at('2026-12-20T01:00:00+05:30')).text === 'in 2 days')
check('20 Dec 23:58 → same answer later that day', relativeDeadline(deadline, at('2026-12-20T23:58:00+05:30')).text === 'in 2 days')
check('IST, not the viewer\'s clock: 21 Dec 19:00 UTC is already 22 Dec in India', calendarDays(Date.parse(deadline), at('2026-12-21T19:00:00Z')) === 0)
check('far away: a date, not a count', relativeDeadline(deadline, at('2026-12-01T10:00:00+05:30')).text === 'on 22 Dec')

console.log(failures ? `\n${failures} check(s) failed` : '\nAll deadline checks passed')
process.exit(failures ? 1 : 0)
