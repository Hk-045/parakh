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
  | 'multi' | 'multi_name' | 'faculty' | 'faculty_name' | 'oldest_assignment' | 'oldest_title' | 'failed_title' | 'failed_reason',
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

/** The colour as painted on white (any CSS syntax, alpha included), as rgb(r, g, b), via a 1×1 canvas. */
async function onWhite(page: Page, css: string) {
  return page.evaluate((c) => {
    const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, 1, 1)
    ctx.fillStyle = c
    ctx.fillRect(0, 0, 1, 1)
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
    return `rgb(${r}, ${g}, ${b})`
  }, css)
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
  // Round 12 #17: the list shows Active by default; "All" keeps the row on screen through deactivate/reactivate.
  await page.getByRole('radiogroup', { name: 'Status' }).getByRole('radio', { name: 'All' }).click()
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
  const color = await onWhite(page, await link.evaluate((el) => getComputedStyle(el).color))
  expect(contrastOnWhite(color), color).toBeGreaterThanOrEqual(4.5)
  await link.focus()
  const outline = await link.evaluate((el) => getComputedStyle(el).outlineStyle)
  expect(outline).not.toBe('none')
})

test('#3 (Round 12C) failed evaluations: not an Overview item; the stored reason in the summary; results overdue line and chip', async ({ page }) => {
  await adminLogin(page)
  const attention = page.getByRole('region', { name: 'Needs your attention' })
  await expect(attention).toBeVisible()
  await expect(page.getByRole('button', { name: /View failed evaluations/ })).toHaveCount(0)
  await expect(attention.getByText(/evaluations? failed/)).toHaveCount(0)
  // The waiting tile says how many waited more than 5 days (the test faculty's 8-day review is one of them).
  await expect(page.getByRole('link', { name: /^Waiting for review/ })).toContainText(/\d+ waiting more than 5 days/)

  // The batch report: the assignment row says "Results overdue"; its summary shows the stored reason, not a generic line.
  await page.goto(`/admin/batches/${fx.batchA}?assignment=${fx.oldest_assignment}&student=${fx.s2}`)
  const summary = page.getByRole('dialog')
  const failed = summary.locator('[data-highlight="true"]')
  await expect(failed).toContainText(fx.s2_name)
  await expect(failed).toContainText('Evaluation failed')
  await expect(failed).toContainText(fx.failed_reason)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('row').filter({ hasText: fx.failed_title }).getByText('Results overdue')).toBeVisible()

  // The faculty report says which assignment and how many days; the status counts it.
  await page.goto(`/admin/faculty/${fx.faculty}`)
  await expect(page.getByText(`Results overdue: '${fx.failed_title}' closed 9 days ago`, { exact: false })).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: fx.failed_title }).getByText('Results overdue')).toBeVisible()

  // The student profile shows the reason too.
  await page.goto(`/admin/students/${fx.s2}`)
  await expect(page.getByText(fx.failed_reason).first()).toBeVisible()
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

// ---------------------------------------------------------------- Phase 2 (visual polish) ----------------------------

async function loginAs(page: Page, tab: 'Faculty' | 'Student') {
  await page.goto('/')
  await page.getByRole('tab', { name: tab }).click()
  await page.getByRole('button', { name: new RegExp(`Continue as ${tab}`, 'i') }).click()
  await page.waitForURL(tab === 'Faculty' ? /\/faculty/ : /\/student/)
}

test('#11 sidebar footer: admin role line is whole, demo label apart; faculty and student footers unchanged', async ({ page }) => {
  await adminLogin(page)
  const role = page.getByText('Admin · Academic head', { exact: true }).first()
  await expect(role).toBeVisible()
  expect(await role.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await expect(page.getByText('Demo account', { exact: true }).first()).toBeVisible()
  // Shared AppShell: other roles keep their one line exactly as before.
  await page.context().clearCookies()
  await page.evaluate(() => localStorage.clear())
  await loginAs(page, 'Faculty')
  await expect(page.getByText('Faculty · Demo account', { exact: true }).first()).toBeVisible()
  await page.evaluate(() => localStorage.clear())
  await loginAs(page, 'Student')
  await expect(page.getByText('Student · Demo account', { exact: true }).first()).toBeVisible()
})

test('#12/#13 Batches and Faculty lists: first name + "+N" (all names on click/keyboard), numbers right-aligned, columns', async ({ page }) => {
  await adminLogin(page)
  await page.goto('/admin/batches')
  const row = page.getByRole('row').filter({ hasText: fx.batchA_name })
  const more = row.getByRole('button', { name: /^1 more faculty: / })
  await expect(more).toHaveText('+1')
  await expect(more).toHaveAccessibleName(/1 more faculty: .+/)
  await more.click()
  await expect(page.getByRole('dialog').or(page.locator('[data-slot="popover-content"]')).getByText(fx.faculty_name)).toBeVisible()
  await page.keyboard.press('Escape')
  expect(page.url()).toMatch(/\/admin\/batches$/) // the +1 did not open the row
  const aligns = await row.locator('td').evaluateAll((tds) => tds.map((td) => getComputedStyle(td).textAlign))
  expect(aligns.slice(2, 5)).toEqual(['right', 'right', 'right'])

  await page.goto('/admin/faculty')
  await expect(page.locator('thead th')).toHaveText(['Faculty', 'Batches', 'Assignments', 'Submitted', 'Waiting', 'Status'])
  const name = page.getByRole('row').filter({ hasText: 'Prof. Neha Rao' }).locator('td').first().locator('span.font-medium')
  const lines = await name.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)))
  expect(lines).toBe(1)
})

test('#14 weak skills: aligned columns, and "weak" only when below 60%', async ({ page }) => {
  await adminLogin(page)
  await page.goto('/admin/batches')
  await page.getByRole('row').filter({ hasText: 'IOI Data Analytics – Batch Jan 2026' }).click()
  const section = page.locator('section').filter({ has: page.getByRole('heading', { name: /Weak skills|Lowest-scoring skills/ }) })
  await expect(section.locator('thead th')).toHaveText(['Skill', 'Average', 'Students below 60%'])
  const avgs = (await section.locator('tbody tr td:nth-child(2)').allTextContents()).map((t) => parseInt(t))
  expect(avgs.length).toBeGreaterThan(0)
  const heading = (await section.getByRole('heading').textContent())!.trim()
  expect(heading).toBe(avgs.every((a) => a < 60) ? 'Weak skills' : 'Lowest-scoring skills')
})

test('#15 faculty report: problem + action, "x of y submitted", typical result time, adjusted marks', async ({ page }) => {
  await adminLogin(page)
  await page.goto(`/admin/faculty/${fx.faculty}`)
  await expect(page.getByText('Reviews are overdue. The oldest submission has been waiting 8 days.')).toBeVisible()
  await expect(page.getByText(/Needs attention: \d+ reviews? waiting/)).toHaveCount(0)
  await page.getByRole('button', { name: 'View pending reviews' }).click()
  await expect(page.getByRole('checkbox', { name: 'Reviews waiting only' })).toBeChecked()
  await expect(page.getByRole('row').filter({ hasText: fx.oldest_title })).toBeVisible()
  await expect(page.getByText(/^3 of [34] submitted$/)).toBeVisible() // s3 is not eligible once #1 re-added them
  await expect(page.getByText('Typical result time')).toBeVisible()

  // A faculty member with released results: "Faculty adjusted marks in x of y released results (z%)".
  await page.goto('/admin/faculty')
  await page.getByRole('row').filter({ hasText: 'Prof. Neha Rao' }).click()
  await expect(page.getByText(/^Faculty adjusted marks in \d+ of \d+ released results/)).toBeVisible()
  await expect(page.getByText(/Changed AI marks/)).toHaveCount(0)
})

test('#16 student profile: eligible assignments wording, batch context for two batches, Back to the report it came from', async ({ page }) => {
  await adminLogin(page)
  await page.goto(`/admin/batches/${fx.batchB}`)
  await page.getByRole('link', { name: fx.multi_name }).first().click()
  await page.waitForURL(new RegExp(`/admin/students/${fx.multi}$`))
  await expect(page.getByText('Eligible assignments')).toBeVisible()
  await expect(page.getByText('closed while enrolled')).toBeVisible()
  await expect(page.getByText('In 2 batches:')).toBeVisible()
  await expect(page.getByRole('link', { name: fx.batchA_name })).toBeVisible()
  await page.reload()
  await page.getByRole('link', { name: '← Back to the batch report' }).click()
  await page.waitForURL(new RegExp(`/admin/batches/${fx.batchB}$`))
})

test('#17 People: identity column, Active / Inactive / All, Active / Archived / All', async ({ page }) => {
  await adminLogin(page)
  await page.goto('/admin/people?tab=students')
  await expect(page.locator('thead th').first()).toHaveText('Name')
  expect(await page.locator('thead th').allTextContents()).not.toContain('Email')
  await page.getByLabel('Search by name or email').fill(fx.s2_name)
  const cell = page.getByRole('row').filter({ hasText: fx.s2_name }).locator('td').first()
  await expect(cell).toContainText(`s2.${fx.run}@r12test.parakh.dev`)
  await expect(page.getByRole('radiogroup', { name: 'Status' }).getByRole('radio', { name: 'Active', exact: true })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('row').filter({ hasText: fx.s2_name }).getByRole('button', { name: `Edit ${fx.s2_name}` })).toBeVisible()

  await page.goto('/admin/people?tab=batches')
  await page.getByLabel('Search batches').fill(`[test-r12-${fx.run}]`)
  await expect(page.getByRole('row').filter({ hasText: fx.archived_name })).toHaveCount(0)
  await page.getByRole('radiogroup', { name: 'Status' }).getByRole('radio', { name: 'Archived' }).click()
  await expect(page.getByRole('row').filter({ hasText: fx.archived_name })).toHaveCount(1)
  await expect(page.getByRole('row').filter({ hasText: fx.batchA_name })).toHaveCount(0)
  await page.getByRole('radiogroup', { name: 'Status' }).getByRole('radio', { name: 'All' }).click()
  await expect(page.getByRole('row').filter({ hasText: `[test-r12-${fx.run}]` })).toHaveCount(3)
})

test('#18 assignment summary: ~600px, the heading and close stay visible while the list scrolls; read-only', async ({ page }) => {
  await adminLogin(page)
  await page.setViewportSize({ width: 1280, height: 632 })
  await page.goto('/admin/batches')
  await page.getByRole('row').filter({ hasText: 'IOI Data Analytics – Batch Jan 2026' }).click()
  await page.getByRole('row').filter({ hasText: /\d+ of \d+/ }).nth(1).click()
  const dialog = page.getByRole('dialog')
  const box = (await dialog.boundingBox())!
  expect(box.width).toBeGreaterThanOrEqual(560)
  expect(box.width).toBeLessThanOrEqual(640)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.y + box.height).toBeLessThanOrEqual(632)
  const body = dialog.getByTestId('summary-body')
  await body.evaluate((el) => el.scrollTo(0, el.scrollHeight))
  await expect(dialog.getByRole('heading')).toBeInViewport()
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeInViewport()
  await expect(dialog.locator('input, textarea, select')).toHaveCount(0)
  await page.setViewportSize({ width: 375, height: 740 })
  const small = (await dialog.boundingBox())!
  expect(small.x).toBeGreaterThanOrEqual(0)
  expect(small.x + small.width).toBeLessThanOrEqual(375)
})

test('#19 forms: unchecked boxes have a visible border, selected count, the footer never covers the last box', async ({ page }) => {
  await adminLogin(page)
  await page.setViewportSize({ width: 1280, height: 632 })
  await page.goto('/admin/people?tab=faculty')
  await page.getByRole('button', { name: 'Add faculty' }).click()
  const dialog = page.getByRole('dialog')
  const box = dialog.getByRole('checkbox').first()
  const border = await onWhite(page, await box.evaluate((el) => getComputedStyle(el).borderTopColor))
  expect(border).not.toBe('rgb(220, 229, 221)') // #DCE5DD, the faint default (1.3:1)
  expect(contrastOnWhite(border), border).toBeGreaterThanOrEqual(2)
  const batchBoxes = dialog.locator('fieldset').last().getByRole('checkbox')
  await batchBoxes.nth(0).click()
  await batchBoxes.nth(1).click()
  await expect(dialog.getByText('· 2 selected')).toBeVisible()
  const last = batchBoxes.last()
  await last.scrollIntoViewIfNeeded()
  const footer = dialog.locator('[data-slot="dialog-footer"]')
  const lb = (await last.boundingBox())!
  const fb = (await footer.boundingBox())!
  expect(lb.y + lb.height).toBeLessThanOrEqual(fb.y)
  const d = (await dialog.boundingBox())!
  expect(d.y + d.height).toBeLessThanOrEqual(632)
  await dialog.getByRole('button', { name: 'Cancel' }).click()
})

test('#20 CSV preview: ~820px, wrapped names, "ready to import · will be skipped", the template note', async ({ page }) => {
  await adminLogin(page)
  await page.goto('/admin/people?tab=students')
  await page.getByRole('button', { name: 'Import CSV' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Batch names must match an existing batch exactly.')).toBeVisible()
  const long = 'Aisha Khan With A Very Long Name That Must Wrap Onto A Second Line'
  const csv = `name,email,batch,domain\n${long},new.${fx.run}@r12test.parakh.dev,${fx.batchA_name},DA\n${fx.s1_name},s1.${fx.run}@r12test.parakh.dev,${fx.batchA_name},DA\nBroken,not-an-email,${fx.batchA_name},DA\nNo Batch,nb.${fx.run}@r12test.parakh.dev,No such batch,DA\n`
  await page.locator('#csv-file').setInputFiles({ name: 'students.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
  await expect(dialog.getByTestId('import-counts')).toHaveText('1 ready to import (1 new student) · 3 rows will be skipped (1 already enrolled, 2 with errors)')
  const w = (await dialog.boundingBox())!.width
  expect(w).toBeGreaterThanOrEqual(780)
  expect(w).toBeLessThanOrEqual(840)
  const nameCell = dialog.locator('tr', { hasText: 'Aisha Khan With' }).locator('td').nth(1).locator('span').first()
  const lines = await nameCell.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)))
  expect(lines).toBeGreaterThanOrEqual(1)
  expect(lines).toBeLessThanOrEqual(2)
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await expect(dialog.getByRole('button', { name: 'Import 1 student' })).toBeEnabled()
  await dialog.getByRole('button', { name: 'Cancel' }).click() // nothing saved
})

test('admin at 375px: no page scrolls sideways', async ({ page }) => {
  await adminLogin(page)
  await page.setViewportSize({ width: 375, height: 740 })
  for (const path of ['/admin', '/admin/batches', `/admin/batches/${fx.batchA}`, '/admin/faculty', `/admin/faculty/${fx.faculty}`, '/admin/people?tab=students', '/admin/people?tab=faculty', '/admin/people?tab=batches', `/admin/people/batches/${fx.batchA}`, `/admin/students/${fx.multi}`]) {
    await page.goto(path)
    await page.waitForLoadState('networkidle')
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(over, path).toBeLessThanOrEqual(0)
  }
})

test('numbers: a batch shows the same submission rate in the list and its report (one rounding from the counts)', async ({ page }) => {
  await adminLogin(page)
  await page.goto('/admin/batches')
  const row = page.getByRole('row').filter({ hasText: 'IOI Data Science – Batch Feb 2026' })
  const listed = (await row.locator('td').nth(3).textContent())!.trim()
  await row.click()
  const tile = page.locator('div').filter({ has: page.getByText('Submission rate', { exact: true }) }).last()
  await expect(tile).toContainText(listed)
})
