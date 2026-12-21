// Run: npx tsx src/lib/checkText.test.ts
import { detailRepeatsLabel } from './checkText'

declare const process: { exitCode: number }
let failures = 0
function check(label: string, ok: boolean) {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`)
}
check('description starting with the label repeats it', detailRepeatsLabel('Saved execution records', 'Saved execution records found for all code cells.'))
check('case and spaces ignored', detailRepeatsLabel('Saved  execution records', 'saved execution records found'))
check('a different description does not', !detailRepeatsLabel('Saved execution records', 'No saved outputs found. Run all cells and save the notebook.'))
check('empty description does not', !detailRepeatsLabel('Errors', ''))
process.exitCode = failures ? 1 : 0
