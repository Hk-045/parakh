import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

// Round 12B #22 visual check: the faculty screens at 375, 1280×720 and 1280×632 → docs/round12b/.
// Runs only with SHOTS12B=1. Test-fixture screens (the queue, the draft editor, the bulk confirm, the concern) use
// round12b-data.ts rows; demo screens (Neha, Adfar, Excel/Notebook reviews, the student) are only looked at:
// no review is saved, nothing is released, no concern is answered.
const OUT = fileURLToPath(new URL('../../docs/round12b', import.meta.url))
const SERVER = fileURLToPath(new URL('../../server', import.meta.url))
const serverEnv = Object.fromEntries(
  readFileSync(`${SERVER}/.env`, 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
)
const fixture = (...args: string[]) =>
  execFileSync(process.execPath, ['../node_modules/tsx/dist/cli.mjs', 'src/scripts/e2e-round12b-fixture.ts', ...args], { cwd: SERVER, encoding: 'utf8' })
const SIZES = [
  { name: '1280x720', width: 1280, height: 720 },
  { name: '1280x632', width: 1280, height: 632 },
  { name: '375', width: 375, height: 740 },
]
const RUN = `s${Date.now().toString(36)}`
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let fx: Record<string, any>

test.skip(!process.env.SHOTS12B, 'set SHOTS12B=1 to take the Round 12B screenshots')
test.describe.configure({ mode: 'serial' })
test.beforeAll(() => {
  mkdirSync(OUT, { recursive: true })
  fx = JSON.parse(fixture('create', RUN).trim().split('\n').pop()!)
})
test.afterAll(() => {
  console.log('cleanup', fixture('drop', RUN).trim())
})

async function login(page: Page, email: string) {
  await page.goto('/')
  await page.getByRole('button', { name: 'Sign in with email' }).click()
  await page.getByRole('textbox', { name: 'Email' }).fill(email)
  await page.locator('#password').fill(serverEnv.DEMO_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL(/\/(faculty|student)/)
}

/** Full page for pages; the visible screen for dialogs and the review workspace. Also fails on a sideways scroll. */
async function shot(page: Page, file: string, screen = false) {
  await page.waitForLoadState('networkidle')
  await page.waitForTimeout(300)
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(over, `${file} scrolls sideways`).toBeLessThanOrEqual(0)
  await page.screenshot({ path: `${OUT}/${file}.png`, fullPage: !screen })
}

/** The review link of the first assignment in my list whose row mentions this type. */
async function reviewOf(page: Page, type: RegExp) {
  await page.goto('/faculty/assignments')
  const row = page.getByRole('row').filter({ hasText: type }).first()
  await expect(row).toBeVisible({ timeout: 20_000 })
  await row.click()
  await page.waitForURL(/\/faculty\/assignments\/[0-9a-f-]{36}/)
  return page.url().split('/').pop()!
}

for (const size of SIZES) {
  const wide = size.width >= 1024
  test(`faculty screens at ${size.name}`, async ({ page }) => {
    test.setTimeout(300_000)
    await page.setViewportSize({ width: size.width, height: size.height })

    // ---- Demo: Neha (read-only)
    await login(page, 'faculty.a@parakh.demo')
    await expect(page.getByTestId('start-reviewing')).toBeVisible({ timeout: 20_000 })
    await shot(page, `01-neha-today-${size.name}`)
    await page.goto('/faculty/assignments')
    await expect(page.getByRole('row').nth(1)).toBeVisible({ timeout: 20_000 })
    await shot(page, `03-assignments-${size.name}`)
    const excel = await reviewOf(page, /Sales dashboard in Excel/)
    await expect(page.getByTestId('submissions-summary')).toBeVisible({ timeout: 20_000 })
    await shot(page, `04-submissions-excel-${size.name}`)
    if (wide) {
      await page.goto(`/faculty/review/${excel}`)
      await page.getByLabel('Status', { exact: true }).selectOption('all')
      await expect(page.getByTestId('footer-student').or(page.getByTestId('released-score')).first()).toBeVisible({ timeout: 20_000 })
      await shot(page, `07-review-excel-${size.name}`, true)
      const nb = await reviewOf(page, /Customer churn prediction/)
      await page.goto(`/faculty/review/${nb}`)
      await page.getByLabel('Status', { exact: true }).selectOption('all')
      await expect(page.getByTestId('footer-student').or(page.getByTestId('released-score')).first()).toBeVisible({ timeout: 20_000 })
      await shot(page, `08-review-notebook-${size.name}`, true)
    }
    const firstBatch = page.getByRole('link', { name: /Open batch progress/ })
    await page.goto('/faculty')
    await firstBatch.first().click()
    await expect(page.getByRole('table')).toBeVisible({ timeout: 20_000 })
    await shot(page, `13-batch-progress-${size.name}`)

    // ---- Demo: Adfar (read-only)
    await page.context().clearCookies()
    await page.evaluate(() => localStorage.clear())
    await login(page, 'faculty.b@parakh.demo')
    await expect(page.getByTestId('start-reviewing')).toBeVisible({ timeout: 20_000 })
    await shot(page, `02-adfar-today-${size.name}`)

    // ---- Test fixture faculty
    await page.context().clearCookies()
    await page.evaluate(() => localStorage.clear())
    await login(page, fx.f1_email)
    await page.goto(`/faculty/assignments/${fx.draft}`)
    await expect(page.getByTestId('answer-key')).toBeVisible({ timeout: 20_000 })
    await shot(page, `05-draft-editor-${size.name}`)
    await page.goto(`/faculty/assignments/${fx.queue}`)
    await expect(page.getByTestId('submissions-summary')).toBeVisible({ timeout: 20_000 })
    await shot(page, `06-submissions-fixture-${size.name}`)
    if (wide) {
      await page.goto(`/faculty/review/${fx.queue}?s=${fx.subs.aarav}`)
      await expect(page.getByTestId('footer-student')).toBeVisible({ timeout: 20_000 })
      await shot(page, `09-review-sql-partial-${size.name}`, true)
      await page.goto(`/faculty/review/${fx.queue}?s=${fx.subs.chirag}`)
      await expect(page.getByTestId('footer-student')).toBeVisible({ timeout: 20_000 })
      await shot(page, `10-review-flagged-${size.name}`, true)
      await page.goto(`/faculty/review/${fx.queue}?s=${fx.subs.farah}`)
      await expect(page.getByTestId('footer-student')).toBeVisible({ timeout: 20_000 })
      await shot(page, `11-review-manual-${size.name}`, true)
      await page.goto(`/faculty/review/${fx.queue}?s=${fx.subs.diya}`)
      await expect(page.getByTestId('footer-student')).toBeVisible({ timeout: 20_000 })
      await page.getByRole('button', { name: 'Preview as student' }).click()
      await expect(page.getByTestId('student-preview').getByText('Where you lost marks')).toBeVisible({ timeout: 20_000 })
      await shot(page, `12-student-preview-${size.name}`, true)
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: /^Release \d+ results?$/ }).first().click()
      await expect(page.getByTestId('bulk-summary')).toBeVisible()
      await shot(page, `14-bulk-confirm-${size.name}`, true)
      await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
    }
    await page.goto(`/faculty/concerns/${fx.concern}`)
    await expect(page.getByRole('region', { name: 'AI second opinion' })).toBeVisible({ timeout: 20_000 })
    await page.getByRole('radio', { name: 'Change marks' }).click()
    await page.getByRole('spinbutton', { name: /New marks for/ }).fill(String(fx.concern_criterion.max))
    await shot(page, `15-concern-${size.name}`)

    // ---- Demo student (read-only): home and a released result
    await page.context().clearCookies()
    await page.evaluate(() => localStorage.clear())
    await login(page, 'student1@parakh.demo')
    await expect(page.getByRole('heading').first()).toBeVisible({ timeout: 20_000 })
    await shot(page, `16-student-home-${size.name}`)
    await page.goto('/student/results')
    const result = page.getByRole('link', { name: /View result|Released/ }).first()
    if (await result.count()) {
      await result.click()
      await expect(page.getByText(/Where you lost marks|Done well/).first()).toBeVisible({ timeout: 20_000 })
      await shot(page, `17-student-result-${size.name}`)
    }
  })
}
