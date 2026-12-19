import { expect, test } from '@playwright/test'

// Fast typing in the SQL answer boxes must keep every character: while typing, after the debounced
// save (800 ms) and after a reload. Nothing is submitted; the draft is cleared at the end.
test('SQL answer boxes keep every character when typing very fast', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('tab', { name: 'Student' }).click()
  await page.getByRole('button', { name: 'Continue as Student' }).click()
  await page.waitForURL(/\/student/)
  // The open SQL assignment in the demo seed (Harish has not submitted it).
  await page.getByRole('link', { name: /Joins and GROUP BY practice/ }).first().click()
  const q1 = page.getByRole('textbox', { name: 'Your query for Q1' })
  const q2 = page.getByRole('textbox', { name: 'Your query for Q2' })
  await expect(q1).toBeVisible({ timeout: 30_000 })

  const a1 = "SELECT r.region_name, COUNT(o.order_id) AS orders FROM regions r LEFT JOIN customers c ON c.region_id = r.region_id LEFT JOIN orders o ON o.customer_id = c.customer_id WHERE o.order_date >= '2024-01-01' GROUP BY r.region_name HAVING COUNT(o.order_id) >= 1 ORDER BY orders DESC;"
  const a2 = 'SELECT customer_name, SUM(amount) AS spend FROM customers JOIN orders USING (customer_id) GROUP BY customer_name ORDER BY spend DESC LIMIT 3;'
  await q1.click()
  await page.keyboard.press('Control+A')
  await page.keyboard.press('Delete')
  await page.keyboard.type(a1, { delay: 0 })
  await q2.click()
  await page.keyboard.press('Control+A')
  await page.keyboard.press('Delete')
  await page.keyboard.type(a2, { delay: 0 })
  // Straight back into Q1 while Q2's save is still pending.
  await q1.click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' -- checked', { delay: 0 })
  await expect(q1).toHaveValue(`${a1} -- checked`)
  await expect(q2).toHaveValue(a2)

  await page.waitForTimeout(1500) // debounced save has run
  await expect(q1).toHaveValue(`${a1} -- checked`)
  await expect(q2).toHaveValue(a2)

  await page.reload()
  await expect(page.getByRole('textbox', { name: 'Your query for Q1' })).toHaveValue(`${a1} -- checked`, { timeout: 30_000 })
  await expect(page.getByRole('textbox', { name: 'Your query for Q2' })).toHaveValue(a2)

  // Leave the demo account as it was.
  await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('parakh:sql-answers:')).forEach((k) => localStorage.removeItem(k)))
})
