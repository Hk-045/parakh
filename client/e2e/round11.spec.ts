import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

// Round 11: "Where you lost marks" (sorted, reconciles, Biggest gap once, evidence opens, falls back when it
// doesn't add up), student wording (Ask for review, never "Raise concern" / "Off-topic"), the flagged review
// reason line, the simple progress steps, and student home labels. Throwaway rows (e2e-round11-fixture.ts).
const SERVER = fileURLToPath(new URL('../../server', import.meta.url))
const serverEnv = Object.fromEntries(
  readFileSync(`${SERVER}/.env`, 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
)
const fixture = (...args: string[]) =>
  execFileSync(process.execPath, ['../node_modules/tsx/dist/cli.mjs', 'src/scripts/e2e-round11-fixture.ts', ...args], { cwd: SERVER, encoding: 'utf8' })

interface Fx {
  partial: { assignment: string; submission: string; max: number; total: number; penalty: number; after: number; names: string[] }
  fallback: { assignment: string; submission: string }
  flagged: { assignment: string; submission: string }
  assignments: string[]
}

async function student3Login(page: Page) {
  await page.goto('/')
  await page.getByRole('button', { name: 'Sign in with email' }).click()
  await page.getByRole('textbox', { name: 'Email' }).fill('student3@parakh.demo')
  await page.locator('#password').fill(serverEnv.DEMO_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL(/\/student/)
}

const fmt = (n: number) => String(Math.round(n * 100) / 100)

test.describe.configure({ mode: 'serial' })
let fx: Fx
test.beforeAll(() => {
  fx = JSON.parse(fixture('create').trim().split('\n').pop()!) as Fx
})
test.afterAll(() => {
  if (fx) fixture('drop', ...fx.assignments)
})

test('Result: "Where you lost marks" is sorted, reconciles, shows Biggest gap once, evidence opens; student wording', async ({ page }) => {
  await student3Login(page)
  await page.goto(`/student/submissions/${fx.partial.submission}`)
  const section = page.getByRole('region', { name: 'Where you lost marks' })
  await expect(section).toBeVisible({ timeout: 30_000 })

  // Sorted by marks lost: Joins and filters (−1.5), Readability (−1), Query correctness (−0.5); full-marks skill absent.
  const [qc, joins, agg, read] = fx.partial.names
  const items = section.locator('li[id^="lost-"]')
  await expect(items).toHaveCount(3)
  await expect(items.nth(0)).toContainText(joins)
  await expect(items.nth(0)).toContainText('−1.5 marks')
  await expect(items.nth(1)).toContainText(read)
  await expect(items.nth(2)).toContainText(qc)
  await expect(section).not.toContainText(agg)

  // Biggest gap: on the first item only, and no longer repeated in the score header.
  await expect(page.getByText('Biggest gap', { exact: true })).toHaveCount(1)
  await expect(items.nth(0).getByText('Biggest gap')).toBeVisible()
  await expect(page.getByText(/^Biggest gap:/)).toHaveCount(0)

  // What happened (from lost_because), How to improve (the result's own line), faculty text labelled and exact.
  await expect(items.nth(0)).toContainText("Q4's join drops customers with no orders, so two regions are missing.")
  await expect(items.nth(0)).toContainText('How to improve')
  await expect(items.nth(0)).toContainText('In Q4, start from customers and LEFT JOIN orders')
  await expect(items.nth(0)).toContainText('From your faculty: Use a LEFT JOIN from customers so customers with no orders stay in the result.')
  await expect(page.getByText('From your faculty · ', { exact: false }).first()).toBeVisible()

  // Late penalty is its own line and everything adds up to the score.
  await expect(section).toContainText('Late penalty')
  await expect(section).toContainText(`−${fmt(fx.partial.penalty)} marks`)
  await expect(section).toContainText(`${fmt(fx.partial.max)} − ${fmt(fx.partial.max - fx.partial.after)} lost = ${fmt(fx.partial.after)}`)

  // Marks by skill: a short label only (no repeated reason text).
  const table = page.getByRole('region', { name: 'Marks by skill' })
  // Round 12D #13: "−1.5 marks · View reason", the link named for the skill and the loss.
  await expect(table.getByText(/^−1\.5 marks ·/)).toBeVisible()
  await expect(table.getByRole('link', { name: /^View reason: .+, 1\.5 marks lost$/ })).toHaveText('View reason')
  await expect(table).not.toContainText("Q4's join drops customers")

  // Evidence opens with its location.
  await items.nth(0).getByText('View evidence').click()
  await expect(items.nth(0).getByText('Q4', { exact: true })).toBeVisible()

  // What you did well: 3 in view, no generic "Good work."; Round 12D #12: any further point is one click away, not dropped.
  const well = page.locator('section', { has: page.getByRole('heading', { name: 'What you did well' }) })
  await expect(well.locator('li:visible')).toHaveCount(3)
  await expect(well).not.toContainText('Good work.')
  const hidden = (await well.locator('li').count()) - 3
  if (hidden > 0) {
    await well.getByText(`Show ${hidden} more`).click()
    await expect(well.locator('li:visible')).toHaveCount(3 + hidden)
  }

  // Student wording.
  await expect(page.getByRole('button', { name: 'Ask for review' }).first()).toBeVisible()
  await expect(page.getByText(/Raise (a |an )?concern/i)).toHaveCount(0)
  await expect(page.getByText(/off-topic/i)).toHaveCount(0)
  await expect(page.getByText(/AI draft ready/i)).toHaveCount(0)

  // 375px: no sideways scroll.
  await page.setViewportSize({ width: 375, height: 812 })
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(over).toBeLessThanOrEqual(0)
})

test("Result that doesn't add up: no \"Where you lost marks\", the existing breakdown stays", async ({ page }) => {
  await student3Login(page)
  await page.goto(`/student/submissions/${fx.fallback.submission}`)
  await expect(page.getByRole('region', { name: 'Marks by skill' })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('region', { name: 'Where you lost marks' })).toHaveCount(0)
  await expect(page.getByText(/^Biggest gap:/)).toBeVisible()
  await expect(page.getByText('Q2 returns one extra row.').first()).toBeVisible()
})

test('Flagged review: the header says why, in one line', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('tab', { name: 'Faculty' }).click()
  await page.getByRole('button', { name: 'Continue as Faculty' }).click()
  await page.waitForURL(/\/faculty/)
  await page.goto(`/faculty/review/${fx.flagged.assignment}?s=${fx.flagged.submission}`)
  await expect(page.getByText('Needs your review: Possible hidden instruction in README.md, line 17.')).toBeVisible({ timeout: 30_000 })
  // The queue chip carries the same reason as its tooltip.
  await expect(page.locator('[title="Needs your review: Possible hidden instruction in README.md, line 17."]').first()).toBeAttached()
})

test('Progress page: simple steps from the real status, details behind a toggle; home labels', async ({ page }) => {
  await student3Login(page)
  // The flagged draft is with the faculty: "Waiting for faculty review", never "AI draft ready".
  await page.goto(`/student/submissions/${fx.flagged.submission}`)
  const progress = page.getByRole('list', { name: 'Progress' })
  await expect(progress).toBeVisible({ timeout: 30_000 })
  // Round 12D #1/#18: the shared resolver's step names, in order, and the next one is not shown as active.
  await expect(progress.getByRole('listitem')).toHaveText([/^Received.*done/, /^Checking.*done/, /^Faculty review.*now/, /^Result available.*next/])
  await expect(page.getByText('Your work has been checked. Your faculty will review it before publishing your marks.')).toBeVisible()
  await expect(page.getByText("You can leave this page. We'll notify you when your result is released.")).toBeVisible()
  await expect(page.getByText(/by hand/)).toHaveCount(0)
  await expect(page.getByText(/%/)).toHaveCount(0)
  await expect(page.getByText(/AI draft ready/i)).toHaveCount(0)
  // Detailed pipeline only after the toggle.
  const timeline = page.getByRole('list', { name: 'Checking your work' })
  await expect(timeline).toBeHidden()
  await page.getByText('View processing details').click()
  await expect(timeline).toBeVisible()

  // Home: action labels; counts match their sections.
  await page.goto('/student')
  const row = (title: string) => page.locator('li', { hasText: title })
  await expect(row('[e2e-r11] Partial marks').getByRole('link', { name: 'View result' })).toBeVisible({ timeout: 30_000 })
  await expect(row('[e2e-r11] Flagged review').getByRole('link', { name: 'View submission' })).toBeVisible()
  for (const [stat, section] of [['With faculty', 'With faculty'], ['Results released', 'Results']] as const) {
    const card = page.locator('a', { hasText: stat }).first()
    if (!(await card.count())) continue
    const value = Number((await card.innerText()).match(/\d+/)?.[0])
    const heading = await page.locator('h3', { hasText: new RegExp(`^${section} ·`) }).innerText()
    expect(Number(heading.match(/· (\d+)/)?.[1]), `${stat} card = ${section} section`).toBe(value)
  }
})
