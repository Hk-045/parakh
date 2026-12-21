import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

// Round 3 P1-3 / P1-4: edit a mark → release → the student API shows the released result with that mark;
// a 409 on release shows a toast with the server's reason; no "Leave site?" prompt after release; a released
// result opens read-only, "Edit marks" → Save changes → Re-release reaches the student.
// The assignment is a throwaway one (server/src/scripts/e2e-release-fixture.ts), deleted at the end.
const API = (process.env.E2E_API ?? 'http://localhost:4011').replace(/\/$/, '')
const SERVER = fileURLToPath(new URL('../../server', import.meta.url))
const serverEnv = Object.fromEntries(
  readFileSync(`${SERVER}/.env`, 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
)
const fixture = (...args: string[]) =>
  execFileSync(process.execPath, ['../node_modules/tsx/dist/cli.mjs', 'src/scripts/e2e-release-fixture.ts', ...args], { cwd: SERVER, encoding: 'utf8' })

async function studentToken(email: string): Promise<string> {
  const r = await fetch(`${serverEnv.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: serverEnv.SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: serverEnv.DEMO_PASSWORD }),
  })
  return ((await r.json()) as { access_token: string }).access_token
}

async function facultyLogin(page: Page) {
  await page.goto('/')
  await page.getByRole('tab', { name: 'Faculty' }).click()
  await page.getByRole('button', { name: 'Continue as Faculty' }).click()
  await page.waitForURL(/\/faculty/)
}

test('Release: edited mark reaches the student, 409 shows a toast, no leave prompt, released page is read-only until Edit marks', async ({ page }) => {
  const fx = JSON.parse(fixture('create').trim().split('\n').pop()!) as { assignment: string; submission: string; first_criterion: string; first_max: number }
  try {
    const student = await studentToken('student3@parakh.demo')
    const result = async () =>
      (await (await fetch(`${API}/api/student/submissions/${fx.submission}`, { headers: { Authorization: `Bearer ${student}` } })).json()) as {
        result: { criteria: { marks: number }[] } | null
        submission?: { status: string }
      }
    expect((await result()).result, 'nothing before release').toBeNull()

    page.on('pageerror', (e) => console.log('page error:', e.stack))
    await facultyLogin(page)
    await page.goto(`/faculty/review/${fx.assignment}?s=${fx.submission}`)
    const mark = page.getByRole('textbox', { name: `${fx.first_criterion}: marks out of ${fx.first_max}` }).or(page.getByRole('spinbutton', { name: `${fx.first_criterion}: marks out of ${fx.first_max}` }))
    await expect(mark).toBeVisible({ timeout: 30_000 })
    await expect(mark).toBeEnabled()
    await mark.fill(String(fx.first_max)) // the AI gave max − 1

    // Preview as student (P1-5): no clipping or sideways scroll at 1280 and 1024.
    for (const width of [1280, 1024]) {
      await page.setViewportSize({ width, height: 720 })
      await page.getByRole('button', { name: 'Preview as student' }).click()
      const dlg = page.getByRole('dialog')
      await expect(dlg.getByText(fx.first_criterion).first()).toBeVisible({ timeout: 15_000 })
      const box = await dlg.boundingBox()
      expect(box!.x >= 0 && box!.x + box!.width <= width, `dialog inside ${width}px`).toBe(true)
      expect(await dlg.evaluate((el) => el.scrollWidth <= el.clientWidth), `no sideways scroll at ${width}px`).toBe(true)
      await page.keyboard.press('Escape')
    }
    await page.setViewportSize({ width: 1366, height: 768 })

    // A 409 on release: a toast with the server's reason, and nothing changes for the student.
    const reason = 'Someone else saved a review of this submission a moment ago. Reload to see their marks before releasing.'
    await page.route(`**/api/faculty/review/${fx.submission}/release`, (r) => r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: reason }) }))
    await page.getByRole('button', { name: /^Release and next/ }).click()
    await expect(page.getByText(reason).first()).toBeVisible({ timeout: 15_000 })
    expect((await result()).result, 'still nothing after a failed release').toBeNull()
    await page.unroute(`**/api/faculty/review/${fx.submission}/release`)
    await page.mouse.move(5, 5) // a hovered toast stays open; move away so it closes
    await expect(page.getByText(reason)).toHaveCount(0, { timeout: 20_000 })

    // The real release: the student gets exactly the edited mark.
    await expect(page.getByRole('button', { name: /^Release and next/ })).toBeEnabled({ timeout: 15_000 })
    await page.getByRole('button', { name: /^Release and next/ }).click()
    await expect(page.getByText(/Result released to /).first()).toBeVisible({ timeout: 15_000 })
    await expect.poll(async () => (await result()).result?.criteria[0].marks, { timeout: 15_000 }).toBe(fx.first_max)

    // No "Leave site?" prompt once the release is done.
    let prompts = 0
    page.on('dialog', async (d) => {
      prompts++
      await d.dismiss()
    })

    // The released result opens read-only: "Released … · Edit marks".
    await page.goto(`/faculty/review/${fx.assignment}?s=${fx.submission}`)
    await expect(page.getByText(/^Released \d/).first()).toBeVisible({ timeout: 30_000 })
    await expect(mark).toBeDisabled()
    await page.getByRole('button', { name: 'Edit marks' }).click()
    await expect(mark).toBeEnabled()
    await mark.fill(String(fx.first_max - 0.5))
    await expect(page.getByRole('button', { name: 'Re-release' })).toBeDisabled() // save first
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText("Changes saved. Re-release to update the student's result.").first()).toBeVisible({ timeout: 15_000 })
    expect((await result()).result?.criteria[0].marks, 'the student keeps the released mark until Re-release').toBe(fx.first_max)
    await page.getByRole('button', { name: 'Re-release' }).click()
    await expect(page.getByText(/Updated result released to /).first()).toBeVisible({ timeout: 15_000 })
    await expect.poll(async () => (await result()).result?.criteria[0].marks, { timeout: 15_000 }).toBe(fx.first_max - 0.5)
    await expect(mark).toBeDisabled({ timeout: 15_000 })

    await page.close({ runBeforeUnload: true })
    await new Promise((r) => setTimeout(r, 500))
    expect(prompts, 'no leave-page prompt after release').toBe(0)
  } finally {
    fixture('drop', fx.assignment)
  }
})
