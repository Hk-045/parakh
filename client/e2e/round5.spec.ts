import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

// Round 5: the screens this round touched, end to end in a browser.
//  - P2-12: filters that match nothing clear the review panel.
//  - P1-3: "Release after the deadline" → the student sees "Reviewed · results open on <date>" (status + timeline).
//  - Round 4 / P1-10: re-release keeps "Released …" and adds "· Updated …"; the student's timeline shows the history.
// Throwaway assignments from server/src/scripts/e2e-release-fixture.ts, deleted at the end.
const SERVER = fileURLToPath(new URL('../../server', import.meta.url))
const serverEnv = Object.fromEntries(
  readFileSync(`${SERVER}/.env`, 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
)
type Fx = { assignment: string; submission: string; first_criterion: string; first_max: number }
const fixture = (...args: string[]) =>
  execFileSync(process.execPath, ['../node_modules/tsx/dist/cli.mjs', 'src/scripts/e2e-release-fixture.ts', ...args], { cwd: SERVER, encoding: 'utf8' })
const create = (...args: string[]) => JSON.parse(fixture('create', ...args).trim().split('\n').pop()!) as Fx

async function facultyLogin(page: Page) {
  await page.goto('/')
  await page.getByRole('tab', { name: 'Faculty' }).click()
  await page.getByRole('button', { name: 'Continue as Faculty' }).click()
  await page.waitForURL(/\/faculty/)
}

/** Student 3 (the fixture's student) through the email form. */
async function student3Login(page: Page) {
  await page.goto('/')
  await page.getByRole('button', { name: 'Sign in with email' }).click()
  await page.getByRole('textbox', { name: 'Email' }).fill('student3@parakh.demo')
  await page.locator('#password').fill(serverEnv.DEMO_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL(/\/student/)
}

test('Empty queue clears the panel; scheduled release shows "results open on" to the student', async ({ browser }) => {
  const fx = create('--future')
  try {
    const page = await browser.newPage()
    await facultyLogin(page)
    await page.goto(`/faculty/review/${fx.assignment}?s=${fx.submission}`)
    const mark = page.getByRole('textbox', { name: `${fx.first_criterion}: marks out of ${fx.first_max}` }).or(page.getByRole('spinbutton', { name: `${fx.first_criterion}: marks out of ${fx.first_max}` }))
    await expect(mark).toBeVisible({ timeout: 30_000 })

    // P2-12: a filter that matches nothing (nothing is reviewed yet in this throwaway assignment) → the message,
    // and no review panel left over from the student that was open.
    await page.getByLabel('Status').selectOption('reviewed')
    await expect(page.getByText('No submissions match these filters.')).toBeVisible({ timeout: 15_000 })
    await expect(mark).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Release and next/ })).toHaveCount(0)

    // P1-3: release after the deadline.
    await page.goto(`/faculty/review/${fx.assignment}?s=${fx.submission}`)
    await expect(mark).toBeEnabled({ timeout: 30_000 })
    await page.getByRole('button', { name: /^Release and next/ }).click()
    await page.getByRole('button', { name: 'Release after the deadline' }).click()
    await expect(page.getByText(/^Release scheduled for /).first()).toBeVisible({ timeout: 15_000 })
    // Round 6 P3: the panel line shows at once, no reload.
    await expect(page.getByText(/Release scheduled for .* IST\. Saved changes go out with it\./)).toBeVisible({ timeout: 15_000 })
    await page.close()

    const sp = await browser.newPage()
    await student3Login(sp)
    // Round 7 #2: student home shows it under "Results scheduled", apart from "With faculty".
    await expect(sp.getByText('Results scheduled').first()).toBeVisible({ timeout: 30_000 })
    await expect(sp.getByText('With faculty').first()).toBeVisible()
    await sp.goto(`/student/submissions/${fx.submission}`)
    // Round 12D #1: one status resolver; the receipt says it in a sentence (the home row keeps the short label).
    await expect(sp.getByText(/^Your work has been reviewed\. Your result will be available on \d{1,2} \w{3}, \d{2}:\d{2} IST\.$/).first()).toBeVisible({ timeout: 30_000 })
    await expect(sp.getByText('Your faculty is reviewing it')).toHaveCount(0)
    await expect(sp.getByText(/Waiting for faculty review|Your faculty will review it/)).toHaveCount(0)
    // Round 11 / 12D: simple steps show the scheduled date: Received ✓ → Checking ✓ → Faculty review ✓ → Result scheduled (now).
    const steps = sp.getByRole('list', { name: 'Progress' })
    await expect(steps.getByRole('listitem')).toHaveText([/^Received/, /^Checking/, /^Faculty review/, /^Result scheduled.*Opens \d{1,2} \w{3}, \d{2}:\d{2} IST/, /^Result available/])
    await sp.getByText('View processing details').click()
    // Round 7: the last step is a date (calendar), not "In progress".
    await expect(sp.getByText(/^Your result will be available on \d{1,2} \w{3}, \d{2}:\d{2} IST\.$/).first()).toBeVisible()
    await expect(sp.getByText('In progress')).toHaveCount(0)
    // Round 7 #12: at 375px the "N of M completed · results open on …" chip wraps instead of running off screen.
    await sp.setViewportSize({ width: 375, height: 812 })
    await expect(sp.getByText(/of \d+ completed · results open on/).first()).toBeVisible()
    const over = await sp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(over).toBeLessThanOrEqual(0)
    await sp.close()
  } finally {
    fixture('drop', fx.assignment)
  }
})

test('Re-release: faculty line keeps "Released" and adds "Updated"; the student sees the history', async ({ browser }) => {
  const fx = create()
  try {
    const page = await browser.newPage()
    await facultyLogin(page)
    await page.goto(`/faculty/review/${fx.assignment}?s=${fx.submission}`)
    const mark = page.getByRole('textbox', { name: `${fx.first_criterion}: marks out of ${fx.first_max}` }).or(page.getByRole('spinbutton', { name: `${fx.first_criterion}: marks out of ${fx.first_max}` }))
    await expect(mark).toBeEnabled({ timeout: 30_000 })
    await page.getByRole('button', { name: /^Release and next/ }).click()
    await expect(page.getByText(/Result released to /).first()).toBeVisible({ timeout: 15_000 })

    await page.goto(`/faculty/review/${fx.assignment}?s=${fx.submission}`)
    await expect(page.getByText(/^Released \d/).first()).toBeVisible({ timeout: 30_000 })
    // Round 7 #4: a deep link to a released submission opens with a filter that shows it (not an empty queue).
    await expect(page.getByLabel('Status')).toHaveValue('reviewed')
    await expect(page.getByText('No submissions match these filters.')).toHaveCount(0)
    await page.getByRole('button', { name: 'Edit marks' }).click()
    await mark.fill(String(fx.first_max))
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText("Changes saved. Re-release to update the student's result.").first()).toBeVisible({ timeout: 15_000 })
    await page.getByRole('button', { name: 'Re-release' }).click()
    await expect(page.getByText(/Updated result released to /).first()).toBeVisible({ timeout: 15_000 })
    await page.goto(`/faculty/review/${fx.assignment}?s=${fx.submission}`)
    await expect(page.getByText(/^Released .* · Updated .*\d{2}:\d{2} IST/).first()).toBeVisible({ timeout: 30_000 })
    await page.close()

    const sp = await browser.newPage()
    await student3Login(sp)
    await sp.goto(`/student/submissions/${fx.submission}`)
    await expect(sp.getByText(/Updated by your faculty on \d{1,2} \w{3}, \d{2}:\d{2} IST/).first()).toBeVisible({ timeout: 30_000 })
    // P1-11: the changed criterion says the AI's reading came first.
    await expect(sp.getByText("AI's first reading — your faculty changed this mark").first()).toBeVisible()
    await sp.goto(`/student/submissions/${fx.submission}?view=timeline`)
    await expect(sp.getByText('Result history')).toBeVisible({ timeout: 30_000 })
    await expect(sp.getByText(/Marks updated by faculty \d{1,2} \w{3}, \d{2}:\d{2} IST/)).toBeVisible()
    await sp.close()
  } finally {
    fixture('drop', fx.assignment)
  }
})
