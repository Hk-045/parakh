import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

// Round 10: the admin as academic head. Reports open with their summary line; People adds a student to a batch;
// that student (via the persona switcher) sees the batch's open assignment but not the closed one; CSV preview shows
// the error row and only valid rows are imported; the student profile opens. Everything it makes is dropped at the end.
const SERVER = fileURLToPath(new URL('../../server', import.meta.url))
const fixture = (...args: string[]) =>
  execFileSync(process.execPath, ['../node_modules/tsx/dist/cli.mjs', 'src/scripts/e2e-admin10-fixture.ts', ...args], { cwd: SERVER, encoding: 'utf8' })

const RUN = `e2e10${Date.now().toString(36)}`
const mail = (n: string) => `${n}.${RUN}@r10test.parakh.dev`

async function adminLogin(page: Page) {
  await page.goto('/')
  await page.getByRole('tab', { name: 'Admin' }).click()
  await page.getByRole('button', { name: /Continue as admin/i }).click()
  await page.waitForURL(/\/admin$/)
}

test.describe.configure({ mode: 'serial' })

test('admin reports, People, CSV import, student profile and the new student’s view', async ({ page }) => {
  test.setTimeout(180_000)
  const fx = JSON.parse(fixture('create', RUN).trim().split('\n').pop()!) as { batch: string; batch_name: string; open: string; closed: string }
  try {
    await adminLogin(page)
    await expect(page.getByText('Admin · Academic head').first()).toBeVisible()

    // Batches → a batch report with its one-line summary.
    await page.getByRole('link', { name: 'Batches', exact: true }).first().click()
    await page.waitForURL(/\/admin\/batches$/)
    await page.getByText('IOI Data Analytics', { exact: false }).first().click()
    await page.waitForURL(/\/admin\/batches\/[0-9a-f-]+$/)
    await expect(page.getByText(/^(Doing well|Needs attention|Not enough data yet)/).first()).toBeVisible()
    await expect(page.getByRole('link', { name: /Manage batch/ })).toHaveAttribute('href', /\/admin\/people\/batches\//)

    // Faculty → a faculty report (result time, waiting for review).
    await page.getByRole('link', { name: 'Faculty', exact: true }).first().click()
    await page.waitForURL(/\/admin\/faculty$/)
    await page.getByText('Prof. Neha Rao').first().click()
    await page.waitForURL(/\/admin\/faculty\/[0-9a-f-]+$/)
    await expect(page.getByText('Result time').first()).toBeVisible()
    await expect(page.getByText('Waiting for review').first()).toBeVisible()

    // People → add a student to the test batch.
    const name = `E2E Student ${RUN}`
    await page.goto('/admin/people')
    await page.getByRole('button', { name: 'Add student' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Full name').fill(name)
    await dialog.getByLabel('Email').fill('not-an-email')
    await dialog.getByRole('button', { name: 'Add student' }).click()
    await expect(dialog.getByText(/Enter a valid email/)).toBeVisible() // inline error
    await dialog.getByLabel('Email').fill(mail('student'))
    await dialog.locator('label', { hasText: fx.batch_name }).getByRole('checkbox').click()
    await dialog.getByRole('button', { name: 'Add student' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('link', { name })).toBeVisible()

    // CSV: one valid row, one invalid email. The preview shows the error; only the valid row is imported.
    await page.getByRole('button', { name: 'Import CSV' }).click()
    const csv = `name,email,batch,domain\nCsv Person ${RUN},${mail('csv1')},${fx.batch_name},DA\nBroken Row,not-an-email,${fx.batch_name},DA\n`
    await page.locator('#csv-file').setInputFiles({ name: 'students.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
    const imp = page.getByRole('dialog')
    await expect(imp.locator('tr[data-status="error"]')).toHaveCount(1)
    await expect(imp.locator('tr[data-status="error"]')).toContainText('invalid email')
    await imp.getByRole('button', { name: 'Import 1 student' }).click()
    await expect(imp.getByTestId('import-summary')).toContainText('1 added')
    await expect(imp.getByTestId('import-summary')).toContainText('1 skipped')
    await expect(imp.getByRole('button', { name: 'download skipped rows' })).toBeVisible()
    await imp.getByRole('button', { name: 'Done' }).click()
    await expect(page.getByRole('link', { name: `Csv Person ${RUN}` })).toBeVisible()

    // Student profile.
    await page.getByRole('link', { name }).click()
    await page.waitForURL(/\/admin\/students\/[0-9a-f-]+$/)
    await expect(page.getByRole('heading', { name })).toBeVisible()
    await expect(page.getByText(fx.batch_name).first()).toBeVisible()

    // Persona switcher → the new student: the batch's open assignment shows, the closed one does not.
    await page.getByRole('button', { name: 'Switch demo persona' }).click()
    await page.getByLabel('Search demo accounts').fill(RUN)
    await page.getByRole('option', { name: new RegExp(name) }).click()
    await page.waitForURL(/\/student/, { timeout: 30_000 })
    await expect(page.getByText(`[test-r10-e2e-${RUN}] Open task`).first()).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText(`[test-r10-e2e-${RUN}] Closed task`)).toHaveCount(0)
  } finally {
    console.log('cleanup', fixture('drop', fx.batch, RUN).trim())
  }
})
