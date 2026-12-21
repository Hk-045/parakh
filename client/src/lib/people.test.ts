// Round 12 #20: the CSV preview summary. Run: npm run test:import-summary -w client
import { previewSummary } from './importSummary'
declare const process: { exit(code: number): never }

let failures = 0
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`)
}
const c = (n: number, a: number, e: number, x: number) => ({ new: n, add_to_batch: a, already_enrolled: e, error: x })

const s1 = previewSummary(c(1, 0, 1, 2))
check('"1 ready to import · 3 rows will be skipped", kinds kept apart', s1 === '1 ready to import (1 new student) · 3 rows will be skipped (1 already enrolled, 2 with errors)', s1)
const s2 = previewSummary(c(2, 1, 0, 0))
check('nothing skipped: no skipped part; new and existing-joining stay apart', s2 === '3 ready to import (2 new students, 1 existing student joining a batch)', s2)
const s3 = previewSummary(c(0, 0, 0, 4))
check('only errors', s3 === 'Nothing to import · 4 rows will be skipped (4 with errors)', s3)
const s4 = previewSummary(c(0, 1, 0, 1))
check('zero kinds are hidden', s4 === '1 ready to import (1 existing student joining a batch) · 1 row will be skipped (1 with an error)', s4)

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll import summary checks passed.')
process.exit(failures ? 1 : 0)
