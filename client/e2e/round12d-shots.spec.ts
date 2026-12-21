import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

// Round 12D #20 visual check: the student screens at 375, 1280×720 and 1280×576 → docs/round12d/.
// Runs only with SHOTS12D=1. Test-fixture screens use e2e-round12d-fixture.ts rows (dropped at the end); demo
// screens (the notebook upload, the GitHub/RAG form) are only looked at: files are picked and links typed so the
// quick checks run (read-only), nothing is submitted.
const OUT = fileURLToPath(new URL('../../docs/round12d', import.meta.url))
const SERVER = fileURLToPath(new URL('../../server', import.meta.url))
const API = process.env.E2E_API ?? 'http://localhost:4000'
const FILES = process.env.SHOT_FILES ?? ''
const serverEnv = Object.fromEntries(
  readFileSync(`${SERVER}/.env`, 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
)
const fixture = (...args: string[]) =>
  execFileSync(process.execPath, ['../node_modules/tsx/dist/cli.mjs', 'src/scripts/e2e-round12d-fixture.ts', ...args], { cwd: SERVER, encoding: 'utf8' })
const WIDE = { name: '1280', width: 1280, height: 720 }
const SHORT = { name: '1280x576', width: 1280, height: 576 }
const PHONE = { name: '375', width: 375, height: 740 }
const RUN = `v${Date.now().toString(36)}`
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let fx: Record<string, any>

test.skip(!process.env.SHOTS12D, 'set SHOTS12D=1 to take the Round 12D screenshots')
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
const token = (page: Page) =>
  page.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => x.endsWith('-auth-token'))
    return k ? (JSON.parse(localStorage.getItem(k)!) as { access_token: string }).access_token : ''
  })
async function firstOfType(page: Page, type: string, prefer?: RegExp) {
  const r = await fetch(`${API}/api/student/assignments`, { headers: { Authorization: `Bearer ${await token(page)}` } })
  const j = (await r.json()) as { assignments: { id: string; submission_type: string; closed: boolean; title: string; latest?: { status: string } | null }[] }
  const ok = j.assignments.filter((a) => a.submission_type === type && !a.closed && a.latest?.status !== 'released' && !a.title.startsWith('['))
  return (prefer && ok.find((a) => prefer.test(a.title))) || ok[0]
}

/** Full page unless `screen`; fails on a sideways scroll. */
async function shot(page: Page, file: string, screen = false) {
  await page.waitForLoadState('networkidle')
  await page.waitForTimeout(400)
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(over, `${file} scrolls sideways`).toBeLessThanOrEqual(0)
  await page.screenshot({ path: `${OUT}/${file}.png`, fullPage: !screen })
}
async function each(page: Page, sizes: { name: string; width: number; height: number }[], file: string, go: () => Promise<void>, screen = false) {
  for (const s of sizes) {
    await page.setViewportSize({ width: s.width, height: s.height })
    await go()
    await shot(page, `${file}-${s.name}`, screen)
  }
}

test('home: several states + scheduled; batch "+1"', async ({ page }) => {
  await login(page, fx.emails.aarav)
  await each(page, [WIDE, PHONE], '01-home-scheduled', async () => {
    await page.goto('/student')
    await expect(page.getByTestId('scheduled-line')).toBeVisible({ timeout: 30_000 })
  })
  await page.evaluate(() => localStorage.clear())
  await login(page, fx.emails.multi)
  await each(page, [WIDE, PHONE], '02-home-two-batches', async () => {
    await page.goto('/student')
    await page.getByRole('button', { name: 'Show all 2 batches' }).click()
    await expect(page.locator('[data-slot="popover-content"]').getByText(fx.batchB_name)).toBeVisible()
  })
})

test('SQL editor, receipt, scheduled result, earlier submission', async ({ page }) => {
  await login(page, fx.emails.late)
  await each(page, [WIDE, SHORT, PHONE], '03-sql-editor', async () => {
    await page.goto(`/student/assignments/${fx.open}`)
    await expect(page.getByRole('textbox', { name: 'Your query for Q1' })).toBeVisible({ timeout: 30_000 })
  }, true)
  await page.evaluate(() => localStorage.clear())
  await login(page, fx.emails.aarav)
  await each(page, [WIDE, PHONE], '04-scheduled-result', async () => {
    await page.goto(`/student/submissions/${fx.scheduled}`)
    await expect(page.getByTestId('progress-card')).toBeVisible({ timeout: 30_000 })
  })
  await each(page, [WIDE, PHONE], '05-assignment-scheduled-resubmit-warning', async () => {
    await page.goto(`/student/assignments/${fx.open}`)
    await expect(page.getByTestId('scheduled-resubmit-warning')).toBeVisible({ timeout: 30_000 })
  })
  await page.evaluate(() => localStorage.clear())
  await login(page, fx.emails.diya)
  await each(page, [WIDE, PHONE], '06-receipt-latest', async () => {
    await page.goto(`/student/submissions/${fx.replaced.latest}`)
    await expect(page.getByTestId('progress-card')).toBeVisible({ timeout: 30_000 })
    await page.getByText('View processing details').click()
  })
  await each(page, [WIDE, PHONE], '07-earlier-submission', async () => {
    await page.goto(`/student/submissions/${fx.replaced.old}`)
    await expect(page.getByRole('heading', { name: 'Earlier submission' })).toBeVisible({ timeout: 30_000 })
  })
})

test('results: partial (evidence expanded, query tab), full-ish, off-topic, review request', async ({ page }) => {
  await login(page, fx.emails.hari)
  await each(page, [WIDE, PHONE], '08-result-partial', async () => {
    await page.goto(`/student/submissions/${fx.subs.hari}`)
    await expect(page.getByTestId('checks-summary')).toBeVisible({ timeout: 30_000 })
  })
  await each(page, [WIDE, PHONE], '09-result-evidence-to-query', async () => {
    await page.goto(`/student/submissions/${fx.subs.hari}`)
    const lost = page.locator(`#lost-${fx.rubric[0].id}`)
    await lost.getByText('View evidence').click()
    await lost.getByRole('button', { name: 'Go to Q2' }).click()
    await expect(page.locator('#sql-results')).toBeFocused()
    await page.waitForTimeout(700)
  }, true)
  await page.evaluate(() => localStorage.clear())
  await login(page, fx.emails.multi)
  await each(page, [WIDE, PHONE], '10-result-review-request', async () => {
    await page.goto(`/student/submissions/${fx.subs.multi}`)
    await page.locator(`#skill-${fx.rubric[1].id}`).getByRole('button', { name: 'Ask for review' }).click()
    await expect(page.getByTestId('concern-mark')).toBeVisible({ timeout: 30_000 })
  })
  await page.evaluate(() => localStorage.clear())
  await login(page, fx.emails.gauri)
  await each(page, [WIDE, PHONE], '11-result-off-topic', async () => {
    await page.goto(`/student/submissions/${fx.subs.gauri}`)
    await expect(page.getByText("This work doesn't match the assignment")).toBeVisible({ timeout: 30_000 })
  })
})

test('demo forms (look only): notebook upload with an error and a warning; GitHub/RAG form with a Drive link', async ({ page }) => {
  test.skip(!FILES, 'set SHOT_FILES to a folder with notes.txt and churn_not_run.ipynb')
  await page.goto('/')
  await page.getByRole('tab', { name: 'Student' }).click()
  await page.getByRole('button', { name: 'Continue as Student' }).click()
  await page.waitForURL(/student/)
  const nb = await firstOfType(page, 'notebook')
  if (nb) {
    await each(page, [WIDE, SHORT, PHONE], '12-upload-error', async () => {
      await page.goto(`/student/assignments/${nb.id}`)
      await page.locator('input[type=file]').first().setInputFiles(`${FILES}/notes.txt`)
      await page.waitForTimeout(1500)
    }, true)
    await each(page, [WIDE, SHORT, PHONE], '13-upload-warning', async () => {
      await page.goto(`/student/assignments/${nb.id}`)
      await page.locator('input[type=file]').first().setInputFiles(`${FILES}/churn_not_run.ipynb`)
      await page.waitForTimeout(2500)
    }, true)
  }
  await page.evaluate(() => localStorage.clear())
  await login(page, 'student2@parakh.demo')
  const gh = await firstOfType(page, 'github', /PDF|chat|RAG|GenAI/i)
  if (gh) {
    await each(page, [WIDE, SHORT, PHONE], '14-github-rag-drive-link', async () => {
      await page.goto(`/student/assignments/${gh.id}`)
      const url = page.locator('#gh-url')
      await url.click()
      await url.fill('https://drive.google.com/file/d/1abc/view?usp=sharing')
      await url.blur()
      await expect(page.getByText(/This looks like a Google Drive link/)).toBeVisible({ timeout: 20_000 })
    }, true)
    await page.setViewportSize({ width: 1280, height: 720 })
    await shot(page, '15-github-rag-form-full-1280')
    await page.setViewportSize({ width: 375, height: 740 })
    await shot(page, '15-github-rag-form-full-375')
  }
})
