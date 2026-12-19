// Run: node client/src/lib/deadline.test.ts (Node strips the types). Deadline rule around the cutoff.
import { calendarDays, defaultIstDeadline, formatIst, formatIstDate, istClock, istInputToIso, isoToIstInput, relativeDeadline } from './deadline.ts'

declare const process: { exit(code: number): never; env: Record<string, string | undefined>; argv: string[]; execPath: string }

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

// Audit P1-6: one submission's time is the same on the receipt (formatIst), the timeline (istClock) and the lists
// (formatIstDate), whatever the viewer's own time zone is (npm run test:deadline runs this file under several TZ).
const submitted = '2026-12-19T05:19:44.848Z' // 10:49:44 in India
const receipt = formatIst(submitted)
const timeline = istClock(submitted)
check(`receipt, timeline and list agree (TZ=${process.env.TZ ?? 'system'})`,
  receipt === '19 Dec, 10:49 IST' && timeline === '10:49:44' && formatIstDate(submitted) === '19 Dec' && receipt.includes(timeline.slice(0, 5)),
  `${receipt} · ${timeline} · ${formatIstDate(submitted)}`)
check('a date with the year', formatIstDate(submitted, true) === '19 Dec 2026', formatIstDate(submitted, true))
check('no "am/pm" format anywhere: 24-hour IST', !/am|pm/i.test(formatIst('2026-12-25T18:29:00Z')) && formatIst('2026-12-25T18:29:00Z') === '25 Dec, 23:59 IST', formatIst('2026-12-25T18:29:00Z'))

// Audit P1-7: the faculty's deadline input is read as IST, whatever the browser's zone (this file also runs under UTC/US/Tokyo).
const typed = istInputToIso('2026-12-26T23:59')
check(`deadline input "26 Dec, 23:59" saves as 23:59 IST (TZ=${process.env.TZ ?? 'system'})`, typed === '2026-12-26T18:29:00.000Z', String(typed))
check('…and shows back as the same IST time', !!typed && formatIst(typed) === '26 Dec, 23:59 IST' && isoToIstInput(typed) === '2026-12-26T23:59', typed ? formatIst(typed) : '')
check('a malformed input is refused, not guessed', istInputToIso('26/12/2026') === null)
check('default deadline: 7 days on, 23:59 IST', defaultIstDeadline(at('2026-12-19T22:00:00+05:30')) === '2026-12-26T23:59' && defaultIstDeadline(at('2026-12-19T20:00:00Z')) === '2026-12-27T23:59',
  defaultIstDeadline(at('2026-12-19T22:00:00+05:30')))

// One helper everywhere: no screen formats a date by itself (that is how the 5:30 hour gap crept in).
const { readdirSync, readFileSync, statSync } = await import(/* node */ 'node:' + 'fs')
const { join } = await import(/* node */ 'node:' + 'path')
const strays: string[] = []
const walk = (dir: string) => {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f)
    if (statSync(p).isDirectory()) walk(p)
    else if (/\.(ts|tsx)$/.test(f) && !/deadline(\.test)?\.ts$/.test(f) && /toLocale(Date|Time)?String\(/.test(readFileSync(p, 'utf8'))) strays.push(p)
  }
}
walk(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
check('every date on screen goes through lib/deadline.ts', strays.length === 0, strays.join(', '))

// The same file again under other viewer time zones (a judge's laptop may be on UTC or US time).
if (!process.env.DEADLINE_CHILD) {
  const { spawnSync } = await import(/* node */ 'node:' + 'child_process')
  for (const tz of ['UTC', 'America/Los_Angeles', 'Asia/Tokyo']) {
    const r = spawnSync(process.execPath, [process.argv[1]], { env: { ...process.env, TZ: tz, DEADLINE_CHILD: '1' }, encoding: 'utf8' })
    const bad = (r.stdout ?? '').split('\n').filter((l: string) => l.startsWith('FAIL'))
    check(`all checks pass with TZ=${tz}`, r.status === 0, bad.join(' | ') || r.stderr)
  }
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll deadline checks passed')
process.exit(failures ? 1 : 0)
