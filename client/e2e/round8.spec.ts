import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

// Round 8: a 35-question draft (like the live "Data Toolkit" one) publishes; a problem names its field in
// "Checked before you publish", and "Show" takes the faculty to it. The draft is a test row, dropped at the end.
const API = (process.env.E2E_API ?? 'http://localhost:4011').replace(/\/$/, '')
const SERVER = fileURLToPath(new URL('../../server', import.meta.url))
const drop = (id: string) =>
  execFileSync(process.execPath, ['../node_modules/tsx/dist/cli.mjs', 'src/scripts/e2e-release-fixture.ts', 'drop', id], { cwd: SERVER, encoding: 'utf8' })

async function facultyLogin(page: Page) {
  await page.goto('/')
  await page.getByRole('tab', { name: 'Faculty' }).click()
  await page.getByRole('button', { name: 'Continue as Faculty' }).click()
  await page.waitForURL(/\/faculty/)
}

test('35-question draft: field named in the checks, "Show" points at it, then it publishes', async ({ page, request }) => {
  await facultyLogin(page)
  const token = await page.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => x.includes('auth-token'))!
    return JSON.parse(localStorage.getItem(k)!).access_token as string
  })
  const auth = { Authorization: `Bearer ${token}` }
  const made = await request.post(`${API}/api/faculty/assignments/drafts`, { headers: auth, data: { source: 'template', template_id: 'notebook-churn' } })
  const { id } = (await made.json()) as { id: string }
  try {
    const got = (await (await request.get(`${API}/api/faculty/assignments/${id}`, { headers: auth })).json()) as { draft: { questions: unknown[] } }
    const questions = Array.from({ length: 35 }, (_, k) => ({ prompt: `Question ${k + 1} about NumPy or Pandas.`, reference_query: '', order_matters: false }))
    const put = await request.put(`${API}/api/faculty/assignments/${id}/draft`, { headers: auth, data: { ...got.draft, questions } })
    expect(put.status()).toBe(200)

    await page.goto(`/faculty/assignments/${id}`)
    const panel = page.locator('section', { has: page.getByRole('heading', { name: 'Checked before you publish' }) })
    await expect(panel.getByText('35 questions.')).toBeVisible()

    // A real problem: Q2 emptied. The checks list names it, the questions tick is no longer green, "Show" outlines Q2.
    await page.getByLabel('Question 2', { exact: true }).fill('')
    await expect(panel.getByText('Q2 has no text.')).toBeVisible({ timeout: 15_000 })
    await panel.locator('li', { hasText: 'Q2 has no text.' }).getByRole('button', { name: 'Show' }).click()
    await expect(page.locator('[data-field="q-1"]')).toHaveClass(/pk-field-flash/)
    await expect(page.getByLabel('Question 2', { exact: true })).toBeFocused()

    // Fixed → it publishes (the live bug was a generic 400 here).
    await page.getByLabel('Question 2', { exact: true }).fill('Question 2 about NumPy or Pandas.')
    await expect(panel.getByText('Q2 has no text.')).toHaveCount(0, { timeout: 15_000 })
    await page.getByRole('button', { name: /^Publish/ }).click()
    await page.waitForURL(/\/faculty\/assignments$/, { timeout: 30_000 })
    const after = (await (await request.get(`${API}/api/faculty/assignments/${id}`, { headers: auth })).json()) as { status: string }
    expect(after.status).toBe('published')
  } finally {
    drop(id)
  }
})
