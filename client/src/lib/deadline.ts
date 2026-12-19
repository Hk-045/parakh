/**
 * One deadline rule for every screen (faculty, student, tables). Deadlines are shown in India time
 * with the zone written out, and "in N days" counts calendar days in IST, so faculty and students
 * always see the same number. No imports: tested on its own (deadline.test.ts).
 */
const ZONE = 'Asia/Kolkata'
const DAY = 86_400_000

const dayKey = (t: number) => new Date(t).toLocaleDateString('en-CA', { timeZone: ZONE }) // YYYY-MM-DD in IST
/** Whole calendar days (IST) from `now` to `t`: 0 = same day, 1 = tomorrow, -1 = yesterday. */
export function calendarDays(t: number, now: number): number {
  return Math.round((Date.parse(dayKey(t)) - Date.parse(dayKey(now))) / DAY)
}

export const istTime = (t: number) => new Date(t).toLocaleTimeString('en-IN', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', hour12: false })
export const istDay = (t: number) => new Date(t).toLocaleDateString('en-IN', { timeZone: ZONE, day: 'numeric', month: 'short' })

/** "14:05:09": a pipeline/timeline clock, in IST like every other time on screen (never the browser's zone). */
export const istClock = (iso: string) =>
  new Date(Date.parse(iso)).toLocaleTimeString('en-GB', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })

/** "19 Dec" (or "19 Dec 2026"): a date on its own, in IST. */
export const formatIstDate = (iso: string, withYear = false) =>
  new Date(Date.parse(iso)).toLocaleDateString('en-IN', { timeZone: ZONE, day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' as const } : {}) })

/** "22 Dec, 23:59 IST": the exact moment, the same everywhere. */
export function formatIst(iso: string): string {
  const t = Date.parse(iso)
  return `${istDay(t)}, ${istTime(t)} IST`
}

/**
 * The relative part, one rounding rule (calendar days in IST):
 * "today, 23:59 IST" · "tomorrow, 23:59 IST" · "in 3 days" (2–7 days) · "on 24 Dec" (later) ·
 * "passed today" · "passed yesterday" · "passed 3 days ago". A deadline passes at its exact minute.
 */
export function relativeDeadline(iso: string, now: number): { text: string; passed: boolean; days: number } {
  const t = Date.parse(iso)
  const days = calendarDays(t, now)
  if (t < now) {
    const ago = -days
    return { text: ago <= 0 ? 'passed today' : ago === 1 ? 'passed yesterday' : `passed ${ago} days ago`, passed: true, days }
  }
  if (days === 0) return { text: `today, ${istTime(t)} IST`, passed: false, days }
  if (days === 1) return { text: `tomorrow, ${istTime(t)} IST`, passed: false, days }
  if (days <= 7) return { text: `in ${days} days`, passed: false, days }
  return { text: `on ${istDay(t)}`, passed: false, days }
}
