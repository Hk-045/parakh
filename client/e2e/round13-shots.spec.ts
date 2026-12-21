import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

// Round 13 #21 visual check: the screens changed in this round at 375px and 1280px → docs/round13/.
// Runs only with SHOTS13=1. Test rows only (e2e-round13-fixture.ts), dropped at the end, also on failure.
// Nothing is submitted or released here: the screens are only looked at.
const OUT = fileURLToPath(new URL('../../docs/round13', import.meta.url))
const SERVER = fileURLToPath(new URL('../../server', import.meta.url))
const serverEnv = Object.fromEntries(
  readFileSync(`${SERVER}/.env`, 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
)
const fixture = (...args: string[]) =>
  execFileSync(process.execPath, ['../node_modules/tsx/dist/cli.mjs', 'src/scripts/e2e-round13-fixture.ts', ...args], { cwd: SERVER, encoding: 'utf8' })
const SIZES = [
  { name: '1280', width: 1280, height: 800 },
  { name: '375', width: 375, height: 740 },
]
const RUN = `s${Date.now().toString(36)}`
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let fx: Record<string, any>

test.skip(!process.env.SHOTS13, 'set SHOTS13=1 to take the Round 13 screenshots')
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
  await page.waitForURL(/\/(faculty|student|admin)/)
}

/** Full page; fails on a sideways scroll. */
async function shot(page: Page, file: string) {
  await page.waitForTimeout(400)
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(wide, `${file}: no sideways scroll`).toBeLessThanOrEqual(0)
  await page.screenshot({ path: `${OUT}/${file}.png`, fullPage: true })
}

for (const size of SIZES) {
  test(`student SQL answers: one shared key line, taller boxes (${size.name})`, async ({ page }) => {
    await page.setViewportSize(size)
    await login(page, fx.emails.bela)
    await page.goto(`/student/assignments/${fx.open}`)
    await expect(page.getByTestId('sql-keys-hint')).toBeVisible({ timeout: 30_000 })
    await shot(page, `student-sql-${size.name}`)
  })

  test(`faculty Today (${size.name})`, async ({ page }) => {
    await page.setViewportSize(size)
    await login(page, fx.f1_email)
    await expect(page.getByTestId('start-reviewing')).toBeVisible({ timeout: 30_000 })
    await shot(page, `faculty-today-${size.name}`)
  })

  test(`review queue: one message when the filters match nothing (${size.name})`, async ({ page }) => {
    // The review workspace is a laptop screen (a phone gets the "open it on a laptop" notice), so 1280 only.
    test.skip(size.width < 1000, 'review workspace is laptop-only')
    await page.setViewportSize(size)
    await login(page, fx.f1_email)
    await page.goto(`/faculty/review/${fx.queue}`)
    await page.getByLabel('Status', { exact: true }).selectOption('reviewed')
    await page.getByLabel('Confidence', { exact: true }).selectOption('low')
    await expect(page.getByText('No submissions match your filters.')).toHaveCount(1, { timeout: 30_000 })
    await expect(page.getByRole('button', { name: 'Clear filters' })).toBeVisible()
    await shot(page, `review-empty-filters-${size.name}`)
  })
}
