import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

// Round 12C. Test rows only (server/src/scripts/e2e-round12c-fixture.ts, built on the Round 12B test world), dropped
// at the end. Demo and live records are only read.
const SERVER = fileURLToPath(new URL('../../server', import.meta.url))
const serverEnv = Object.fromEntries(
  readFileSync(`${SERVER}/.env`, 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
)
const fixture = (...args: string[]) =>
  execFileSync(process.execPath, ['../node_modules/tsx/dist/cli.mjs', 'src/scripts/e2e-round12c-fixture.ts', ...args], { cwd: SERVER, encoding: 'utf8' })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Fx = Record<string, any>
const RUN = `c${Date.now().toString(36)}`
let fx: Fx

async function login(page: Page, email: string) {
  await page.goto('/')
  await page.getByRole('button', { name: 'Sign in with email' }).click()
  await page.getByRole('textbox', { name: 'Email' }).fill(email)
  await page.locator('#password').fill(serverEnv.DEMO_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL(/\/(faculty|student)/)
}

async function adminLogin(page: Page) {
  await page.goto('/')
  await page.getByRole('tab', { name: 'Admin' }).click()
  await page.getByRole('button', { name: /Continue as admin/i }).click()
  await page.waitForURL(/\/admin$/)
}

const CLOSED = /^Your result has been released and the review window closed on \d{1,2} [A-Z][a-z]{2}\.$/

test.describe.configure({ mode: 'serial' })
test.beforeAll(() => {
  fx = JSON.parse(fixture('create', RUN).trim().split('\n').pop()!) as Fx
})
test.afterAll(() => {
  console.log('cleanup', fixture('drop', RUN).trim())
})

test('#5 review window closed: no "Ask for review" on the assignment or the result page, one plain sentence instead', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await login(page, fx.emails.hari)
  await page.goto(`/student/assignments/${fx.queue}`)
  await expect(page.getByTestId('resubmit-closed')).toHaveText(CLOSED, { timeout: 20_000 })
  await expect(page.getByRole('link', { name: 'Ask for review' })).toHaveCount(0)
  await expect(page.getByText(/Concerns closed on/)).toHaveCount(0)

  await page.goto(`/student/submissions/${fx.subs.hari}`)
  await expect(page.getByText(/the review window closed on/).first()).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole('button', { name: /Ask for (a )?review/ })).toHaveCount(0)
})

test('#5 review window open: "Ask for review" stays', async ({ page }) => {
  await login(page, fx.emails.multi)
  await page.goto(`/student/assignments/${fx.queue}`)
  await expect(page.getByTestId('resubmit-closed')).toContainText("Think something's wrong?", { timeout: 20_000 })
  await expect(page.getByRole('link', { name: 'Ask for review' })).toBeVisible()
})

test('#1 a review request waiting 3+ days: the faculty report says so, and the faculty needs attention', async ({ page }) => {
  await adminLogin(page)
  await page.goto(`/admin/faculty/${fx.f1}`)
  await expect(page.getByText('A student review request has waited 3+ days (oldest 4 days).', { exact: false })).toBeVisible({ timeout: 20_000 })
  await page.goto('/admin/faculty')
  await expect(page.getByRole('row').filter({ hasText: fx.f1_name }).getByText('Needs attention')).toBeVisible()
})

test('#4 the queue and the bulk-release dialog use the same reason labels', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page, fx.f1_email)
  await page.goto(`/faculty/review/${fx.queue}`)
  const queue = page.getByRole('complementary', { name: 'Queue' })
  await expect(queue.getByRole('listitem').filter({ hasText: fx.names.aarav })).toContainText('Partial match', { timeout: 20_000 })
  await expect(queue.getByRole('listitem').filter({ hasText: fx.names.diya })).toContainText('Medium confidence')
  await page.getByRole('button', { name: /^Release \d+ results?$/ }).click()
  const summary = page.getByTestId('bulk-summary')
  await expect(summary).toContainText('1 Partial match')
  await expect(summary).toContainText('1 Medium confidence')
  await expect(summary).not.toContainText('medium confidence')
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
})
