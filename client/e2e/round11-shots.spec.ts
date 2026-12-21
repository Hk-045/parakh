import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

// Round 11 visual check: 5 screens at 1280 and 375 → docs/round11/. Runs only with SHOTS11=1. Throwaway rows
// (e2e-round11-fixture.ts) for the student result / progress and the faculty screens; admin pages are read-only.
const SERVER = fileURLToPath(new URL('../../server', import.meta.url))
const OUT = fileURLToPath(new URL('../../docs/round11', import.meta.url))
const serverEnv = Object.fromEntries(
  readFileSync(`${SERVER}/.env`, 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
)
const fixture = (...args: string[]) =>
  execFileSync(process.execPath, ['../node_modules/tsx/dist/cli.mjs', 'src/scripts/e2e-round11-fixture.ts', ...args], { cwd: SERVER, encoding: 'utf8' })

test.skip(!process.env.SHOTS11, 'set SHOTS11=1 to take the Round 11 screenshots')
test.describe.configure({ mode: 'serial' })

let fx: { partial: { submission: string }; flagged: { assignment: string; submission: string }; assignments: string[] }
// The fixture lives only for the student and faculty shots; the admin shots are taken after it is dropped
// (a local test server shows test rows, which would otherwise appear in the batch report).
test.beforeAll(() => {
  mkdirSync(OUT, { recursive: true })
  fx = JSON.parse(fixture('create').trim().split('\n').pop()!)
})
const dropFixture = () => {
  if (fx?.assignments.length) fixture('drop', ...fx.assignments)
  if (fx) fx.assignments = []
}
test.afterAll(dropFixture)

async function login(page: Page, email: string) {
  await page.goto('/')
  await page.getByRole('button', { name: 'Sign in with email' }).click()
  await page.getByRole('textbox', { name: 'Email' }).fill(email)
  await page.locator('#password').fill(serverEnv.DEMO_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL((u) => u.pathname !== '/')
}

const overflow: string[] = []
async function shoot(page: Page, name: string, ready: () => Promise<void>) {
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 800 })
    await ready()
    await page.waitForTimeout(400)
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    if (over > 0) overflow.push(`${name} @${width}: ${over}px`)
    await page.screenshot({ path: `${OUT}/${name}-${width}.png`, fullPage: true })
  }
}

test('student result and progress', async ({ page }) => {
  await login(page, 'student3@parakh.demo')
  await page.goto(`/student/submissions/${fx.partial.submission}`)
  await shoot(page, '1-student-result', async () => {
    await expect(page.getByRole('region', { name: 'Where you lost marks' })).toBeVisible({ timeout: 30_000 })
  })
  await page.goto(`/student/submissions/${fx.flagged.submission}`)
  await shoot(page, '2-student-progress', async () => {
    await expect(page.getByRole('list', { name: 'Progress' })).toBeVisible({ timeout: 30_000 })
  })
})

test('faculty flagged review and bulk release confirmation', async ({ page }) => {
  await login(page, 'faculty.a@parakh.demo')
  await page.goto(`/faculty/review/${fx.flagged.assignment}?s=${fx.flagged.submission}`)
  await shoot(page, '3-faculty-flagged-review', async () => {
    await expect(page.getByText(/^Needs your review:/).first()).toBeAttached({ timeout: 30_000 })
  })
  await page.setViewportSize({ width: 1280, height: 800 })
  const bulk = page.getByRole('button', { name: /Release all high-confidence/ })
  await expect(bulk).toBeVisible({ timeout: 30_000 })
  await bulk.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  // The dialog opens at 1280 (the button is a desktop control), then the same dialog at 375.
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 800 })
    await page.waitForTimeout(400)
    await page.screenshot({ path: `${OUT}/4-faculty-bulk-release-${width}.png` })
  }
  await page.keyboard.press('Escape')
})

test('admin overview and batch report', async ({ page }) => {
  dropFixture()
  await login(page, 'admin@parakh.demo')
  await page.goto('/admin')
  await shoot(page, '5-admin-overview', async () => {
    await expect(page.getByRole('heading').first()).toBeVisible({ timeout: 30_000 })
    await page.waitForLoadState('networkidle')
  })
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/admin/batches')
  await page.waitForLoadState('networkidle')
  await page.locator('table tbody tr').first().click()
  await page.waitForURL(/\/admin\/batches\/[0-9a-f-]+$/)
  await shoot(page, '6-admin-batch-report', async () => {
    await page.waitForLoadState('networkidle')
  })
  console.log(overflow.length ? `OVERFLOW ${overflow.join('; ')}` : 'OVERFLOW none')
})
