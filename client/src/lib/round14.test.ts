// Run: npx tsx src/lib/round14.test.ts
// Round 14 B7/B8/B9 (client): upload guidance per type, question number shown once, file-size advice.
import { asksForFormulas, STUDENT_UPLOADS, tooBigText, uploadGuidance } from './uploadText'
import { withoutOwnNumber } from './questionText'
import { answerKeySummary } from './answerKey'
import { defaultDomain, domainOptions, domainsFromBatches } from './facultyDomains'
import { bandText, domainCells, scoreLine, NO_RESULTS } from './overviewText'
import { outputsMatchText, typedInLine, typedInReason } from './typedIn'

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

// Round 14.2
check('14.2 #1 outputs wording', outputsMatchText(5, 5) === '5 of 5 outputs match the expected result')
check('14.2 #1 typed-in line', typedInLine(['Q2', 'Q5']) === 'Q2 and Q5 match, but the answers look typed in, so they earned no credit.')
check('14.2 #1 queue reason', typedInReason('Outputs match, but Q2 and Q5 look typed in, so they earned no credit. Check before releasing.') === 'Outputs match, but Q2 and Q5 look typed in')
const sqlDoc = { submission_type: 'sql', grader_notes: '', questions: [1, 2, 3, 4, 5].map(() => ({ reference_query: 'SELECT 1' })) }
check('14.2 #2 SQL model answers → answer key ready', answerKeySummary(sqlDoc) === 'Answer key ready for 5 questions', answerKeySummary(sqlDoc))
check('14.2 #2 Excel expected values', answerKeySummary({ submission_type: 'excel', questions: [], value_checks: [{}, {}] }) === 'Answer key ready: 2 expected values')
check('14.2 #2 nothing → the old line', answerKeySummary({ submission_type: 'notebook', questions: [] }) === 'No answer key yet: the AI marks from the rubric alone')
check('14.2 #2 grader notes', answerKeySummary({ submission_type: 'code', grader_notes: 'x', questions: [{}, {}] }) === 'Answer key ready for 2 questions')

// Round 14.3
check('14.3 score line', scoreLine([3, 10, 23, 41, 26]) === '67 of 103 results are 75% or above. 3 are below 40%.', scoreLine([3, 10, 23, 41, 26]))
check('14.3 score line, one result', scoreLine([0, 0, 0, 1, 0]) === '1 of 1 result is 75% or above. It is not below 40%.', scoreLine([0, 0, 0, 1, 0]))
check('14.3 score line, one low', scoreLine([1, 0, 0, 0, 0]) === '0 of 1 result are 75% or above. 1 is below 40%.', scoreLine([1, 0, 0, 0, 0]))
check('14.3 score line, none', scoreLine([0, 0, 0, 0, 0]) === null && NO_RESULTS === 'No released results yet. Marks appear here after faculty release them.')
check('14.3 bar text', bandText(41, 103) === '41 results (40%)' && bandText(1, 4) === '1 result (25%)')
const full = domainCells({ domain: 'DA', assignments: 5, expected: 53, submitted: 48, submission_rate: 90.6, late: 4, waiting: 7, released: 30, average: 83.2, weakest: 'Correctness' })
check('14.3 domain cells', full.name === 'Data Analytics' && full.submitted === '48 of 53 (91%)' && full.average === '83%' && full.weakest === 'Correctness', full)
const empty = domainCells({ domain: 'GenAI', assignments: 0, expected: 0, submitted: 0, submission_rate: null, late: 0, waiting: 0, released: 0, average: null, weakest: null })
check('14.3 no data → "–", never 0%', Object.entries(empty).every(([k, v]) => k === 'name' || v === '–') && empty.name === 'Generative AI', empty)

// Round 14.4
const ORDER = ['DA', 'DS', 'FSD', 'GenAI', 'Other'] as const
const neha = domainsFromBatches([{ domain: 'DS' as const }, { domain: 'DA' as const }, { domain: 'DA' as const }], ORDER)
check('14.4 Neha (DA + DS batches) sees DA, DS only, in the app order', JSON.stringify(neha) === '["DA","DS"]', neha)
const adfar = domainsFromBatches([{ domain: 'GenAI' as const }, { domain: 'FSD' as const }], ORDER)
check('14.4 Adfar sees FSD, GenAI', JSON.stringify(adfar) === '["FSD","GenAI"]', adfar)
check('14.4 default is the first of the list; one domain stays picked', defaultDomain(neha) === 'DA' && defaultDomain(domainsFromBatches([{ domain: 'DS' as const }], ORDER)) === 'DS')
check('14.4 loading or failed: no list and no default (never a wrong domain)', domainsFromBatches(undefined, ORDER) === null && defaultDomain(null) === '' && domainOptions(null, '', ORDER).length === 0)
check('14.4 an older draft from another domain keeps its value and shows it', JSON.stringify(domainOptions(neha, 'FSD', ORDER)) === '["DA","DS","FSD"]' && JSON.stringify(domainOptions(neha, 'DS', ORDER)) === '["DA","DS"]')
check('14.4 no batches: empty list', JSON.stringify(domainsFromBatches([], ORDER)) === '[]')
process.exitCode = failures ? 1 : 0
