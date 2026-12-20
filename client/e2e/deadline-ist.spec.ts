import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

// Audit P1-7: the deadline a faculty member types is India time, whatever the browser's time zone.
// Runs with the browser on UTC and on US Pacific time; both must save and show 26 Dec, 23:59 IST.
const API = (process.env.E2E_API ?? 'http://localhost:4011').replace(/\/$/, '')
// Round 6: the draft this test publishes is a test row; drop it afterwards (it was left behind on every run).
const SERVER = fileURLToPath(new URL('../../server', import.meta.url))
const drop = (id: string) =>
  execFileSync(process.execPath, ['../node_modules/tsx/dist/cli.mjs', 'src/scripts/e2e-release-fixture.ts', 'drop', id], { cwd: SERVER, encoding: 'utf8' })

async function facultyLogin(page: Page) {
  await page.goto('/')
  await page.getByRole('tab', { name: 'Faculty' }).click()
  await page.getByRole('button', { name: 'Continue as Faculty' }).click()
  await page.waitForURL(/\/faculty/)
}

for (const zone of ['UTC', 'America/Los_Angeles']) {
  test.describe(`browser on ${zone}`, () => {
    test.use({ timezoneId: zone })
    test(`deadline typed as 26 Dec 23:59 is saved and shown as IST (${zone})`, async ({ page, request }) => {
      await facultyLogin(page)
      const token = await page.evaluate(() => {
        const k = Object.keys(localStorage).find((x) => x.includes('auth-token'))!
        return JSON.parse(localStorage.getItem(k)!).access_token as string
      })
      const auth = { Authorization: `Bearer ${token}` }
      const made = await request.post(`${API}/api/faculty/assignments/drafts`, { headers: auth, data: { source: 'template', template_id: 'sql-joins-groupby' } })
      const { id } = (await made.json()) as { id: string }
      try {
      await page.goto(`/faculty/assignments/${id}`)
      const input = page.getByLabel('Deadline (IST)')
      await input.fill('2026-12-26T23:59')
      await expect(page.getByText('Students see 26 Dec, 23:59 IST')).toBeVisible()
      await expect(page.getByText('IST', { exact: true })).toBeVisible()
      await page.getByRole('button', { name: /^Publish/ }).click()
      await page.waitForURL(/\/faculty\/assignments$/, { timeout: 30_000 })
      const saved = (await (await request.get(`${API}/api/faculty/assignments/${id}`, { headers: auth })).json()) as { deadline: string }
      expect(new Date(saved.deadline).toISOString()).toBe('2026-12-26T18:29:00.000Z')
      await page.goto(`/faculty/assignments/${id}`)
      await expect(page.getByText(/26 Dec, 23:59 IST/).first()).toBeVisible()
      } finally {
        drop(id)
      }
    })
  })
}
