import { expect, test, type Locator, type Page } from '@playwright/test'

// Round 2 P0: no text box may drop a character, however fast the text arrives. Each box gets a 300-character
// string three ways (a real key per character with no delay; characters pipelined faster than React renders;
// a script setting the value and firing `input`, as some typing tools do), and the exact string must be in the box,
// survive the debounced save and a reload where the page saves drafts. Nothing is submitted, sent or released:
// the SQL draft, the review draft and the concern text are cleared at the end.
const API = (process.env.E2E_API ?? 'http://localhost:4011').replace(/\/$/, '')

const base = "SELECT c.title, COUNT(e.enrollment_id) AS enrolled, ROUND(100.0 * SUM(CASE WHEN e.completed = 1 THEN 1 ELSE 0 END) / COUNT(e.enrollment_id), 1) AS pct FROM courses c LEFT JOIN enrollments e ON e.course_id = c.course_id WHERE c.active = 1 AND e.enrolled_on >= '2024-01-01' GROUP BY c.course_id, c.title ORDER BY enrolled DESC, c.title"
const text300 = (tag: string) => `${tag} ${base}`.padEnd(300, '.').slice(0, 299) + '.' // ends in a visible character (points are trimmed on save)

type Way = 'keys' | 'pipelined' | 'script'

/** Types `text` into the focused `box` one of three ways. */
async function typeInto(page: Page, box: Locator, text: string, way: Way) {
  if (way === 'keys') return page.keyboard.type(text, { delay: 0 })
  if (way === 'pipelined') {
    // All characters sent at once over the protocol, without waiting for a render in between.
    await Promise.all([...text].map((ch) => page.keyboard.insertText(ch)))
    return
  }
  for (const ch of text) await box.evaluate((el: HTMLTextAreaElement, c) => {
    el.value += c
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }, ch)
}

async function demoLogin(page: Page, role: 'Faculty' | 'Student') {
  await page.goto('/')
  await page.getByRole('tab', { name: role }).click()
  await page.getByRole('button', { name: `Continue as ${role}` }).click()
  await page.waitForURL(role === 'Faculty' ? /\/faculty/ : /\/student/)
}

async function token(page: Page): Promise<string> {
  return page.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => x.includes('auth-token'))!
    return JSON.parse(localStorage.getItem(k)!).access_token as string
  })
}

test('SQL answer boxes: 300 characters, three ways, exact after save and reload', async ({ page }) => {
  await demoLogin(page, 'Student')
  // Straight to the assignment page: once the demo student has submitted it (shared data), the home row opens the
  // receipt instead, and the form is still there for a resubmission.
  const API = process.env.E2E_API ?? 'http://localhost:4000'
  const list = (await (await fetch(`${API}/api/student/assignments`, { headers: { Authorization: `Bearer ${await token(page)}` } })).json()) as { assignments: { id: string; title: string }[] }
  const target = list.assignments.find((x) => /Joins and GROUP BY practice/.test(x.title))!
  await page.goto(`/student/assignments/${target.id}`)
  const ways: Way[] = ['keys', 'pipelined', 'script']
  const boxes = ways.map((_, i) => page.getByRole('textbox', { name: `Your query for Q${i + 1}` }))
  await expect(boxes[0]).toBeVisible({ timeout: 30_000 })
  const typed = ways.map((w) => text300(`-- ${w}\n`))
  for (const [i, box] of boxes.entries()) {
    await box.click()
    await page.keyboard.press('Control+A')
    await page.keyboard.press('Delete')
    await typeInto(page, box, typed[i], ways[i])
  }
  for (const [i, box] of boxes.entries()) {
    expect((await box.inputValue()).length).toBe(300)
    await expect(box).toHaveValue(typed[i])
  }
  await page.waitForTimeout(1500) // the debounced save has run
  await page.reload()
  for (const [i] of boxes.entries()) {
    await expect(page.getByRole('textbox', { name: `Your query for Q${i + 1}` })).toHaveValue(typed[i], { timeout: 30_000 })
  }

  // Submit flow (P2): while the quick checks run, the button is disabled and says so; then the request carries
  // exactly what was typed. The request is stopped in the browser, so nothing is submitted.
  await page.route('**/check', async (r) => {
    await new Promise((ok) => setTimeout(ok, 3000))
    await r.continue()
  })
  let sent = ''
  await page.route('**/submissions', async (r) => {
    if (r.request().method() !== 'POST') return r.continue()
    sent = r.request().postDataBuffer()?.toString('utf8') ?? ''
    await r.abort()
  })
  // Every remaining question gets a short answer, so nothing blocks the submit.
  const total = await page.getByRole('textbox', { name: /^Your query for Q\d+$/ }).count()
  for (let n = 4; n <= total; n++) {
    await page.getByRole('textbox', { name: `Your query for Q${n}` }).click()
    await page.keyboard.press('Control+A')
    await page.keyboard.press('Delete')
    await page.keyboard.type('SELECT 1;', { delay: 0 })
  }
  const checkingBtn = page.getByRole('button', { name: 'Checking your work…' })
  await expect(checkingBtn).toBeVisible({ timeout: 5000 })
  await expect(checkingBtn).toBeDisabled()
  const submitBtn = page.getByRole('button', { name: /^(Submit for evaluation|Submit again)$/ })
  await expect(submitBtn).toBeEnabled({ timeout: 30_000 })
  await submitBtn.click()
  await expect.poll(() => sent, { timeout: 30_000 }).not.toBe('')
  for (const t of typed) expect(sent).toContain(JSON.stringify(t).slice(1, -1))
  expect(sent).toContain('SELECT 1;')

  await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('parakh:sql-answers:')).forEach((k) => localStorage.removeItem(k)))
})

test('Concern box: 300 characters, exact (not sent)', async ({ page }) => {
  await demoLogin(page, 'Student')
  await page.goto('/student/results')
  // A released result whose concern window is still open (the demo seed keeps two for Harish).
  const links = page.locator('a[href*="/student/submissions/"]')
  await expect(links.first()).toBeVisible({ timeout: 30_000 })
  const hrefs = await links.evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).getAttribute('href')!))
  let opened = false
  for (const href of hrefs) {
    await page.goto(href)
    const raise = page.getByRole('button', { name: /^Ask for (review|a review of the overall result)/ }).first()
    if (await raise.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false)) {
      await raise.click()
      opened = true
      break
    }
  }
  expect(opened, 'a result with the concern window open').toBe(true)
  const box = page.getByRole('textbox', { name: 'What do you think was missed?' })
  for (const way of ['keys', 'pipelined', 'script'] as Way[]) {
    const t = text300(`(${way})`)
    await box.click()
    await page.keyboard.press('Control+A')
    await page.keyboard.press('Delete')
    await typeInto(page, box, t, way)
    await expect(box).toHaveValue(t)
    await page.waitForTimeout(400)
    await expect(box).toHaveValue(t)
  }
})

test('Review workspace: criterion note, note to student, Done well and Improve next keep 300 characters through autosave and reload', async ({ page, request }) => {
  await demoLogin(page, 'Faculty')
  const auth = { Authorization: `Bearer ${await token(page)}` }
  const list = (await (await request.get(`${API}/api/faculty/assignments`, { headers: auth })).json()) as { id: string; to_review: number }[]
  let pick: { assignment: string; submission: string } | null = null
  for (const a of list.filter((x) => x.to_review > 0)) {
    const q = (await (await request.get(`${API}/api/faculty/review/assignments/${a.id}/queue`, { headers: auth })).json()) as {
      items: { submission_id?: string; id?: string; status: string }[]
    }
    const item = q.items.find((i) => i.status === 'ai_draft_ready')
    if (item) {
      pick = { assignment: a.id, submission: (item.submission_id ?? item.id)! }
      break
    }
  }
  expect(pick, 'an AI draft to review').not.toBeNull()
  // Start from no saved draft, and leave none behind.
  await request.delete(`${API}/api/faculty/review/${pick!.submission}/draft`, { headers: auth })
  try {
    await page.goto(`/faculty/review/${pick!.assignment}?s=${pick!.submission}`)
    const note = page.getByRole('textbox', { name: 'Note to student' })
    await expect(note).toBeVisible({ timeout: 30_000 })

    // "Add a note" puts the cursor in the new box (P3), so typing starts without another click.
    await page.getByRole('button', { name: 'Add a note' }).first().click()
    const critNote = page.getByRole('textbox', { name: /^Why, for / }).first()
    await expect(critNote).toBeFocused()
    const t1 = text300('criterion note (keys)')
    await typeInto(page, critNote, t1, 'keys')

    const t2 = text300('note to student (pipelined)')
    await note.click()
    await page.keyboard.press('Control+A')
    await page.keyboard.press('Delete')
    await typeInto(page, note, t2, 'pipelined')

    const done = page.getByRole('textbox', { name: 'Done well point 1', exact: true })
    const t3 = text300('done well (script)')
    await done.click()
    await page.keyboard.press('Control+A')
    await page.keyboard.press('Delete')
    await typeInto(page, done, t3, 'script')

    const improve = page.getByRole('textbox', { name: 'Improve next point 1', exact: true })
    const t4 = text300('improve next (keys)')
    await improve.click()
    await page.keyboard.press('Control+A')
    await page.keyboard.press('Delete')
    await typeInto(page, improve, t4, 'keys')

    const expected: [Locator, string][] = [[critNote, t1], [note, t2], [done, t3], [improve, t4]]
    for (const [box, t] of expected) await expect(box).toHaveValue(t)

    // The autosaved draft brings back exactly the same text after a reload.
    await improve.press('Tab')
    await page.waitForTimeout(2500)
    await page.reload()
    await expect(page.getByRole('textbox', { name: 'Note to student' })).toHaveValue(t2, { timeout: 30_000 })
    await expect(page.getByRole('textbox', { name: /^Why, for / }).first()).toHaveValue(t1)
    await expect(page.getByRole('textbox', { name: 'Done well point 1', exact: true })).toHaveValue(t3)
    await expect(page.getByRole('textbox', { name: 'Improve next point 1', exact: true })).toHaveValue(t4)

    // Round 3 P2-13: "Add a point" puts the cursor in the new box.
    const doneCount = await page.getByRole('textbox', { name: /^Done well point \d+$/ }).count()
    await page.getByRole('button', { name: 'Add a point' }).first().click()
    await expect(page.getByRole('textbox', { name: `Done well point ${doneCount + 1}`, exact: true })).toBeFocused()

    // Save flow: "Save and next" sends exactly the typed text. The request is stopped in the browser, so the
    // seeded submission is not changed.
    let body: { note_to_student?: string; strengths?: string[]; improvements?: string[]; criteria?: { note: string }[] } | null = null
    await page.route(`**/api/faculty/review/${pick!.submission}`, async (r) => {
      if (r.request().method() !== 'PUT') return r.continue()
      body = r.request().postDataJSON()
      await r.abort()
    })
    await page.getByRole('button', { name: /^Save and next/ }).click()
    await expect.poll(() => body, { timeout: 30_000 }).not.toBeNull()
    expect(body!.note_to_student).toBe(t2)
    expect(body!.strengths?.[0]).toBe(t3)
    expect(body!.improvements?.[0]).toBe(t4)
    expect(body!.criteria?.some((c) => c.note === t1)).toBe(true)
  } finally {
    await request.delete(`${API}/api/faculty/review/${pick!.submission}/draft`, { headers: auth })
  }
})
