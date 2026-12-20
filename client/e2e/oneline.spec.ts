import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

// Round 6 P0: single-line inputs dropped a character mid-URL ("management" → "manaement") once the quick check
// fired. Type real URLs key by key into the repo link, the deployed link and a sample box; the box, the request
// the quick check sends, and the box after the check answers must all hold exactly what was typed.
// Nothing is submitted: the quick check is mocked, so no repo is fetched and no row is written.
const SERVER = fileURLToPath(new URL('../../server', import.meta.url))
const serverEnv = Object.fromEntries(
  readFileSync(`${SERVER}/.env`, 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
)
const API = (process.env.E2E_API ?? 'http://localhost:4011').replace(/\/$/, '')

async function login(page: Page, email: string) {
  await page.goto('/')
  await page.getByRole('button', { name: 'Sign in with email' }).click()
  await page.getByRole('textbox', { name: 'Email' }).fill(email)
  await page.locator('#password').fill(serverEnv.DEMO_PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL(/\/student/)
}

const REPO = 'https://github.com/Kishansingh01/delivery-agent-management-system' // 65 characters
const DEPLOYED = 'https://delivery-agent-management-system.example-app.vercel.app/'

test('Repo link, deployed link and a sample box keep every typed character through the quick check', async ({ page }) => {
  await login(page, 'student2@parakh.demo')
  const token = await page.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => x.endsWith('-auth-token'))
    return k ? (JSON.parse(localStorage.getItem(k)!) as { access_token: string }).access_token : ''
  })
  const list = (await (await fetch(`${API}/api/student/assignments`, { headers: { Authorization: `Bearer ${token}` } })).json()) as {
    assignments: { id: string; submission_type: string; closed: boolean; deadline: string }[]
  }
  const target = list.assignments.find((a) => a.submission_type === 'github' && !a.closed && Date.parse(a.deadline) > Date.now())
  expect(target, 'an open GitHub assignment for student2').toBeTruthy()

  // The quick check answers like the server would, a little late (as a real repo lookup does).
  const sent: string[] = []
  await page.route('**/api/student/assignments/*/check', async (r) => {
    const body = r.request().postDataBuffer()?.toString('latin1') ?? ''
    sent.push(body.match(/name="github_url"\r\n\r\n([^\r]*)/)?.[1] ?? '')
    await new Promise((res) => setTimeout(res, 400))
    await r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, checks: [{ level: 'ok', text: 'Public repository found' }] }) })
  })

  await page.goto(`/student/assignments/${target!.id}`)
  // A slow machine (the live drops were on a deployed build): every render takes longer than a keystroke.
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.E2E_CPU_SLOWDOWN ?? 6) })
  const repo = page.locator('#gh-url')
  await expect(repo).toBeVisible({ timeout: 30_000 })
  await repo.click()
  await page.keyboard.type(REPO)
  await expect(repo).toHaveValue(REPO)
  await expect(page.getByText('Public repository found').first()).toBeVisible({ timeout: 15_000 })
  await expect(repo, 'still exact after the check answered').toHaveValue(REPO)
  expect(sent.at(-1), 'the quick check got the exact link').toBe(REPO)

  const deployed = page.locator('#gh-deployed')
  await deployed.click()
  await page.keyboard.type(DEPLOYED)
  await expect(deployed).toHaveValue(DEPLOYED)

  const sample = page.locator('#pair-in-0')
  if (await sample.count()) {
    const text = 'What does section 4.2 of the uploaded PDF say about refund timelines for cancelled orders?'
    await sample.click()
    await page.keyboard.type(text)
    await expect(sample).toHaveValue(text)
  }
  // After the checks re-ran for the new inputs, nothing was rewritten.
  await page.waitForTimeout(1500)
  await expect(repo).toHaveValue(REPO)
  await expect(deployed).toHaveValue(DEPLOYED)
})
