import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

// Round 12D phase 1 (student trust and status). Test rows only (server/src/scripts/e2e-round12d-fixture.ts, built on
// the Round 12B test world), dropped at the end, also on failure. Demo and live records are only read.
const SERVER = fileURLToPath(new URL('../../server', import.meta.url))
const API = process.env.E2E_API ?? 'http://localhost:4000'
const serverEnv = Object.fromEntries(
  readFileSync(`${SERVER}/.env`, 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
)
const fixture = (...args: string[]) =>
  execFileSync(process.execPath, ['../node_modules/tsx/dist/cli.mjs', 'src/scripts/e2e-round12d-fixture.ts', ...args], { cwd: SERVER, encoding: 'utf8' })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Fx = Record<string, any>
const RUN = `d${Date.now().toString(36)}`
let fx: Fx

async function login(page: Page, email: string) {
  await page.goto('/')
  await page.getByRole('button', { name: 'Sign in with email' }).click()
  await page.getByRole('textbox', { name: 'Email' }).fill(email)
  await page.locator('#password').fill(serverEnv.DEMO_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL(/\/(faculty|student)/)
}

const token = (page: Page) =>
  page.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => x.endsWith('-auth-token'))
    return k ? (JSON.parse(localStorage.getItem(k)!) as { access_token: string }).access_token : ''
  })
const call = async (page: Page, path: string) => {
  const r = await fetch(`${API}/api${path}`, { headers: { Authorization: `Bearer ${await token(page)}` } })
  return { status: r.status, json: r.headers.get('content-type')?.includes('json') ? await r.json() : null }
}

const WHEN = String.raw`\d{1,2} [A-Z][a-z]{2}, \d{2}:\d{2} IST`
const SCHEDULED_LINE = new RegExp(String.raw`^Your work has been reviewed\. Your result will be available on ${WHEN}\.$`)
const REPLACED_LINE = 'You submitted a newer version. Only your latest submission is used for marking.'

test.describe.configure({ mode: 'serial' })
test.beforeAll(() => {
  fx = JSON.parse(fixture('create', RUN).trim().split('\n').pop()!) as Fx
})
test.afterAll(() => {
  console.log('cleanup', fixture('drop', RUN).trim())
})

test('#1 scheduled result: home, assignment page and receipt say the same, also after a refresh; no marks before release', async ({ page }) => {
  await login(page, fx.emails.aarav)
  // Home: the short label, with the date.
  await page.goto('/student')
  const row = page.locator('li', { hasText: fx.open_title })
  await expect(row.getByText(new RegExp(`Reviewed · results open on ${WHEN}`)).first()).toBeVisible({ timeout: 30_000 })
  // Assignment page: the same status, and the consequence of resubmitting before the student can do it.
  await page.goto(`/student/assignments/${fx.open}`)
  await expect(page.getByTestId('latest-status-line')).toHaveText(new RegExp(`${SCHEDULED_LINE.source.slice(0, -1)} Submitted ${WHEN}\\.$`), { timeout: 30_000 })
  await expect(page.getByTestId('scheduled-resubmit-warning')).toBeVisible()
  await expect(page.getByText(/Waiting for faculty review|Your faculty will review it/)).toHaveCount(0)
  // Receipt, twice (the second time after a reload, with nothing cached).
  for (const pass of [1, 2]) {
    if (pass === 1) await page.goto(`/student/submissions/${fx.scheduled}`)
    else await page.reload()
    const card = page.getByTestId('progress-card')
    await expect(card.getByText(SCHEDULED_LINE)).toBeVisible({ timeout: 30_000 })
    await expect(card.getByRole('list', { name: 'Progress' }).getByRole('listitem')).toHaveText([
      /^Received.*done/,
      /^Checking.*done/,
      /^Faculty review.*done/,
      new RegExp(`^Result scheduled.*now.*Opens ${WHEN}`),
      /^Result available.*next/,
    ])
    await expect(page.getByText(/Waiting for faculty review|Your faculty is reviewing it|Your faculty will review it/)).toHaveCount(0)
    // No unreleased marks, percentage or feedback anywhere on the page.
    await expect(page.getByTestId('score-pct')).toHaveCount(0)
    await expect(page.getByText(/\d+(\.\d+)? \/ 10\b/)).toHaveCount(0)
    await expect(page.getByText(/Where you lost marks|What you did well/)).toHaveCount(0)
  }
  const api = await call(page, `/student/submissions/${fx.scheduled}`)
  expect(api.status).toBe(200)
  expect(api.json.result ?? null).toBeNull()
  expect(JSON.stringify(api.json)).not.toMatch(/total_final|final_result|ai_result/)
})

test('#2 an earlier attempt is history: "Earlier submission", a link to the latest, no active step and no polling', async ({ page }) => {
  await login(page, fx.emails.diya)
  const polls: string[] = []
  page.on('request', (r) => {
    if (new RegExp(`/submissions/${fx.replaced.old}/events`).test(r.url())) polls.push(r.url())
  })
  await page.goto(`/student/submissions/${fx.replaced.old}`)
  const card = page.getByTestId('progress-card')
  await expect(card.getByRole('heading', { name: 'Earlier submission' })).toBeVisible({ timeout: 30_000 })
  await expect(card.getByText(REPLACED_LINE)).toBeVisible()
  await expect(page.getByText('Replaced by a newer submission').first()).toBeVisible()
  await expect(page.getByText(/Your faculty is reviewing it|Waiting for faculty review|We'll notify you/)).toHaveCount(0)
  await expect(card.getByRole('list', { name: 'Progress' })).toHaveCount(0)
  await expect(page.locator('.animate-spin')).toHaveCount(0)
  // The detailed steps: nothing running; what was left is "not continued".
  await card.getByText('View processing details').click()
  await expect(card.getByText('In progress')).toHaveCount(0)
  // Settled after the first answer: no further fetches (a running receipt polls every 2 s). In dev, React StrictMode
  // mounts the effect twice, so up to 2 first fetches.
  await page.waitForTimeout(1_000)
  const first = polls.length
  expect(first).toBeGreaterThanOrEqual(1)
  expect(first).toBeLessThanOrEqual(2)
  await page.waitForTimeout(6_000)
  expect(polls.length).toBe(first)
  // The original receipt is kept (code + time), and the way forward is one click.
  await expect(page.getByText(/^Receipt #PK-D\w+ · submitted /)).toBeVisible()
  await card.getByRole('link', { name: 'View latest submission →' }).click()
  await expect(page).toHaveURL(new RegExp(`/student/submissions/${fx.replaced.latest}$`))
  await expect(page.getByTestId('progress-card').getByRole('heading', { name: 'Your progress' })).toBeVisible({ timeout: 30_000 })
})

test('#3 #8 released result: percentage from the raw marks (max 1 decimal), and a closed window leaves no orphan heading', async ({ page }) => {
  await login(page, fx.emails.hari)
  await page.goto(`/student/submissions/${fx.subs.hari}`)
  const pct = page.getByTestId('score-pct')
  await expect(pct).toBeVisible({ timeout: 30_000 })
  const api = await call(page, `/student/submissions/${fx.subs.hari}`)
  const { total_after_penalty: got, max_total: max } = api.json.result as { total_after_penalty: number; max_total: number }
  const expected = `${String(Math.round((got / max) * 1000) / 10).replace(/\.0$/, '')}%`
  await expect(pct).toHaveText(expected)
  await expect(pct).toHaveText(/^\d{1,3}(\.\d)?%$/)
  // Review window closed: the history stays, but no "Something else…" container without a form.
  await expect(page.getByText(/the review window closed on/).first()).toBeVisible()
  await expect(page.getByText('Something else, or about the result as a whole?')).toHaveCount(0)
  await expect(page.getByTestId('overall-review')).toHaveCount(0)
})

test('#9 switching person clears the previous person\'s toasts and screen state', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page, fx.f1_email)
  await page.goto(`/faculty/review/${fx.queue}?s=${fx.subs.bela}`)
  await page.getByRole('button', { name: /^Release and next/ }).click()
  const toast = page.getByText(/Result released to /)
  await expect(toast.first()).toBeVisible({ timeout: 20_000 })
  // Straight to another person, while the toast would still be on screen.
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(toast).toHaveCount(0)
  await login(page, fx.emails.aarav)
  await expect(page.getByText(/Result released to |Release scheduled|Changes saved/)).toHaveCount(0)
})

test('student isolation: another student\'s submission, the faculty review and admin data are refused', async ({ page }) => {
  await login(page, fx.emails.aarav)
  expect((await call(page, `/student/submissions/${fx.replaced.latest}`)).status).toBe(404)
  expect((await call(page, `/student/submissions/${fx.subs.hari}`)).status).toBe(404)
  expect([401, 403]).toContain((await call(page, `/faculty/review/${fx.subs.hari}`)).status)
  expect([401, 403]).toContain((await call(page, '/admin/overview')).status)
  expect([403, 404]).toContain((await call(page, `/submissions/${fx.replaced.latest}/events`)).status)
})

test('double submit sends one submission: one receipt', async ({ page }) => {
  await login(page, fx.emails.late)
  await page.goto(`/student/assignments/${fx.open}`)
  const boxes = page.getByRole('textbox', { name: /^Your query for Q\d+$/ })
  await expect(boxes.first()).toBeVisible({ timeout: 30_000 })
  const n = await boxes.count()
  for (let i = 1; i <= n; i++) {
    await page.getByRole('textbox', { name: `Your query for Q${i}` }).click()
    await page.keyboard.press('Control+A')
    await page.keyboard.press('Delete')
    await page.keyboard.type(`SELECT ${i};`, { delay: 0 })
  }
  const posts: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/student\/assignments\/[^/]+\/submissions$/.test(new URL(r.url()).pathname)) posts.push(r.url())
  })
  const submitBtn = page.getByRole('button', { name: 'Submit for evaluation' })
  await expect(submitBtn).toBeEnabled({ timeout: 30_000 })
  await submitBtn.dblclick()
  await page.waitForURL(/\/student\/submissions\/[0-9a-f-]{36}/, { timeout: 30_000 })
  expect(posts.length).toBe(1)
  const list = await call(page, `/student/assignments/${fx.open}`)
  expect(list.status).toBe(200)
  expect((list.json.submissions as unknown[]).length).toBe(1)
})

// ---------------- Phase 2 (student UI clarity)

test('#10 home: title once, batches as "+1", at most 4 tiles, the batch filter scopes the tiles, exact IST deadline', async ({ page }) => {
  await login(page, fx.emails.multi)
  await page.goto('/student')
  await expect(page.getByRole('heading', { name: 'My assignments' })).toHaveCount(1, { timeout: 30_000 })
  // Compact batches; the full names one click away.
  const more = page.getByRole('button', { name: 'Show all 2 batches' })
  await expect(more).toHaveText('+1')
  await more.click()
  await expect(page.getByRole('dialog').or(page.locator('[data-slot="popover-content"]')).getByText(fx.batchB_name)).toBeVisible()
  await page.keyboard.press('Escape')
  // At most four tiles.
  const tiles = page.locator('a.rounded-xl.border, div.rounded-xl.border').filter({ has: page.locator('span.text-\\[26px\\]') })
  expect(await tiles.count()).toBeLessThanOrEqual(4)
  // "Due in N days" with the exact IST time beside it.
  const openRow = page.locator('li', { hasText: fx.open_title })
  await expect(openRow.getByText(/^Due in \d+ days?$/)).toBeVisible()
  await expect(openRow.getByText(/^\d{1,2} [A-Z][a-z]{2}, \d{2}:\d{2} IST$/)).toBeVisible()
  // Filter to the DS batch: only the shared assignment; the tiles count that batch, and say so.
  const tile = (label: string) => page.locator('a', { hasText: label }).first()
  const num = async (label: string) => Number(await tile(label).locator('span.text-\\[26px\\]').innerText())
  await page.getByRole('group', { name: 'Filter by batch' }).getByRole('button', { name: /DS batch/ }).click()
  await expect(page.getByText(/^Counts for /)).toBeVisible()
  await expect(page.locator('li', { hasText: fx.open_title })).toHaveCount(0)
  expect(await num('Due in next 7 days')).toBe(0)
  const facultyHeading = await page.locator('h3', { hasText: /^With faculty ·/ }).innerText()
  expect(await num('With faculty')).toBe(Number(facultyHeading.match(/· (\d+)/)?.[1]))
})

test('#11 #13 #15 result header and skills: one "Released", the checks line, "View reason", rubric level', async ({ page }) => {
  await login(page, fx.emails.hari)
  await page.goto(`/student/submissions/${fx.subs.hari}`)
  const score = page.getByRole('region', { name: 'Your score' })
  await expect(score).toBeVisible({ timeout: 30_000 })
  await expect(score.getByText('Released', { exact: true })).toHaveCount(0)
  await expect(score.getByText(/Released \d/)).toHaveCount(1)
  await expect(page.getByTestId('checks-summary')).toHaveText('3 queries run by code · 1 matched · 2 need attention')
  // "See where you lost marks" next to the score goes to the section.
  await page.getByTestId('see-lost').click()
  await expect(page).toHaveURL(/#lost-marks$/)
  // "View reason" (accessible name says which skill and how much) lands on that deduction, focused.
  const first = fx.rubric[0] as { id: string; name: string; max_marks: number }
  const link = page.getByRole('link', { name: new RegExp(`^View reason: ${first.name}, 1 mark lost$`) })
  await expect(link).toHaveText('View reason')
  await link.click()
  await expect(page.locator(`#lost-${first.id}`)).toBeFocused()
  await expect(page.getByText(/see why below/)).toHaveCount(0)
  // Rubric level: the output skill says what the code counted; a level only when one equals the mark.
  const skill = page.locator(`#skill-${first.id}`)
  await expect(skill.getByTestId('level-line')).toContainText('1 of 3 answers matched.')
  await expect(skill.getByTestId('level-line')).not.toContainText('This falls in')
  const full = fx.rubric[1] as { id: string; name: string; max_marks: number }
  await expect(page.locator(`#skill-${full.id}`).getByTestId('level-line')).toContainText(`This falls in the Full level, worth ${full.max_marks} of ${full.max_marks} marks.`)
  await page.locator(`#skill-${full.id}`).getByText('How this was scored').click()
  await expect(page.locator(`#skill-${full.id}`).getByText(/^Partial · 1 mark/)).toBeVisible()
  // Feedback headings.
  await expect(page.getByText(/Also improve next|^Improve next$/)).toHaveCount(0)
})

test('#14 an evidence chip opens its query tab, highlighted, with a way back; tabs are named Q1…', async ({ page }) => {
  await login(page, fx.emails.hari)
  await page.goto(`/student/submissions/${fx.subs.hari}`)
  const tabs = page.getByRole('tablist', { name: 'Questions' })
  await expect(tabs.getByRole('tab')).toHaveCount(3, { timeout: 30_000 })
  await expect(tabs.getByRole('tab', { name: 'Q1', exact: true })).toHaveAttribute('aria-selected', 'true')
  const first = fx.rubric[0] as { id: string; name: string }
  const lost = page.locator(`#lost-${first.id}`)
  await lost.getByText('View evidence').click()
  await lost.getByRole('button', { name: 'Go to Q2' }).click()
  await expect(tabs.getByRole('tab', { name: 'Q2', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#sql-results')).toBeFocused()
  await expect(page.getByRole('tabpanel')).toContainText('Q2:')
  await page.getByRole('button', { name: `← Back to ${first.name}` }).click()
  await expect(lost).toBeFocused()
})

test('#16 review request: the form names the skill and the mark; an open request has no second form', async ({ page }) => {
  await login(page, fx.emails.multi)
  await page.goto(`/student/submissions/${fx.subs.multi}`)
  const c = fx.concern_criterion as { id: string; name: string; marks: number; max: number }
  const lost = page.locator(`#lost-${c.id}`)
  await expect(lost.getByTestId('concern-status')).toHaveText(/^Sent to faculty · \d{1,2} [A-Z][a-z]{2}/, { timeout: 30_000 })
  await expect(lost.getByRole('button', { name: /Ask for (a )?review/ })).toHaveCount(0)
  // Another skill: the form shows which mark and until when.
  const other = fx.rubric[1] as { id: string; max_marks: number }
  await page.locator(`#skill-${other.id}`).getByRole('button', { name: 'Ask for review' }).click()
  await expect(page.getByTestId('concern-mark')).toHaveText(new RegExp(`^Your mark: ${other.max_marks} / ${other.max_marks} · Requests close on \\d{1,2} [A-Z][a-z]{2}`))
})
