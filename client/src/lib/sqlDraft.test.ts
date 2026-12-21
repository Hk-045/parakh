// Run: npm run test:sql-draft -w client. Round 13 #1 (P0): SQL drafts belong to one student and one assignment.
// The browser flows (persona switch, refresh, multi-tab, submit) are in e2e/round13.spec.ts; these are the rules.
import { clearSubmittedSqlDraft, hasSqlDraft, legacySqlDraftKey, readSqlDraft, sqlDraftKey, writeSqlDraft } from './sqlDraft'

declare const process: { exit(code: number): never }
let failures = 0
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  (${detail})`}`)
}

// A small in-memory localStorage (Node has none).
const mem = new Map<string, string>()
;(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
  clear: () => mem.clear(),
  key: (i: number) => [...mem.keys()][i] ?? null,
  get length() {
    return mem.size
  },
} as Storage

const A = '11111111-1111-1111-1111-111111111111'
const B = '22222222-2222-2222-2222-222222222222'
const JOINS = 'aaaaaaaa-0000-0000-0000-000000000001'
const OTHER = 'aaaaaaaa-0000-0000-0000-000000000002'
const aAnswers = ['SELECT 1', 'SELECT 2', 'SELECT 3', 'SELECT 4', 'SELECT 5']

check('key holds the student id and the assignment id', sqlDraftKey(A, JOINS) === `parakh:sql-answers:${A}:${JOINS}` && sqlDraftKey(A, JOINS) !== sqlDraftKey(B, JOINS))

// A) + B) A types, a refresh reads the same answers back
writeSqlDraft(A, JOINS, aAnswers)
check('A: refresh restores exactly', JSON.stringify(readSqlDraft(A, JOINS, 5)) === JSON.stringify(aAnswers))
// C) B sees empty boxes, and no "Draft saved"
check('B: every box empty', readSqlDraft(B, JOINS, 5).every((x) => x === ''))
check('B: home shows no draft', !hasSqlDraft(B, JOINS))
// D) + E) B types; A still has their own
const bAnswers = ['SELECT b1', '', '', '', '']
writeSqlDraft(B, JOINS, bAnswers)
check('E: A gets their original answers back', JSON.stringify(readSqlDraft(A, JOINS, 5)) === JSON.stringify(aAnswers))
check('D: B gets theirs', readSqlDraft(B, JOINS, 5)[0] === 'SELECT b1')
// assignment change: nothing carries over
check('another assignment starts empty', readSqlDraft(A, OTHER, 5).every((x) => x === ''))
// F) + G) + H) A submits; B's draft stays; A's submitted draft is cleared
check('F/H: A submitted → A draft cleared', clearSubmittedSqlDraft(A, JOINS, aAnswers) && !hasSqlDraft(A, JOINS))
check('G: B draft unchanged', readSqlDraft(B, JOINS, 5)[0] === 'SELECT b1' && hasSqlDraft(B, JOINS))
// newer draft written after the submit is not removed
writeSqlDraft(A, JOINS, ['SELECT newer', '', '', '', ''])
check('a draft newer than the submitted answers stays', !clearSubmittedSqlDraft(A, JOINS, aAnswers) && readSqlDraft(A, JOINS, 5)[0] === 'SELECT newer')
// I) a failed submit never calls clear; the draft is untouched (nothing to do here but prove read is stable)
check('I: failed submit keeps the draft', hasSqlDraft(A, JOINS))
// M) a legacy unscoped draft is never restored for anyone, and never deleted
mem.set(legacySqlDraftKey(OTHER), JSON.stringify(['SELECT legacy']))
check('M: legacy draft not shown to A', readSqlDraft(A, OTHER, 1)[0] === '' && !hasSqlDraft(A, OTHER))
check('M: legacy draft not shown to B', readSqlDraft(B, OTHER, 1)[0] === '' && !hasSqlDraft(B, OTHER))
check('M: legacy draft left in place (owner unknown)', mem.has(legacySqlDraftKey(OTHER)))
// O) blank / whitespace-only drafts: no "Draft saved · Continue", and not stored
writeSqlDraft(B, OTHER, ['   ', '\n\t', ''])
check('O: whitespace-only draft is not stored', !mem.has(sqlDraftKey(B, OTHER)) && !hasSqlDraft(B, OTHER))
mem.set(sqlDraftKey(B, OTHER), JSON.stringify(['  ', '']))
check('O: an old whitespace-only draft is not "Draft saved"', !hasSqlDraft(B, OTHER))
// no identity → no draft at all
check('no signed-in student → nothing read or written', !hasSqlDraft(undefined, JOINS) && readSqlDraft('', JOINS, 2).every((x) => x === ''))
mem.set(sqlDraftKey(A, JOINS), '{bad json')
check('unreadable draft → empty, no crash', readSqlDraft(A, JOINS, 2).every((x) => x === '') && !hasSqlDraft(A, JOINS))

if (failures) {
  console.log(`\n${failures} failed`)
  process.exit(1)
}
console.log('\nAll SQL draft checks passed')
