// Round 12D #4: before the deadline, protected answers never reach a student; the faculty's own words stay as written.
// Pure functions plus studentResultView (no database writes). Run: npm run test:redaction -w server
const { answerSecrets, hideAnswers, guardDeep, facultyTextWarnings, referenceClauses, protectedIn } = await import('../lib/answer-guard.js');
const { studentResultView } = await import('../routes/student.js');
const { pool } = await import('../lib/db.js');

let failures = 0;
let passes = 0;
function check(label: string, ok: boolean, detail = '') {
  if (ok) passes++;
  else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  (${detail})`}`);
}

// ---- Excel: value checks stored on the assignment (provenance), the student got both right
const excelChecks = {
  excel: {
    total: 3,
    checks: [
      { id: 'value_1', kind: 'value', label: 'Total revenue 2024', status: 'pass', expected: '11585000', detail: 'found 11585000 in Calc!I2 (formula)', cells: ['Calc!I2'] },
      { id: 'value_2', kind: 'value', label: 'Average order value', status: 'pass', expected: '54389.67', detail: 'found 54389.67 in Calc!I3 (formula)', cells: ['Calc!I3'] },
      { id: 'typed', kind: 'structure', label: 'Typed numbers', status: 'warn', detail: 'Calc!D4 holds a typed 5350', cells: ['Calc!D4'] },
    ],
  },
};
const excelSrc = { value_checks: [{ label: 'Total revenue 2024', expected: '11585000' }, { label: 'Average order value', expected: '54389.67' }], public_text: 'Compute the total revenue for 2024 and the average order value. Use the 2024 rows of sales_data.xlsx.' };
const xs = answerSecrets(excelChecks, null, excelSrc);
check('excel: matched expected values are protected too (the page says "Expected values open after the deadline")', xs.numbers.includes(11585000) && xs.numbers.includes(54389.67), JSON.stringify(xs.numbers));
const praise = hideAnswers('You computed total revenue 11585000 and AOV 54389.67 correctly with SUMIFS.', xs, false);
check('excel: praise keeps the praise, not the values ("matches the required calculation")',
  !/11585000|54389/.test(praise) && /match the required calculation/.test(praise) && /Total revenue 2024/.test(praise) && /Average order value/.test(praise), praise);
const one = hideAnswers('Your total revenue figure of 11585000 is correct.', xs, false);
check('excel: one value → "Your submitted Total revenue 2024 figure matches the required calculation."', one === 'Your submitted Total revenue 2024 figure matches the required calculation.', one);
for (const fmt of ['₹1,15,85,000', '11,585,000', '1,15,85,000.00', 'Rs. 11585000', 'INR 1,15,85,000', '1.16 Cr', '115.85 lakh', '11585 K']) {
  const t = hideAnswers(`The total revenue (${fmt}) is right.`, xs, false);
  check(`INR format "${fmt}" is caught`, !t.includes(fmt), t);
}
const aov = hideAnswers('AOV 54,389.67 is right.', xs, false);
check('decimal with Indian/Western commas "54,389.67" is caught', !/54,389\.67/.test(aov), aov);
const near = hideAnswers('AOV of 54390 looks close.', xs, false);
check('a different number (54390, not within 0.005) is the student’s own and stays', near === 'AOV of 54390 looks close.', near);
const own = hideAnswers('Calc!D4 holds a typed 5350 instead of a formula.', xs, false);
check('own submitted value, cell refs and the approach stay', own === 'Calc!D4 holds a typed 5350 instead of a formula.', own);
const dates = hideAnswers('On 2024-03-15 at 18:29 you scored 8/10 and 2 of 4 marks in Q2.', { ...xs, numbers: [...xs.numbers, 15, 18, 29] }, false);
check('dates, times, marks and question numbers are never touched', dates === 'On 2024-03-15 at 18:29 you scored 8/10 and 2 of 4 marks in Q2.', dates);
const taskValue = answerSecrets({}, null, { value_checks: [{ label: 'Threshold', expected: '2024' }, { label: 'Region', expected: 'North' }], public_text: 'Only the North region.' });
check('a value the task itself shows is not a secret', !taskValue.words.includes('North'), JSON.stringify(taskValue));

// ---- SQL: reference conditions, own query
const refs = [{ label: 'Q4', query: 'SELECT c.city, COUNT(*) AS n FROM customers c JOIN orders o ON o.customer_id = c.id GROUP BY c.city HAVING COUNT(*) >= 3 ORDER BY n DESC' }];
const ownSql = [{ label: 'Q4', query: 'select city, count(*) from customers c join orders o on o.customer_id = c.id group by city having count(*) > 3' }];
const cl = referenceClauses(refs, ownSql);
check('sql: the HAVING condition the student lacks is protected; the join they wrote is theirs', cl.some((c) => c.frag === 'count(*)>=3') && !cl.some((c) => c.frag.includes('customer_id')), JSON.stringify(cl));
const sqlS = answerSecrets({ sql: { results: [{ label: 'Q4', status: 'mismatch', got_preview: { rows: [['Pune', 4]] }, expected_preview: { rows: [['Mumbai', 3]] } }] } }, null, { reference_queries: refs, own_sql: ownSql });
const fix = hideAnswers('Q4 uses > 3 where it needs HAVING COUNT(*) >= 3, so cities with exactly three orders drop out. Q4 groups by city correctly.', sqlS, true);
check('sql: the exact corrected HAVING condition is hidden, the rest of the feedback stays',
  !/>=\s*3/.test(fix) && /exact condition opens after the deadline/.test(fix) && fix.endsWith('Q4 groups by city correctly.'), fix);
const alias = hideAnswers('Change it to having count(o.id)>=3.', { ...sqlS, clauses: referenceClauses([{ label: 'Q4', query: 'select 1 from orders o having count(o.id) >= 3' }], []) }, true);
check('sql: table aliases and spacing do not hide the fix ("count(o.id)>=3")', !/>=3/.test(alias), alias);
check('sql: a short condition ("x=1") is not a give-away', referenceClauses([{ label: 'Q1', query: 'select * from t where x=1' }], []).length === 0);
const keyword = hideAnswers('Add a WHERE on the year and GROUP BY region.', sqlS, true);
check('sql: keywords and the approach are never touched', keyword === 'Add a WHERE on the year and GROUP BY region.', keyword);

// ---- Dashboard KPIs (cross-check expected values)
const dash = answerSecrets({}, { results: [{ label: 'Total revenue', expected: '11585000', status: 'match', shown: '₹1.16 Cr' }, { label: 'Orders', expected: '213', status: 'mismatch', shown: '210' }] });
const kpi = hideAnswers('The KPI card shows ₹1.16 Cr total revenue, which is accurate.', dash, false);
check('dashboard: a matched KPI read off the dashboard is protected ("1.16 Cr")', !/1\.16/.test(kpi) && /matches the required calculation/.test(kpi), kpi);
const orders = hideAnswers('The orders card shows 210 but should show 213.', dash, false);
check('dashboard: a wrong KPI names neither the expected value', !/213/.test(orders), orders);

// ---- Faculty words: warned, never rewritten
const warn = facultyTextWarnings(
  { note_to_student: 'Good work. Your total should be 11585000.', criteria: [{ name: 'Accuracy', faculty_note: 'Check AOV 54,389.67' }], strengths: ['Neat formulas.', 'AOV 54389.67 is right'], improvements: [] },
  { strengths: ['Neat formulas.'], improvements: [] },
  xs,
);
check('faculty: the note, the skill note and a point they wrote are each reported with the value',
  warn.length === 3 && warn[0].where === 'Note to the student' && warn[0].values.includes('11585000') && warn[1].where === 'Your note on Accuracy' && warn[2].where.startsWith('What they did well'), JSON.stringify(warn));
check('faculty: an AI point is not reported (it is redacted instead)', !warn.some((w) => w.where.includes('point 1')), JSON.stringify(warn));
check('faculty: a reference condition in their words is reported by question', protectedIn('Use HAVING COUNT(*) >= 3', sqlS).includes('the Q4 reference condition'), JSON.stringify(protectedIn('Use HAVING COUNT(*) >= 3', sqlS)));

// ---- The whole student result: before vs after the deadline, faculty text verbatim
const view = (deadline: string, rubric?: any) =>
  studentResultView({
    e: {
      final_result: {
        total: 8, max_total: 10, penalty_pct: 0, penalty_applied: 0, total_after_penalty: 8,
        criteria: [{ criterion_id: 'c1', name: 'Accuracy', marks: 4, max_marks: 5, reason: 'Partial: revenue 11585000 is correct but AOV is wrong.', lost_because: 'AOV is wrong.', evidence: [{ cell: 'Calc!I2', quote: '11585000' }], edited: false, faculty_note: 'I checked: total 11585000 is fine.' }],
        strengths: ['Total revenue 11585000 is correct.', 'My own point: 54389.67 nice'],
        improvements: ['Use AVERAGEIFS for AOV.'],
        note_to_student: 'Expected total is 11585000.',
      },
      ai_result: { strengths: ['Total revenue 11585000 is correct.'], improvements: ['Use AVERAGEIFS for AOV.'] },
      badge: 'verified', released_at: new Date().toISOString(), released_by_name: 'F', rereleased_at: null, reviewed_at: null, concerns_close_at: null, total_final: 8,
      checks: excelChecks,
    },
    deadline,
    type: 'excel',
    avg: { n: 0, avg: null },
    concerns: [],
    replyHintText: null,
    open: true,
    protect: excelSrc,
    rubric,
  });
const before = view(new Date(Date.now() + 86_400_000).toISOString());
const bj = JSON.stringify({ ...before, note_to_student: '', strengths: before.strengths[0], criteria: before.criteria.map((c: any) => ({ ...c, faculty_note: '' })) });
check('before the deadline: no protected value in any AI text, evidence or check detail', !/11585000|54389\.67/.test(bj), bj.slice(0, 600));
check('before the deadline: the faculty note, skill note and own point are verbatim',
  before.note_to_student === 'Expected total is 11585000.' && before.criteria[0].faculty_note === 'I checked: total 11585000 is fine.' && before.strengths[1] === 'My own point: 54389.67 nice', JSON.stringify([before.note_to_student, before.criteria[0].faculty_note, before.strengths]));
check('before the deadline: the student’s typed value (5350) and cell refs stay', JSON.stringify(before.checks).includes('Calc!D4 holds a typed 5350'), JSON.stringify(before.checks));
const after = view(new Date(Date.now() - 86_400_000).toISOString());
check('after the deadline: existing behaviour, nothing hidden', after.criteria[0].reason.includes('11585000') && after.strengths[0] === 'Total revenue 11585000 is correct.' && after.answers_hidden_until === null, JSON.stringify(after.criteria[0].reason));
const again = view(before.answers_hidden_until!);
check('the same inputs give the same page (preview == result: one builder)', JSON.stringify(again.criteria) === JSON.stringify(before.criteria) && JSON.stringify(again.strengths) === JSON.stringify(before.strengths));

// ---- Round 12D #15: rubric levels on the result; their text is guarded like any other before the deadline.
{
  const rubric = [{ id: 'c1', name: 'Accuracy', description: 'Output: totals are right.', category: 'correctness', levels: [
    { label: 'Full', marks: 5, description: 'Total revenue 11585000 and AOV right.' },
    { label: 'Partial', marks: 4, description: 'One of the two totals is right.' },
    { label: 'Missing', marks: 0, description: 'Not attempted.' },
  ] }];
  const b = view(new Date(Date.now() + 86_400_000).toISOString(), rubric);
  const lv = b.criteria[0].levels as { label: string; marks: number; description: string }[];
  check('levels: the rubric levels come through, in order, with their marks', lv.map((l) => `${l.label}:${l.marks}`).join(',') === 'Full:5,Partial:4,Missing:0', JSON.stringify(lv));
  check('levels: before the deadline a protected value in a level is hidden', !/11585000/.test(JSON.stringify(lv)) && lv[1].description === 'One of the two totals is right.', JSON.stringify(lv));
  const a = view(new Date(Date.now() - 86_400_000).toISOString(), rubric);
  check('levels: after the deadline unchanged', (a.criteria[0].levels as any[])[0].description === 'Total revenue 11585000 and AOV right.');
  check('basis: none for a non-SQL result (nothing counted, nothing invented)', b.criteria[0].basis === null);
  check('no rubric (older callers) → empty levels, no basis', (view(new Date(Date.now() - 86_400_000).toISOString()).criteria[0].levels as unknown[]).length === 0);
}

void guardDeep;
console.log(`\n${passes} passed, ${failures} failed`);
await pool.end();
process.exit(failures ? 1 : 0);
