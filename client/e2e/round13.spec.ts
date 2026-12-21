import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

// Round 13. Test rows only (server/src/scripts/e2e-round13-fixture.ts, the Round 12B test world), dropped at the end,
// also on failure. Demo and live records are never opened. The API must run with AI_MOCK=1 and its own JOB_QUEUE
// (never "main"), so a test submission is only ever evaluated by the local mock worker.
const SERVER = fileURLToPath(new URL('../../server', import.meta.url))
const serverEnv = Object.fromEntries(
  readFileSync(`${SERVER}/.env`, 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
)
const fixture = (...args: string[]) =>
  execFileSync(process.execPath, ['../node_modules/tsx/dist/cli.mjs', 'src/scripts/e2e-round13-fixture.ts', ...args], { cwd: SERVER, encoding: 'utf8' })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Fx = Record<string, any>
const RUN = `m${Date.now().toString(36)}`
let fx: Fx

async function login(page: Page, email: string) {
  await page.goto('/')
  await page.getByRole('button', { name: 'Sign in with email' }).click()
  await page.getByRole('textbox', { name: 'Email' }).fill(email)
  await page.locator('#password').fill(serverEnv.DEMO_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL(/\/(faculty|student|admin)/)
}
async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Sign out' }).click()
  await page.waitForURL((u) => new URL(u).pathname === '/')
}
const box = (page: Page, label: string) => page.getByRole('textbox', { name: `Your query for ${label}` })
async function values(page: Page): Promise<string[]> {
  const out: string[] = []
  for (const q of fx.open_questions as string[]) out.push(await box(page, q).inputValue())
  return out
}
const draftKeys = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('parakh:sql-answers:')))

test.describe.configure({ mode: 'serial' })
test.beforeAll(() => {
  fx = JSON.parse(fixture('create', RUN).trim().split('\n').pop()!) as Fx
})
test.afterAll(() => {
  console.log('cleanup', fixture('drop', RUN).trim())
})

test('#1 SQL drafts belong to one student: refresh, persona switch, back/forward, legacy, blank, multi-tab, submit', async ({ page, context }) => {
  const A = fx.emails.bela
  const B = fx.emails.chirag
  const url = `/student/assignments/${fx.open}`
  const aAnswers = (fx.open_questions as string[]).map((q) => `SELECT '${q} by A'`)

  // M) An old, unscoped draft from before this round is in the browser: nobody gets it.
  await page.goto('/')
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [`parakh:sql-answers:${fx.open}`, JSON.stringify(['SELECT legacy_owner_unknown'])])

  // A) A types five answers, does not submit.
  await login(page, A)
  await page.goto(url)
  await expect(box(page, 'Q1')).toBeVisible({ timeout: 30_000 })
  expect(await values(page), 'M: the legacy draft is not restored for A').toEqual(aAnswers.map(() => ''))
  // Round 13 #15: the key hints are one shared line (not under every box); each box keeps its own screen-reader hint;
  // boxes start taller (6 lines).
  await expect(page.getByTestId('sql-keys-hint')).toHaveCount(1)
  await expect(page.getByText(/Tab indents ·/)).toHaveCount(1)
  await expect(box(page, 'Q1')).toHaveAttribute('rows', '6')
  // Round 13.2: the rendered height really is ~6 lines (20px each), not the 64px textarea floor; it grows to 14, then scrolls.
  const h = async () => (await box(page, 'Q1').boundingBox())!.height
  expect(await h(), 'starts at about 6 lines').toBeGreaterThanOrEqual(6 * 20 + 16)
  await box(page, 'Q1').fill(Array.from({ length: 10 }, (_, i) => `-- line ${i + 1}`).join('\n'))
  const ten = await h()
  expect(ten, 'grows with the text').toBeGreaterThan(6 * 20 + 18 + 40)
  await box(page, 'Q1').fill(Array.from({ length: 30 }, (_, i) => `-- line ${i + 1}`).join('\n'))
  expect(await h(), 'stops at 14 lines').toBeLessThanOrEqual(14 * 20 + 20)
  await box(page, 'Q1').fill('')
  await expect(box(page, 'Q1')).toHaveAccessibleDescription(/Escape, then Tab/)
  for (const [i, q] of (fx.open_questions as string[]).entries()) await box(page, q).fill(aAnswers[i])
  await page.waitForTimeout(1500)
  // B) refresh → exactly A's answers.
  await page.reload()
  await expect(box(page, 'Q1')).toHaveValue(aAnswers[0], { timeout: 30_000 })
  expect(await values(page)).toEqual(aAnswers)
  // L) back and forward keep them.
  await page.goto('/student')
  await page.goBack()
  await expect(box(page, 'Q1')).toHaveValue(aAnswers[0], { timeout: 30_000 })
  await page.goForward()
  await page.goBack()
  await expect(box(page, 'Q5')).toHaveValue(aAnswers[4], { timeout: 30_000 })

  // J) fast typing, then sign out before the debounce fires, then B signs in (K: logout → another student).
  await box(page, 'Q2').focus()
  await box(page, 'Q2').press('Control+End')
  await box(page, 'Q2').pressSequentially(' -- quick', { delay: 5 })
  await signOut(page)
  await login(page, B)
  // O + C) B's home row shows no "Draft saved", B's boxes are empty (never A's, not for a frame).
  await page.goto('/student')
  const row = page.locator('li', { hasText: fx.open_title })
  await expect(row.first()).toBeVisible({ timeout: 30_000 })
  await expect(row.getByText('Draft saved')).toHaveCount(0)
  await expect(row.getByText('Continue')).toHaveCount(0)
  await page.goto(url)
  await expect(box(page, 'Q1')).toBeVisible({ timeout: 30_000 })
  expect(await values(page), 'C: B sees empty boxes').toEqual(aAnswers.map(() => ''))
  await expect(page.getByText('by A')).toHaveCount(0)
  // D) B writes different answers; a whitespace-only draft never counts.
  await box(page, 'Q1').fill('   ')
  await page.waitForTimeout(1200)
  await page.goto('/student')
  await expect(row.first()).toBeVisible({ timeout: 30_000 })
  await expect(row.getByText('Draft saved'), 'O: whitespace-only draft is not "Draft saved"').toHaveCount(0)
  await page.goto(url)
  await box(page, 'Q1').fill('SELECT 42 AS b_answer')
  await page.waitForTimeout(1200)

  // E) back to A: A's original answers (with the quick keystrokes typed just before signing out).
  await signOut(page)
  await login(page, A)
  await page.goto('/student')
  await expect(page.locator('li', { hasText: fx.open_title }).getByText('Draft saved').first()).toBeVisible({ timeout: 30_000 })
  await page.goto(url)
  await expect(box(page, 'Q1')).toHaveValue(aAnswers[0], { timeout: 30_000 })
  const back = await values(page)
  expect(back[0]).toBe(aAnswers[0])
  console.log('J: A Q2 after a sign-out inside the debounce:', JSON.stringify(back[1]))
  expect(back[1].includes(aAnswers[1]), 'J: A keeps their own text').toBe(true)
  expect(back[1].includes('quick'), 'J: the keystrokes typed just before signing out are kept, in A draft').toBe(true)
  expect(back.join('\n')).not.toContain('b_answer')

  // N) a second tab of the same student shows the same draft.
  const tab2 = await context.newPage()
  await tab2.goto(url)
  await expect(tab2.getByRole('textbox', { name: 'Your query for Q1' })).toHaveValue(aAnswers[0], { timeout: 30_000 })
  await tab2.close()

  // I) a failed submit keeps the draft.
  await page.route('**/api/student/assignments/*/submissions', (r) => (r.request().method() === 'POST' ? r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Service unavailable. Try again.' }) }) : r.fallback()))
  await page.getByRole('button', { name: /^Submit/ }).first().click()
  await expect(page.getByText(/Service unavailable/).first()).toBeVisible({ timeout: 30_000 })
  await page.reload()
  await expect(box(page, 'Q1')).toHaveValue(aAnswers[0], { timeout: 30_000 })
  await page.unroute('**/api/student/assignments/*/submissions')

  // F + H) A submits: the receipt opens and A's submitted draft is gone; G) B's draft is still there.
  await page.getByRole('button', { name: /^Submit/ }).first().click()
  await page.waitForURL(/\/student\/submissions\//, { timeout: 60_000 })
  const keys = await draftKeys(page)
  expect(keys.some((k) => k.includes(fx.students.bela)), 'H: A draft cleared after submit').toBe(false)
  expect(keys.some((k) => k.includes(fx.students.chirag) && k.endsWith(fx.open)), 'G: B draft kept').toBe(true)
  expect(keys.includes(`parakh:sql-answers:${fx.open}`), 'M: the legacy draft is left alone, never deleted').toBe(true)
  // Resubmitting starts from the last submitted answers (read from the server for A), not from anyone's draft.
  await page.goto(url)
  await expect(box(page, 'Q1')).toHaveValue(aAnswers[0], { timeout: 30_000 })
  await page.goto('/student')
  await expect(page.locator('li', { hasText: fx.open_title }).getByText('Draft saved')).toHaveCount(0)

  // G) B still has their own draft.
  await signOut(page)
  await login(page, B)
  await page.goto(url)
  await expect(box(page, 'Q1')).toHaveValue('SELECT 42 AS b_answer', { timeout: 30_000 })
})

test('#4 after a bulk release the assignment row and Today update without a reload', async ({ page }) => {
  await login(page, fx.f1_email)
  await page.goto('/faculty/assignments')
  const row = page.locator('tr', { hasText: fx.queue_title })
  const release = row.getByRole('button', { name: /^Release \d+ results?$/ })
  await expect(release).toBeVisible({ timeout: 30_000 })
  const before = await row.getByRole('link', { name: /^Review \d+$/ }).textContent()
  await release.click()
  await page.getByRole('button', { name: /^Release \d+$/ }).click()
  await expect(page.getByText(/results? released/).first()).toBeVisible({ timeout: 30_000 })
  // The release button goes (nothing left to release) and the review count drops, with no reload.
  await expect(row.getByRole('button', { name: /^Release/ })).toHaveCount(0, { timeout: 15_000 })
  const n = (t: string | null) => Number(t?.match(/\d+/)?.[0])
  await expect.poll(async () => n(await row.getByRole('link', { name: /^Review \d+$/ }).textContent()), { timeout: 15_000 }).toBeLessThan(n(before))
  // Today agrees at once.
  await page.getByRole('link', { name: 'Today' }).first().click()
  await expect(page.getByText(/ready to release/)).toHaveCount(0, { timeout: 15_000 })
})

test('13.3 #5 "items to fix" and a blocked submit take the student to the first problem field, focused', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await login(page, fx.emails.chirag)
  await page.goto(`/student/assignments/${fx.open}`)
  await expect(box(page, 'Q1')).toBeVisible({ timeout: 30_000 })
  for (const q of fx.open_questions as string[]) await box(page, q).fill('')
  await box(page, 'Q1').fill('SELECT 1')
  // The quick checks run by themselves and block: Q2–Q5 have no answer.
  const fix = page.getByRole('link', { name: /items? to fix in the checks above/ })
  await expect(fix).toBeVisible({ timeout: 30_000 })
  // Far away from the boxes first, then the link brings the first problem (Q2's box) into view with the cursor in it.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await fix.click()
  await expect(box(page, 'Q2')).toBeFocused({ timeout: 5_000 })
  await expect(box(page, 'Q2')).toBeInViewport()
  // A click on the (blocked) submit button does the same, and sends nothing.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  // It looks disabled (aria-disabled) but a click still lands: force, as a person's click would.
  await page.locator('[data-blocked]').click({ force: true })
  await expect(box(page, 'Q2')).toBeFocused({ timeout: 5_000 })
  await expect(page).toHaveURL(new RegExp(`/student/assignments/${fx.open}`))
  for (const q of fx.open_questions as string[]) await box(page, q).fill('')
})

test('13.3 #1 Today: "Not released yet" splits into "waiting for review" (the admin meaning) and "reviewed"', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await login(page, fx.f1_email)
  const card = page.getByTestId('start-reviewing')
  await expect(card.getByText('Not released yet', { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(card.getByText('To review', { exact: true })).toHaveCount(0)
  const total = Number(await card.locator('.text-\\[26px\\]').textContent())
  const split = (await page.getByTestId('waiting-split').textContent()) ?? ''
  const m = split.match(/^(\d+) waiting for review(?: · (\d+) reviewed)?$/)
  expect(m, split).not.toBeNull()
  expect(Number(m![1]) + Number(m![2] ?? 0), `${split} adds up to ${total}`).toBe(total)
  // Each assignment row says the same, in the same words.
  const rows = page.getByRole('heading', { name: 'To review by assignment' }).locator('..').getByRole('listitem')
  for (const r of await rows.all()) await expect(r).toContainText(/\d+ not released yet: \d+ waiting for review/)
})
