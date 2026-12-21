import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'

// Round 12 #21 visual check: the admin screens at 375 (phone), 768 (tablet), 1280×720 and 1280×632 (small laptop)
// → docs/round12/. Runs only with SHOTS12=1. Demo data, read-only: the CSV preview and the add-student form save nothing.
const OUT = fileURLToPath(new URL('../../docs/round12', import.meta.url))
const SIZES = [
  { name: '375', width: 375, height: 740 },
  { name: '768', width: 768, height: 1024 },
  { name: '1280x720', width: 1280, height: 720 },
  { name: '1280x632', width: 1280, height: 632 },
]

test.skip(!process.env.SHOTS12, 'set SHOTS12=1 to take the Round 12 screenshots')
test.describe.configure({ mode: 'serial' })
test.beforeAll(() => mkdirSync(OUT, { recursive: true }))

async function adminLogin(page: Page) {
  await page.goto('/')
  await page.getByRole('tab', { name: 'Admin' }).click()
  await page.getByRole('button', { name: /Continue as admin/i }).click()
  await page.waitForURL(/\/admin$/)
}

/** Full page for pages; the visible screen for dialogs. Also fails on a sideways scroll. */
async function shot(page: Page, file: string, dialog = false) {
  await page.waitForLoadState('networkidle')
  await page.waitForTimeout(250)
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(over, `${file} scrolls sideways`).toBeLessThanOrEqual(0)
  await page.screenshot({ path: `${OUT}/${file}.png`, fullPage: !dialog })
}

for (const size of SIZES) {
  test(`admin screens at ${size.name}`, async ({ page }) => {
    test.setTimeout(240_000)
    await page.setViewportSize({ width: size.width, height: size.height })
    await adminLogin(page)

    await shot(page, `01-overview-${size.name}`)
    const help = page.getByRole('button', { name: /students? needs? help/ })
    if (await help.count()) {
      await help.click()
      await shot(page, `02-overview-expanded-${size.name}`)
    }
    const failed = page.getByRole('button', { name: /View failed evaluations/ })
    if (await failed.count()) {
      await failed.click()
      await expect(page.getByRole('dialog').getByRole('listitem').first()).toBeVisible()
      await shot(page, `03-failed-evaluations-${size.name}`, true)
      await page.keyboard.press('Escape')
    }

    await page.goto('/admin/batches')
    await expect(page.getByRole('row').nth(1)).toBeVisible()
    await shot(page, `04-batches-${size.name}`)
    await page.getByRole('row').filter({ hasText: 'IOI Data Analytics – Batch Jan 2026' }).click()
    await expect(page.getByText('Submission rate').first()).toBeVisible()
    await shot(page, `05-batch-report-${size.name}`)
    await page.getByRole('row').filter({ hasText: /\d+ of \d+/ }).nth(1).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await shot(page, `06-assignment-summary-${size.name}`, true)
    await page.keyboard.press('Escape')

    await page.goto('/admin/faculty')
    await expect(page.getByRole('row').nth(1)).toBeVisible()
    await shot(page, `07-faculty-${size.name}`)
    await page.getByRole('row').filter({ hasText: 'Prof. Neha Rao' }).click()
    await expect(page.getByText('Typical result time')).toBeVisible()
    await shot(page, `08-faculty-report-${size.name}`)

    await page.goto('/admin/people?tab=students')
    await page.getByLabel('Search by name or email').fill('Harish')
    await page.getByRole('link', { name: 'Harish Kumar' }).click()
    await expect(page.getByText('Eligible assignments')).toBeVisible()
    await shot(page, `09-student-profile-${size.name}`)

    for (const tab of ['students', 'faculty', 'batches']) {
      await page.goto(`/admin/people?tab=${tab}`)
      await expect(page.getByRole('row').nth(1)).toBeVisible()
      await shot(page, `10-people-${tab}-${size.name}`)
    }
    await page.getByRole('row').filter({ hasText: 'IOI Data Analytics – Batch Jan 2026' }).first().click()
    await page.waitForURL(/\/admin\/people\/batches\//)
    await expect(page.getByRole('heading', { name: /Students \(\d+\)/ })).toBeVisible()
    await shot(page, `11-manage-batch-${size.name}`)

    await page.goto('/admin/people?tab=students')
    await page.getByRole('button', { name: 'Add student' }).click()
    const add = page.getByRole('dialog')
    await add.getByLabel('Full name').fill('New Student')
    await add.getByLabel('Email').fill('new.student@example.com')
    await add.getByRole('checkbox').first().click()
    await shot(page, `12-add-student-${size.name}`, true)
    await add.getByRole('button', { name: 'Cancel' }).click()

    await page.getByRole('button', { name: 'Import CSV' }).click()
    const csv = [
      'name,email,batch,domain',
      'Aisha Khan With A Rather Long Full Name,aisha.khan.preview@example.com,IOI Data Analytics – Batch Jan 2026,DA',
      'Harish Kumar,student1@parakh.demo,IOI Data Analytics – Batch Jan 2026,DA',
      'Broken Row,not-an-email,IOI Data Analytics – Batch Jan 2026,DA',
      'Unknown Batch,unknown.batch@example.com,No such batch,DA',
    ].join('\n')
    await page.locator('#csv-file').setInputFiles({ name: 'students.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
    await expect(page.getByTestId('import-counts')).toBeVisible()
    await shot(page, `13-csv-preview-${size.name}`, true)
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  })
}
