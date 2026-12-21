import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

// Round 12B (faculty). Everything it makes is test data, taught by test faculty made by the fixture
// (server/src/scripts/round12b-data.ts), dropped at the end. Demo and live records are only read.
const SERVER = fileURLToPath(new URL('../../server', import.meta.url))
const serverEnv = Object.fromEntries(
  readFileSync(`${SERVER}/.env`, 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
)
const fixture = (...args: string[]) =>
  execFileSync(process.execPath, ['../node_modules/tsx/dist/cli.mjs', 'src/scripts/e2e-round12b-fixture.ts', ...args], { cwd: SERVER, encoding: 'utf8' })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Fx = Record<string, any>
const RUN = `b${Date.now().toString(36)}`
let fx: Fx

async function login(page: Page, email: string) {
  await page.goto('/')
  await page.getByRole('button', { name: 'Sign in with email' }).click()
  await page.getByRole('textbox', { name: 'Email' }).fill(email)
  await page.locator('#password').fill(serverEnv.DEMO_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL(/\/(faculty|student)/)
}

const queueRows = (page: Page) => page.getByRole('complementary', { name: 'Queue' }).getByRole('listitem')
const activeRow = (page: Page) => page.getByRole('complementary', { name: 'Queue' }).locator('button[aria-current="true"]')
const marksBox = (page: Page, i = 0) => page.getByRole('spinbutton').nth(i)
const sParam = (page: Page) => new URL(page.url()).searchParams.get('s')

/** Header (centre), active queue row, footer line and URL all name the same student. */
async function expectOneStudent(page: Page, key: string) {
  const name = fx.names[key]
  await expect(page.getByRole('region', { name: 'Student work' }).getByText(name, { exact: true }).first()).toBeVisible({ timeout: 20_000 })
  await expect(activeRow(page)).toContainText(name)
  await expect(page.getByTestId('footer-student')).toContainText(name)
  expect(sParam(page)).toBe(fx.subs[key])
}

test.describe.configure({ mode: 'serial' })
test.beforeAll(() => {
  fx = JSON.parse(fixture('create', RUN).trim().split('\n').pop()!) as Fx
})
test.afterAll(() => {
  console.log('cleanup', fixture('drop', RUN).trim())
})

test('#1 the open submission is always one the filtered queue shows; empty filter clears everything', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page, fx.f1_email)
  // Karthik's case: a medium-confidence partial match is open, then a filter that hides it.
  await page.goto(`/faculty/review/${fx.queue}?s=${fx.subs.aarav}`)
  await expectOneStudent(page, 'aarav')
  await page.getByLabel('Confidence', { exact: true }).selectOption('high')
  // Selection moves to a submission the filter shows (Bela or Eshan: high confidence), never stays on Aarav.
  await expect.poll(() => sParam(page)).not.toBe(fx.subs.aarav)
  const now = Object.entries(fx.subs).find(([, id]) => id === sParam(page))![0]
  expect(['bela', 'eshan']).toContain(now)
  await expectOneStudent(page, now)
  await expect(page.getByText(fx.names.aarav)).toHaveCount(0)

  // A filter that keeps the open one keeps it.
  await page.getByLabel('Confidence', { exact: true }).selectOption('all')
  await queueRows(page).filter({ hasText: fx.names.diya }).getByRole('button').click()
  await expectOneStudent(page, 'diya')
  await page.getByLabel('Confidence', { exact: true }).selectOption('medium')
  await expectOneStudent(page, 'diya')

  // Nothing matches: no student, no marks, no actions; the URL has no submission.
  await page.getByLabel('Status', { exact: true }).selectOption('reviewed')
  await page.getByLabel('Confidence', { exact: true }).selectOption('low')
  await expect(page.getByText('No submissions match these filters.')).toBeVisible()
  await expect(page.getByText('No submission selected')).toBeVisible()
  await expect(page.getByRole('spinbutton')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Release and next|Save and next/ })).toHaveCount(0)
  await expect(page.getByTestId('footer-student')).toHaveCount(0)
  await expect.poll(() => sParam(page)).toBeNull()
})

test('#1 rapid switching and an out-of-order answer: the slow, older answer never replaces the student on screen', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page, fx.f1_email)
  await page.goto(`/faculty/review/${fx.queue}?s=${fx.subs.bela}`)
  await expectOneStudent(page, 'bela')
  // Diya's review answers 2.5 s late; Gauri's at once. Click Diya, then Gauri straight away.
  let slowDone = false
  await page.route(`**/api/faculty/review/${fx.subs.diya}`, async (r) => {
    await new Promise((res) => setTimeout(res, 2500))
    await r.continue().catch(() => undefined)
    slowDone = true
  })
  await queueRows(page).filter({ hasText: fx.names.diya }).getByRole('button').click()
  // While Diya loads, nothing can be saved or released (no actions until her data is in).
  await expect(page.getByRole('button', { name: /Release and next/ })).toHaveCount(0)
  await queueRows(page).filter({ hasText: fx.names.gauri }).getByRole('button').click()
  await expectOneStudent(page, 'gauri')
  await expect.poll(() => slowDone, { timeout: 10_000 }).toBe(true)
  await page.waitForTimeout(500)
  await expectOneStudent(page, 'gauri')
  // Gauri's marks (off-topic: the AI's marks with every skill at full) are on screen, not Diya's (first skill max − 1).
  await expect(page.getByText(/Off-topic submission · needs manual review/)).toBeVisible()
})

test('#1 unsaved edits + a filter that hides them asks first; the edits are kept as a draft; no leak to the next student', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page, fx.f1_email)
  await page.goto(`/faculty/review/${fx.queue}?s=${fx.subs.diya}`)
  await expectOneStudent(page, 'diya')
  const first = marksBox(page)
  const max = fx.rubric[0].max_marks
  await first.fill(String(max - 0.5))
  await page.getByLabel('Note to student').fill('Diya only: check Q2.')
  // "Ready to release" hides Diya (medium confidence): asked first.
  await page.getByLabel('Status', { exact: true }).selectOption('ready')
  await expect(page.getByRole('dialog', { name: "Your changes aren't saved as a review" })).toBeVisible()
  await page.getByRole('button', { name: 'Keep editing' }).click()
  await expect(page.getByLabel('Status', { exact: true })).toHaveValue('todo')
  await expectOneStudent(page, 'diya')
  await expect(first).toHaveValue(String(max - 0.5))
  // Now change it for real: another student opens with their own marks and an empty note.
  await page.getByLabel('Status', { exact: true }).selectOption('ready')
  await page.getByRole('button', { name: 'Change filter' }).click()
  await expect.poll(() => sParam(page)).not.toBe(fx.subs.diya)
  await expect(page.getByLabel('Note to student')).toHaveValue('')
  await expect(page.getByText('Diya only: check Q2.')).toHaveCount(0)
  // Back to Diya: her edits come back from the draft (saved when her panel closed).
  await page.getByLabel('Status', { exact: true }).selectOption('todo')
  await queueRows(page).filter({ hasText: fx.names.diya }).getByRole('button').click()
  await expectOneStudent(page, 'diya')
  await expect(page.getByText(/Unsaved changes restored/)).toBeVisible({ timeout: 15_000 })
  await expect(marksBox(page)).toHaveValue(String(max - 0.5))
  await page.getByRole('button', { name: 'Discard changes' }).click()
  // Back to the AI draft (its first skill is max − 1).
  await expect(marksBox(page)).toHaveValue(String(max - 1))
})

test('#3 badges, filters and counts agree; every closer-look row says why', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page, fx.f1_email)
  await page.goto(`/faculty/review/${fx.queue}`)
  await expect(queueRows(page).first()).toBeVisible({ timeout: 20_000 })
  const status = page.getByLabel('Status', { exact: true })
  await expect(status.locator('option[value="closer_look"]')).toHaveText('Needs a closer look (5)')
  await expect(status.locator('option[value="ready"]')).toHaveText('Ready to release (2)')
  await status.selectOption('closer_look')
  await expect(queueRows(page)).toHaveCount(5)
  for (const k of ['aarav', 'chirag', 'diya', 'farah', 'gauri']) await expect(queueRows(page).filter({ hasText: fx.names[k] })).toHaveCount(1)
  // Karthik's case: the partial-match row is in "Needs a closer look" and says so.
  await expect(queueRows(page).filter({ hasText: fx.names.aarav })).toContainText('Partial match')
  for (const k of ['aarav', 'diya', 'farah', 'gauri']) await expect(queueRows(page).filter({ hasText: fx.names[k] }).getByTestId('queue-reason')).toBeVisible()
  await status.selectOption('ready')
  await expect(queueRows(page)).toHaveCount(2)
  await expect(queueRows(page).filter({ hasText: fx.names.bela })).toContainText('Ready to release')
  await expect(queueRows(page).filter({ hasText: fx.names.eshan })).toContainText('Reviewed · ready to release')
  // Medium filter: every medium badge row is there (the partial match too: confidence is the draft's own).
  await status.selectOption('todo')
  await page.getByLabel('Confidence', { exact: true }).selectOption('medium')
  await expect(queueRows(page)).toHaveCount(2)
  await expect(queueRows(page).filter({ hasText: fx.names.aarav })).toHaveCount(1)
  await expect(queueRows(page).filter({ hasText: fx.names.diya })).toHaveCount(1)
})

test('#7 footer names the student and the score; late shows "final"; a double click sends one save', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page, fx.f1_email)
  await page.goto(`/faculty/review/${fx.queue}?s=${fx.subs.chirag}`)
  await expectOneStudent(page, 'chirag')
  await expect(page.getByTestId('footer-student')).toContainText(/\d+(\.\d+)?\/\d+ final/)
  // Footer sits above the actions and stays in view.
  const footer = page.getByTestId('footer-student')
  await expect(footer).toBeInViewport()
  const puts: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'PUT' && new RegExp(`/faculty/review/${fx.subs.chirag}$`).test(new URL(r.url()).pathname)) puts.push(r.url())
  })
  await page.getByRole('button', { name: 'Save and next' }).dblclick()
  await expect(page.getByText('Review saved').first()).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(800)
  expect(puts.length).toBe(1)
})

test('#4 preview as student is the student result page (lost marks, biggest gap, evidence), with Ask for review off and nothing saved', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await login(page, fx.f1_email)
  await page.goto(`/faculty/review/${fx.queue}?s=${fx.subs.diya}`)
  await expectOneStudent(page, 'diya')
  const writes: string[] = []
  page.on('request', (r) => {
    if (['PUT', 'DELETE'].includes(r.method()) || (r.method() === 'POST' && !/\/preview$/.test(r.url()))) writes.push(`${r.method()} ${r.url()}`)
  })
  await page.getByRole('button', { name: 'Preview as student' }).click()
  const dlg = page.getByRole('dialog')
  const body = dlg.getByTestId('student-preview')
  await expect(body.getByText('Where you lost marks')).toBeVisible({ timeout: 20_000 })
  // Same rule as the student page: "Biggest gap" marks the first lost skill only when more than one skill lost marks.
  const lostItems = await body.locator('li[id^="lost-"]').count()
  expect(lostItems).toBeGreaterThan(0)
  if (lostItems > 1) await expect(body.getByText(/Biggest gap/).first()).toBeVisible()
  await expect(body.getByRole('button', { name: /Ask for review/ }).first()).toBeDisabled()
  await expect(body.getByRole('button', { name: /Ask for a review of the overall result/ })).toBeDisabled()
  expect(await dlg.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await page.keyboard.press('Escape')
  expect(writes).toEqual([])
})

test('#5 released: final marks first, the AI draft second; drawer too', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page, fx.f1_email)
  await page.goto(`/faculty/review/${fx.queue}?s=${fx.subs.hari}`)
  const head = page.getByTestId('released-score')
  await expect(head).toContainText('Released result', { timeout: 20_000 })
  await expect(head).toContainText(String(fx.hari_final))
  await expect(head.getByTestId('ai-suggested')).toContainText(`AI suggested ${fx.hari_ai}`)
  await expect(head.getByTestId('ai-suggested')).toContainText('faculty adjusted')
  await expect(head).toContainText('late penalty')
  await expect(page.getByText(new RegExp(`^Released .* by ${fx.f1_name}`)).first()).toBeVisible()
  // The submissions drawer (assignment page) leads with the same released result.
  await page.goto(`/faculty/assignments/${fx.queue}`)
  await page.getByRole('row').filter({ hasText: fx.names.hari }).click()
  const drawer = page.getByTestId('released-summary')
  await expect(drawer).toContainText('Released result', { timeout: 20_000 })
  await expect(drawer).toContainText(String(fx.hari_final))
  await expect(drawer).toContainText(`by ${fx.f1_name}`)
  await expect(drawer.getByTestId('ai-suggested')).toContainText('faculty adjusted')
})

test('#2 late joiner is "Not assigned" and the counts leave them out', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page, fx.f1_email)
  await page.goto(`/faculty/assignments/${fx.shared}`)
  await expect(page.getByText('2 / 9 submitted')).toBeVisible({ timeout: 20_000 })
  const late = page.getByRole('row').filter({ hasText: fx.names.late })
  await expect(late).toContainText('Not assigned')
  await expect(late).not.toContainText('Missing')
  await expect(page.getByRole('row').filter({ hasText: fx.names.multi })).toHaveCount(1)
})

test('#6 #8 bulk release: one list, counts from the server, honest wording, one request on a double click; counts refresh', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page, fx.f1_email)
  await page.goto(`/faculty/review/${fx.queue}`)
  // Test #7 saved a review for Chirag, so a saved review joins Bela and Eshan in "Ready to release".
  const open = page.getByRole('button', { name: 'Release 3 results' })
  await expect(open).toBeVisible({ timeout: 20_000 })
  await open.click()
  const summary = page.getByTestId('bulk-summary')
  await expect(summary).toHaveText('Release 3 results · Needs individual review: 4 (1 off-topic, 1 needs manual review, 2 medium confidence)')
  const dlg = page.getByRole('dialog')
  await expect(dlg).toContainText('Edit marks, then Re-release')
  await expect(dlg).not.toContainText('only through a student concern')
  const posts: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/release$/.test(new URL(r.url()).pathname)) posts.push(r.url())
  })
  await dlg.getByRole('button', { name: 'Release 3', exact: true }).dblclick()
  await expect(page.getByText('3 results released').first()).toBeVisible({ timeout: 20_000 })
  expect(posts.length).toBe(1)
  // The queue counts and the button follow (no reload).
  await expect(page.getByLabel('Status', { exact: true }).locator('option[value="ready"]')).toHaveText('Ready to release (0)')
  await expect(page.getByRole('button', { name: /Release [1-9]\d* results?/ })).toHaveCount(0)
})

test('admin and phones: faculty review is laptop-only, no page scrolls sideways at 375px', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await login(page, fx.f1_email)
  for (const path of ['/faculty', `/faculty/review/${fx.queue}`, '/faculty/assignments', `/faculty/assignments/${fx.shared}`]) {
    await page.goto(path)
    await page.waitForLoadState('networkidle')
    const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(over, path).toBeLessThanOrEqual(0)
  }
})
