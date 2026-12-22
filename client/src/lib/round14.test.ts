// Run: npx tsx src/lib/round14.test.ts
// Round 14 B7/B8/B9 (client): upload guidance per type, question number shown once, file-size advice.
import { asksForFormulas, STUDENT_UPLOADS, tooBigText, uploadGuidance } from './uploadText'
import { withoutOwnNumber } from './questionText'

declare const process: { exitCode: number }
let failures = 0
function check(label: string, ok: boolean, got?: unknown) {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || got === undefined ? '' : `  (${JSON.stringify(got)})`}`)
}

// The same accepts the server sends (server/src/submissions/checks.ts TYPE_FILES).
const A = {
  excel: { exts: ['xlsx'], maxFiles: 1 },
  notebook: { exts: ['ipynb'], maxFiles: 1 },
  dashboard: { exts: ['pdf', 'png', 'jpg', 'jpeg'], maxFiles: 5 },
  code: { exts: ['py', 'js', 'zip'], maxFiles: 10 },
  sql: { exts: [], maxFiles: 0 },
  github: { exts: [], maxFiles: 0 },
}
const g = (t: keyof typeof A, o = {}) => uploadGuidance(t, A[t], o)
check('B8 code', g('code') === 'Upload your .py or .js file. If your project has more than one file (README, prompt file, config), upload a ZIP.', g('code'))
check('B8 notebook', g('notebook') === 'Upload one .ipynb notebook. Run all cells and save it first, so the outputs are included.', g('notebook'))
check('B8 excel with formulas asked', g('excel', { asksFormulas: true }) === "Upload one .xlsx workbook. Keep your formulas; don't paste values over them.", g('excel', { asksFormulas: true }))
check('B8 excel without formulas asked: no formula line', g('excel') === 'Upload one .xlsx workbook.', g('excel'))
check('B8 dashboard', g('dashboard') === 'Upload one PDF, or up to 5 PNG/JPG screenshots.', g('dashboard'))
check('B8 github', g('github') === 'Paste a public GitHub repository link. We check the latest commit at the time you submit.', g('github'))
check(
  'B8 RAG / GenAI',
  g('github', { genai: true }) === 'Paste a public GitHub repository link. We check the latest commit at the time you submit. Add 3 questions and answers from your app. Attaching the PDF you tested with is optional, but it lets us check your answers.',
  g('github', { genai: true }),
)
check('B8 sql', g('sql') === 'Write one query per question. You can leave a question blank, but it gets no marks.', g('sql'))
check('B8 formulas detected from the task', asksForFormulas('On the Data sheet, enter formulas in E2 and F2.') && asksForFormulas('Use SUMIFS to total revenue.') && !asksForFormulas('Make a chart of revenue by month.'))
check('B8 faculty create page: one line per type', ['code', 'notebook', 'excel', 'dashboard', 'github', 'sql'].every((t) => !!STUDENT_UPLOADS[t]) && STUDENT_UPLOADS.code === 'Code files: students upload .py, .js or .zip')

check('B7 "Q1: In your…" under Q1 → number dropped', withoutOwnNumber('Q1', 'Q1: In your Python file, add a docstring.') === 'In your Python file, add a docstring.', withoutOwnNumber('Q1', 'Q1: In your Python file'))
check('B7 "Question 2." and "2." forms', withoutOwnNumber('Q2', 'Question 2. Count orders.') === 'Count orders.' && withoutOwnNumber('Q2', '2. count orders') === 'Count orders')
check('B7 a different number stays', withoutOwnNumber('Q1', 'Q2: Count orders.') === 'Q2: Count orders.')
check('B7 Q10 under Q1 stays', withoutOwnNumber('Q1', 'Q10: Count orders.') === 'Q10: Count orders.')
check('B7 no prefix stays exactly', withoutOwnNumber('Q1', 'Count orders by region.') === 'Count orders by region.')

const MB = 1024 * 1024
check('B9 client ZIP', tooBigText('p.zip', 32 * MB, 10 * MB) === 'This ZIP is 32 MB. The limit is 10 MB. Remove node_modules, build files or datasets and upload again.', tooBigText('p.zip', 32 * MB, 10 * MB))
check('B9 client notebook', tooBigText('n.ipynb', 12 * MB, 10 * MB).endsWith('Clear very large outputs, but keep the ones your answers need.'))
check('B9 client PDF', tooBigText('d.pdf', 30 * MB, 20 * MB).endsWith('Export a smaller PDF or smaller screenshots.'))
process.exitCode = failures ? 1 : 0
