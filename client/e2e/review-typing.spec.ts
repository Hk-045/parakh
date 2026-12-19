import { expect, test, type Page } from '@playwright/test'

// Audit P0-2: fast typing in the review workspace must keep every character, through autosave, a reload,
// "Save review", release and the student's result page.
const API = (process.env.E2E_API ?? 'http://localhost:4011').replace(/\/$/, '')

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

test('fast typing keeps every character, from the workspace to the student', async ({ page, request }) => {
  await demoLogin(page, 'Faculty')
  const auth = { Authorization: `Bearer ${await token(page)}` }
  const list = (await (await request.get(`${API}/api/faculty/assignments`, { headers: auth })).json()) as { id: string; title: string; to_review: number }[]
  // An AI draft in Neha's queue (Harish's notebook is held for review in the demo seed).
  let pick: { assignment: string; submission: string; student: string } | null = null
  for (const a of list.filter((x) => x.to_review > 0)) {
    const q = (await (await request.get(`${API}/api/faculty/review/assignments/${a.id}/queue`, { headers: auth })).json()) as {
      items: { submission_id?: string; id?: string; status: string; student_name: string }[]
    }
    const item = q.items.find((i) => i.status === 'ai_draft_ready' && i.student_name === 'Harish Kumar') ?? q.items.find((i) => i.status === 'ai_draft_ready')
    if (item) {
      pick = { assignment: a.id, submission: (item.submission_id ?? item.id)!, student: item.student_name }
      break
    }
  }
  expect(pick, 'an AI draft to review').not.toBeNull()

  await page.goto(`/faculty/review/${pick!.assignment}?s=${pick!.submission}`)
  const note = page.getByRole('textbox', { name: 'Note to student' })
  await expect(note).toBeVisible({ timeout: 30_000 })

  // Type fast (no delay between keys), in the note and in the first "Done well" point.
  const typed = 'Good work overall. Before you submit next time, check the 2024 filter in every query before you submit.'
  await note.click()
  await note.fill('')
  await page.keyboard.type(typed, { delay: 0 })
  const point = page.getByRole('textbox', { name: 'Done well point 1', exact: true })
  await point.click()
  await page.keyboard.press('Control+A')
  const pointText = 'Clean, leak-free pipeline: the scaler is fitted after the split, before you train.'
  await page.keyboard.type(pointText, { delay: 0 })
  await expect(note).toHaveValue(typed)
  await expect(point).toHaveValue(pointText)

  // Autosave (800 ms) has run; the page still shows exactly what was typed.
  await page.waitForTimeout(2500)
  await expect(note).toHaveValue(typed)
  await expect(point).toHaveValue(pointText)

  // A reload restores the draft exactly.
  await page.reload()
  await expect(page.getByRole('textbox', { name: 'Note to student' })).toHaveValue(typed, { timeout: 30_000 })
  await expect(page.getByRole('textbox', { name: 'Done well point 1', exact: true })).toHaveValue(pointText)

  // Release (saves first), then the student's result shows the same text.
  await page.getByRole('textbox', { name: 'Note to student' }).click()
  await page.keyboard.press('Tab') // leave the box so shortcuts work
  await page.getByRole('button', { name: /^Release and next/ }).click()
  await expect(page.getByText(/Result released to/)).toBeVisible({ timeout: 30_000 })

  const after = (await (await request.get(`${API}/api/faculty/review/${pick!.submission}`, { headers: auth })).json()) as {
    review: { final_result: { note_to_student: string; strengths: string[] } }
  }
  expect(after.review.final_result.note_to_student).toBe(typed)
  expect(after.review.final_result.strengths[0]).toBe(pointText)

  // The student (Harish, the demo student) reads exactly the same text on the result page.
  if (pick!.student === 'Harish Kumar') {
    const student = await page.context().browser()!.newPage()
    await demoLogin(student, 'Student')
    const sAuth = { Authorization: `Bearer ${await token(student)}` }
    const mine = (await (await request.get(`${API}/api/student/submissions/${pick!.submission}`, { headers: sAuth })).json()) as {
      result: { note_to_student: string | null; strengths: string[] }
    }
    expect(mine.result.note_to_student).toBe(typed)
    expect(mine.result.strengths).toContain(pointText)
    await student.goto(`/student/submissions/${pick!.submission}`)
    await expect(student.getByText(typed)).toBeVisible({ timeout: 30_000 })
    await expect(student.getByText(pointText)).toBeVisible()
  } else {
    test.info().annotations.push({ type: 'note', description: `released ${pick!.student}; the student-side check needs Harish's draft (Reset demo data)` })
  }
})
