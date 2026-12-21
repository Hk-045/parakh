import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

// Round 12A (admin fixes). Everything it makes is test data (fixture: server/src/scripts/e2e-round12-fixture.ts),
// dropped at the end. Live records are only read.
const SERVER = fileURLToPath(new URL('../../server', import.meta.url))
const fixture = (...args: string[]) =>
  execFileSync(process.execPath, ['../node_modules/tsx/dist/cli.mjs', 'src/scripts/e2e-round12-fixture.ts', ...args], { cwd: SERVER, encoding: 'utf8' })

type Fx = Record<
  | 'run' | 'batchA' | 'batchA_name' | 'batchB' | 'batchB_name' | 'archived' | 'archived_name' | 's1' | 's1_name' | 's2' | 's2_name' | 's3' | 's3_name'
  | 'multi' | 'multi_name' | 'faculty' | 'faculty_name' | 'oldest_assignment' | 'oldest_title' | 'failed_title',
  string
>

const RUN = `r12${Date.now().toString(36)}`
let fx: Fx

async function adminLogin(page: Page) {
  await page.goto('/')
  await page.getByRole('tab', { name: 'Admin' }).click()
  await page.getByRole('button', { name: /Continue as admin/i }).click()
  await page.waitForURL(/\/admin$/)
}

/** Every admin GET answers 1.2 s late, like the live API (Render → the database). Mutations are not delayed. */
async function slowAdminReads(page: Page) {
  await page.route(/\/api\/admin\//, async (route) => {
    if (route.request().method() === 'GET') await new Promise((r) => setTimeout(r, 1200))
    await route.continue()
  })
}

/** WCAG contrast of an rgb() colour on white. */
function contrastOnWhite(rgb: string) {
  const [r, g, b] = rgb.match(/\d+/g)!.slice(0, 3).map(Number).map((v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05)
}

test.describe.configure({ mode: 'serial' })
test.beforeAll(() => {
  fx = JSON.parse(fixture('create', RUN).trim().split('\n').pop()!) as Fx
})
test.afterAll(() => {
  console.log('cleanup', fixture('drop', RUN).trim())
})

test('#1 People mutations: the list is right when the action finishes, without a reload; no double request', async ({ page }) => {
  await adminLogin(page)
  await slowAdminReads(page)
  const posts: string[] = []
  page.on('request', (r) => {
    if (r.method() !== 'GET' && /\/api\/admin\//.test(r.url())) posts.push(`${r.method()} ${new URL(r.url()).pathname}`)
  })

  // Batch manage → remove a student → the list and count change (no reload, no waiting for a later refetch).
  await page.goto(`/admin/people/batches/${fx.batchA}`)
  await expect(page.getByRole('heading', { name: /Students \(4\)/ })).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: `Remove ${fx.s3_name}` }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).dblclick()
  await expect(page.getByRole('dialog')).toBeHidden({ timeout: 15_000 })
  await expect(page.getByRole('heading', { name: /Students \(3\)/ })).toBeVisible({ timeout: 300 })
  await expect(page.getByRole('link', { name: fx.s3_name })).toHaveCount(0)
  expect(posts.filter((p) => p.startsWith('DELETE'))).toHaveLength(1)

  // People → Students: deactivate, then reactivate (double-clicked) → the row follows at once, one request each.
  await page.goto('/admin/people?tab=students')
  await page.getByLabel('Search by name or email').fill(fx.s1_name)
  const row = page.getByRole('row', { name: new RegExp(fx.s1_name) })
  await expect(row.getByText('Active', { exact: true })).toBeVisible({ timeout: 15_000 })
  await row.getByRole('button', { name: `Deactivate ${fx.s1_name}` }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Deactivate' }).click()
  await expect(page.getByRole('dialog')).toBeHidden({ timeout: 15_000 })
  await expect(row.getByText('Inactive')).toBeVisible({ timeout: 300 })
  await row.getByRole('button', { name: `Reactivate ${fx.s1_name}` }).dblclick()
  await expect(row.getByText('Active', { exact: true })).toBeVisible({ timeout: 1000 })
  await expect(page.getByText(`${fx.s1_name} reactivated`)).toBeVisible({ timeout: 15_000 })
  expect(posts.filter((p) => p.endsWith('/reactivate'))).toHaveLength(1)
  expect(posts.filter((p) => p.endsWith('/deactivate'))).toHaveLength(1)

  // Batch manage → add the student back → the list and count follow before the dialog closes.
  await page.goto(`/admin/people/batches/${fx.batchA}`)
  await expect(page.getByRole('heading', { name: /Students \(3\)/ })).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Add people' }).click()
  const add = page.getByRole('dialog')
  await add.getByLabel('Search people').fill(fx.s3_name)
  await add.locator('label', { hasText: fx.s3_name }).getByRole('checkbox').click()
  await add.getByRole('button', { name: /Add 1 student/ }).click()
  await expect(add).toBeHidden({ timeout: 15_000 })
  await expect(page.getByRole('heading', { name: /Students \(4\)/ })).toBeVisible({ timeout: 300 })

  // Archive / restore: the toast says which, and the page follows.
  await page.getByRole('button', { name: 'Archive batch' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Archive' }).click()
  await expect(page.getByText('Batch archived')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('button', { name: 'Restore batch' })).toBeVisible({ timeout: 300 })
  await expect(page.getByRole('button', { name: 'Add faculty' })).toBeDisabled()
  await expect(page.getByRole('button', { name: `Remove ${fx.s1_name}` })).toBeDisabled()
  await page.getByRole('button', { name: 'Restore batch' }).click()
  await expect(page.getByText('Batch restored')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('button', { name: 'Add faculty' })).toBeEnabled()
})

test('#10 archived batch: Add people, Add faculty and Remove are off; empty New batch shows inline errors', async ({ page }) => {
  await adminLogin(page)
  await page.goto(`/admin/people/batches/${fx.archived}`)
  await expect(page.getByRole('heading', { name: fx.archived_name })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add people' })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Add faculty' })).toBeDisabled()
  for (const b of await page.getByRole('button', { name: /^Remove / }).all()) await expect(b).toBeDisabled()

  await page.goto('/admin/people?tab=batches')
  await page.getByRole('button', { name: 'New batch' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Create batch' }).click()
  await expect(dialog.getByText(/Enter a name for the batch/)).toBeVisible()
  await expect(dialog.getByLabel('Name')).toHaveAttribute('aria-invalid', 'true')
  await expect(dialog.getByLabel('Name')).toBeFocused()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
})

test('#2 admin links are visible without hover (AA contrast)', async ({ page }) => {
  await adminLogin(page)
  await page.goto('/admin/people?tab=batches')
  const link = page.getByRole('link', { name: 'View report' }).first()
  await expect(link).toBeVisible()
  const color = await link.evaluate((el) => getComputedStyle(el).color)
  expect(contrastOnWhite(color), color).toBeGreaterThanOrEqual(4.5)
  await link.focus()
  const outline = await link.evaluate((el) => getComputedStyle(el).outlineStyle)
  expect(outline).not.toBe('none')
})

test('#3 failed evaluations: an item of "Needs your attention", ~520px modal, long names wrap, read-only links', async ({ page }) => {
  await adminLogin(page)
  await page.getByRole('button', { name: /View failed evaluations/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Evaluations that failed' })
  await expect(dialog.getByText(fx.failed_title, { exact: false })).toBeVisible()
  const box = (await dialog.boundingBox())!
  expect(box.width).toBeGreaterThanOrEqual(480)
  expect(box.width).toBeLessThanOrEqual(540)
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  const item = dialog.getByRole('listitem').filter({ hasText: fx.failed_title })
  await expect(item.getByRole('link', { name: 'View assignment summary' })).toHaveAttribute('href', new RegExp(`/admin/batches/${fx.batchA}\\?assignment=${fx.oldest_assignment}&student=${fx.s2}`))
  await expect(item.getByRole('link', { name: 'View faculty report' })).toHaveAttribute('href', `/admin/faculty/${fx.faculty}`)

  await page.setViewportSize({ width: 375, height: 740 })
  const small = (await dialog.boundingBox())!
  expect(small.x).toBeGreaterThanOrEqual(0)
  expect(small.x + small.width).toBeLessThanOrEqual(375)
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)

  await item.getByRole('link', { name: 'View assignment summary' }).click()
  const summary = page.getByRole('dialog')
  await expect(summary.locator('[data-highlight="true"]')).toContainText(fx.s2_name)
})

test('#4 the submission bar is one neutral colour, whatever the status', async ({ page }) => {
  await adminLogin(page)
  for (const path of ['/admin/batches', '/admin/faculty']) {
    await page.goto(path)
    await expect(page.locator('[data-testid="rate-bar"]').first()).toBeVisible()
    const colours = await page.locator('[data-testid="rate-bar"] > span').evaluateAll((els) => [...new Set(els.map((e) => getComputedStyle(e).backgroundColor))])
    expect(colours, path).toHaveLength(1)
    // Rows with different statuses exist on the page (so the check means something).
    const chips = await page.getByRole('row').evaluateAll((rows) => rows.map((r) => r.textContent ?? ''))
    expect(chips.some((t) => /Needs attention/.test(t)) && chips.some((t) => /On track|Not enough data/.test(t)), path).toBe(true)
  }
})

test('#6 oldest waiting review → that assignment’s read-only summary with the student highlighted; Back, refresh, browser back', async ({ page }) => {
  await adminLogin(page)
  await page.goto(`/admin/faculty/${fx.faculty}`)
  const link = page.getByRole('link', { name: fx.oldest_title })
  await expect(link).toBeVisible()
  await link.click()
  await page.waitForURL(new RegExp(`/admin/batches/${fx.batchA}\\?assignment=${fx.oldest_assignment}&student=${fx.s1}$`))
  const dialog = page.getByRole('dialog')
  await expect(dialog.locator('[data-highlight="true"]')).toContainText(fx.s1_name)
  await expect(dialog.getByText('Read-only', { exact: false })).toBeVisible()
  // Read-only: no inputs, no grading links.
  await expect(dialog.locator('input, textarea, select')).toHaveCount(0)
  for (const href of await dialog.getByRole('link').evaluateAll((els) => els.map((e) => e.getAttribute('href') ?? ''))) expect(href).not.toMatch(/^\/faculty/)

  await page.reload()
  await expect(page.getByRole('dialog').locator('[data-highlight="true"]')).toContainText(fx.s1_name)
  await expect(page.getByRole('dialog').getByRole('link', { name: `← Back to ${fx.faculty_name}'s report` })).toBeVisible()

  await page.goBack()
  await page.waitForURL(new RegExp(`/admin/faculty/${fx.faculty}$`))

  await page.goForward()
  await page.getByRole('dialog').getByRole('link', { name: `← Back to ${fx.faculty_name}'s report` }).click()
  await page.waitForURL(new RegExp(`/admin/faculty/${fx.faculty}$`))
})

test('#7 Overview: tiles open their lists, contextual item links', async ({ page }) => {
  await adminLogin(page)
  await expect(page.getByRole('link', { name: /^Batches/ }).filter({ hasText: /\d/ })).toHaveAttribute('href', '/admin/batches')
  await expect(page.getByRole('link', { name: /^Students/ }).filter({ hasText: /\d/ })).toHaveAttribute('href', '/admin/people?tab=students')
  await expect(page.getByRole('link', { name: /^Waiting for review/ })).toHaveAttribute('href', '/admin/faculty?waiting=1')
  await expect(page.getByRole('link', { name: /^Assignments given/ })).toHaveCount(0)
  const attention = page.getByRole('region', { name: 'Needs your attention' })
  await expect(attention.getByText(/^View$/)).toHaveCount(0)
  await expect(attention.getByText('View batch report').first()).toBeVisible()

  await page.getByRole('link', { name: /^Waiting for review/ }).click()
  await page.waitForURL(/\/admin\/faculty\?waiting=1$/)
  await expect(page.getByRole('checkbox', { name: 'Reviews waiting only' })).toBeChecked()
  const waits = await page.getByRole('row').evaluateAll((rows) => rows.slice(1).map((r) => Number(r.querySelectorAll('td')[4]?.textContent ?? 'NaN')))
  expect(waits.length).toBeGreaterThan(0)
  expect(waits.every((w) => w > 0)).toBe(true)
  expect([...waits].sort((a, b) => b - a)).toEqual(waits)
})

test('#8 the info button explains the rule and does not collapse the list (mouse, keyboard)', async ({ page }) => {
  await adminLogin(page)
  const toggle = page.getByRole('button', { name: /students? needs? help/ })
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  const info = page.getByRole('button', { name: 'Who needs help: how this is decided' })
  await info.click()
  await expect(page.getByRole('note')).toContainText('the last 2 if only 2 are released')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('#help-list')).toBeVisible()
  await page.keyboard.press('Escape')
  await info.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('note')).toBeVisible()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  // No button inside a button.
  expect(await page.locator('button button').count()).toBe(0)
})

test('#9 a multi-batch student’s alert links to the batch the issue is in', async ({ page }) => {
  await adminLogin(page)
  await page.getByRole('button', { name: /students? needs? help/ }).click()
  const item = page.locator('#help-list li').filter({ hasText: fx.multi_name })
  await expect(item).toContainText('missed 2 assignments')
  await expect(item.getByRole('link', { name: fx.batchB_name })).toHaveAttribute('href', `/admin/batches/${fx.batchB}`)
})
