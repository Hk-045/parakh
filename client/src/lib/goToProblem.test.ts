// Run: npm run test:go-to-problem -w client. Round 13.3: each blocking quick check points at its own field.
import { problemSelector } from './goToProblem'

declare const process: { exitCode: number }
let failures = 0
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  (${detail})`}`)
}
const cases: [string, string | null][] = [
  ['Sample 2: add the input you gave your app.', '#pair-in-1'],
  ["Sample 3: add your app's output as text or a screenshot.", '#pair-out-2'],
  ['Q2 has no answer. Write a query for it.', '[aria-label="Your query for Q2"]'],
  ['Paste your GitHub repository link.', '#gh-url'],
  ['This looks like a Google Drive link — paste your GitHub repository link.', '#gh-url'],
  ['Upload your code files or paste your code.', '#pasted'],
  ['report.pbix: Power BI and Tableau files can\'t be read here.', '[data-field="files"]'],
  ['Upload your .xlsx file.', '[data-field="files"]'],
  ['Something we cannot place.', null],
]
for (const [text, want] of cases) check(`${text.slice(0, 40)} → ${want}`, problemSelector(text) === want, String(problemSelector(text)))
process.exitCode = failures ? 1 : 0
