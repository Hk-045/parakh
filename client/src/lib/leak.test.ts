// Run: npm run test:leak -w client. Round 3 P1-9: "Fix it for me" takes the given-away number out.
import { removeLeak, withoutNumber, type DraftDoc } from './assignments'

declare const process: { exit(code: number): never }
let failures = 0
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  (${detail})`}`)
}
check('a bracket around the number goes whole', withoutNumber('Download hr_attrition.xlsx (40 rows, one per employee) and answer Q1-Q3.', '40') === 'Download hr_attrition.xlsx and answer Q1-Q3.', withoutNumber('Download hr_attrition.xlsx (40 rows, one per employee) and answer Q1-Q3.', '40'))
check('otherwise just the number', withoutNumber('The file lists all 40 employees of the company.', '40') === 'The file lists employees of the company.', withoutNumber('The file lists all 40 employees of the company.', '40'))
check('formatted numbers too, and nothing else changes', withoutNumber('Total is 54,390 this year; 540 is not it.', '54,390') === 'Total is this year; 540 is not it.', withoutNumber('Total is 54,390 this year; 540 is not it.', '54,390'))
const doc = {
  title: 'HR attrition',
  problem_statement: 'Use hr_attrition.xlsx (40 rows).',
  questions: [{ prompt: 'How many of the 40 employees left?', reference_query: '', order_matters: false }],
  rubric: [{ name: 'Counts', description: 'Headcount 40 is right.', max_marks: 2, levels: [{ label: 'Full', marks: 2, description: 'States 40 employees.' }] }],
} as unknown as DraftDoc
const P = 'Answer shown to students:'
const a = removeLeak(doc, `${P} the task description contains 40, which is the value check "Number of employees". Remove it so students work it out.`)
check('task description fixed', a.problem_statement === 'Use hr_attrition.xlsx.', a.problem_statement)
check('the original draft is not changed', doc.problem_statement === 'Use hr_attrition.xlsx (40 rows).')
const b = removeLeak(doc, `${P} Q1's text contains 40, which is the value check "Number of employees". Remove it so students work it out.`)
check("a question's text fixed", b.questions[0].prompt === 'How many of the employees left?', b.questions[0].prompt)
const c = removeLeak(doc, `${P} the rubric "Counts" (Full) contains 40, which is the value check "x". Remove it so students work it out.`)
check('a rubric level fixed', c.rubric[0].levels[0].description === 'States employees.', c.rubric[0].levels[0].description)
check('an unknown place leaves the draft as it is', removeLeak(doc, `${P} somewhere else contains 40, which is x.`) === doc)
process.exit(failures ? 1 : 0)
