import { mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test, type Page } from '@playwright/test'

// Round 6: before/after screenshots of each screen at 1280 and 390 px, and the student mobile overflow check
// (390 and 375). Runs only with SHOTS=<folder name under docs/ui-round6>, e.g. SHOTS=before; read-only.
const OUT = process.env.SHOTS
const SERVER = fileURLToPath(new URL('../../server', import.meta.url))
const DOCS = fileURLToPath(new URL('../../docs/ui-round6', import.meta.url))
const serverEnv = Object.fromEntries(
  readFileSync(`${SERVER}/.env`, 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
)
const API = (process.env.E2E_API ?? 'http://localhost:4011').replace(/\/$/, '')

test.skip(!OUT, 'set SHOTS=<folder> to take screenshots')
test.describe.configure({ mode: 'serial' })

async function login(page: Page, email: string) {
  await page.goto('/')
  await page.getByRole('button', { name: 'Sign in with email' }).click()
  await page.getByRole('textbox', { name: 'Email' }).fill(email)
  await page.locator('#password').fill(serverEnv.DEMO_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL((u) => u.pathname !== '/')
}
async function token(page: Page) {
  return page.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => x.endsWith('-auth-token'))
    return k ? (JSON.parse(localStorage.getItem(k)!) as { access_token: string }).access_token : ''
  })
}
async function get<T>(page: Page, path: string): Promise<T> {
  return (await (await fetch(`${API}/api${path}`, { headers: { Authorization: `Bearer ${await token(page)}` } })).json()) as T
}

/** Settles the page (no skeleton, no spinner), then 1280 and 390 shots (full page). */
async function shoot(page: Page, name: string, url: string, widths = [1280, 375]) {
  mkdirSync(`${DOCS}/${OUT}`, { recursive: true })
  for (const w of widths) {
    await page.setViewportSize({ width: w, height: w > 500 ? 800 : 844 })
    await page.goto(url)
    await page.waitForLoadState('networkidle').catch(() => undefined)
    await page.waitForTimeout(800)
    await page.screenshot({ path: `${DOCS}/${OUT}/${name}-${w}.png`, fullPage: true, animations: 'disabled' })
  }
}

/** Student screens: no sideways scroll at 390 and 375. */
const overflow: string[] = []
async function noOverflow(page: Page, name: string, url: string) {
  for (const w of [390, 375]) {
    await page.setViewportSize({ width: w, height: 844 })
    await page.goto(url)
    await page.waitForLoadState('networkidle').catch(() => undefined)
    await page.waitForTimeout(600)
    const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }))
    overflow.push(`${name} @${w}: scrollWidth ${r.sw} vs ${r.iw} ${r.sw <= r.iw ? 'OK' : 'OVERFLOW'}`)
  }
}

type SList = { assignments: { id: string; submission_type: string; closed: boolean; deadline: string; latest: { id: string; status: string } | null }[] }

test('landing', async ({ page }) => {
  await shoot(page, 'landing', '/')
})

test('student screens', async ({ page }) => {
  await login(page, 'student1@parakh.demo')
  const list = await get<SList>(page, '/student/assignments')
  const released = list.assignments.find((a) => a.latest?.status === 'released' && a.submission_type === 'sql') ?? list.assignments.find((a) => a.latest?.status === 'released')
  const inFlight = list.assignments.find((a) => a.latest && a.latest.status !== 'released')
  const open = list.assignments.find((a) => !a.closed && Date.parse(a.deadline) > Date.now()) ?? list.assignments.find((a) => !a.closed)
  await shoot(page, 'student-home', '/student')
  await noOverflow(page, 'student-home', '/student')
  if (open) {
    await shoot(page, 'student-submit', `/student/assignments/${open.id}`)
    await noOverflow(page, 'student-submit', `/student/assignments/${open.id}`)
  }
  if (inFlight) {
    await shoot(page, 'student-pipeline', `/student/submissions/${inFlight.latest!.id}`)
    await noOverflow(page, 'student-pipeline', `/student/submissions/${inFlight.latest!.id}`)
  }
  if (released) {
    await shoot(page, 'student-result', `/student/submissions/${released.latest!.id}`)
    await noOverflow(page, 'student-result', `/student/submissions/${released.latest!.id}`)
    await shoot(page, 'student-timeline', `/student/submissions/${released.latest!.id}?view=timeline`)
    await noOverflow(page, 'student-timeline', `/student/submissions/${released.latest!.id}?view=timeline`)
  }
  console.log(`OVERFLOW CHECK\n${overflow.join('\n')}`)
})

test('faculty review workspace', async ({ page }) => {
  await login(page, 'faculty.a@parakh.demo')
  const list = await get<{ id: string; to_review: number; drafts_ready: number; submitted: number }[]>(page, '/faculty/assignments')
  const a = list.find((x) => x.to_review > 0) ?? list.find((x) => x.submitted > 0)
  await shoot(page, 'faculty-home', '/faculty')
  if (a) await shoot(page, 'faculty-review', `/faculty/review/${a.id}`)
})

// Round 10: the head role is retired; the admin is the academic head.
test('admin overview and reports', async ({ page }) => {
  await login(page, 'admin@parakh.demo')
  await shoot(page, 'admin-overview', '/admin')
  await shoot(page, 'admin-batches', '/admin/batches')
  await shoot(page, 'admin-faculty', '/admin/faculty')
  const batches = await get<{ items: { id: string; status: string }[] }>(page, '/admin/reports/batches')
  const b = batches.items.find((x) => x.status === 'needs_attention') ?? batches.items[0]
  if (b) await shoot(page, 'admin-batch-report', `/admin/batches/${b.id}`)
  const faculty = await get<{ items: { id: string; assignments: number }[] }>(page, '/admin/reports/faculty')
  const f = faculty.items.find((x) => x.assignments > 0)
  if (f) await shoot(page, 'admin-faculty-report', `/admin/faculty/${f.id}`)
  await shoot(page, 'admin-people-students', '/admin/people')
  await shoot(page, 'admin-people-faculty', '/admin/people?tab=faculty')
  await shoot(page, 'admin-people-batches', '/admin/people?tab=batches')
  const students = await get<{ items: { id: string; name: string }[] }>(page, '/admin/people/students')
  const s = students.items.find((x) => x.name === 'Rohan Gupta') ?? students.items[0]
  if (s) await shoot(page, 'admin-student-profile', `/admin/students/${s.id}`)
  if (b) await shoot(page, 'admin-batch-manage', `/admin/people/batches/${b.id}`)
})
