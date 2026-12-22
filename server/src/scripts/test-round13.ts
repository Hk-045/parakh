// Round 13 phase 2: pure checks (no database writes, no server, mock-free: no AI is called anywhere here).
// RAG sample wording (#5), check labels (#6), notebook checks by task (#9a/#9b), blank chart images (#9c),
// evidence grounding kept (#10), student rubric text (#11a), dataset file name (#11b).
// Run: npm run test:round13 -w server
const { postprocess } = await import('../engines/evaluate/postprocess.js');
const { hedgeSampleClaims, hedgeRuntimeClaims, hedgeResultText, presentUncheckedSamples, isSampleCriterion, SAMPLES_WITH_PDF_LINE } = await import('../engines/evaluate/samples.js');
const { applicableStaticReport, modellingTask, modellingCode, uniqueRefs, taskText } = await import('../engines/static/applicable.js');
const { checkNotebook, staticFacts } = await import('../engines/static/checks.js');
const { ingestNotebook, pngSize } = await import('../ingest/notebook.js');
const { presentCheck, presentEvidenceChecks, presentResultChecks } = await import('../lib/checkLabels.js');
const { studentRubricText, withoutLevelPrefix } = await import('../lib/studentText.js');
const { samplesUncheckedLine } = await import('../engines/evaluate/samples.js');
const { readFile, readdir } = await import('node:fs/promises');
const { downloadName, notebookWords, NOTEBOOK_CHECKS_TITLE, CODE_CHECKS_TITLE } = await import('../routes/student.js');
const { pool } = await import('../lib/db.js');

let failures = 0;
let passes = 0;
function check(label: string, ok: boolean, detail: unknown = '') {
  if (ok) passes++;
  else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail !== '' ? `  (${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 400)})` : ''}`);
}

type Ai = import('../engines/evaluate/schema.js').AiEvaluation;
const INDEX = { files: { 'src/app.js': 40 }, questions: [], sheets: {}, pages: 0, samples: 3 };
const RAG = [
  { id: 'e', name: 'Evidence it works', description: 'The 3 sample question/answer pairs are correct and cite pages.', max_marks: 8 },
  { id: 'r', name: 'Retrieval pipeline', max_marks: 10 },
];
const ragAi = (reason: string, over: Partial<Ai> = {}): Ai => ({
  relevance: 'relevant',
  relevance_note: 'All three submit-form samples show the app working on the PDF.',
  requirements: [],
  criteria: [
    { criterion_id: 'e', marks: 8, max_marks: 8, reason, lost_because: '', evidence: [{ sample: 1 }], confidence: 'high' },
    { criterion_id: 'r', marks: 9, max_marks: 10, reason: 'Partial: chunking and top-k retrieval; no overlap.', lost_because: 'Chunks have no overlap.', evidence: [{ file: 'src/app.js', line_start: 1, line_end: 3 }], confidence: 'high' },
  ],
  total: 17,
  strengths: ['All three submit-form samples show the app working.', 'Retries with backoff on API errors.'],
  improvements: ['Show the page number in every answer.', 'The samples prove the app works correctly; add a fourth.'],
  confidence: 'high',
  flags: [],
  ...over,
});
const pp = (a: Ai, over: Partial<Parameters<typeof postprocess>[0]> = {}) =>
  postprocess({ ai: a, rubric: RAG, index: INDEX, latePenaltyPct: 0, engineRan: false, fallbackUsed: false, cutRatio: 0, sampleFacts: { count: 3, cited: true }, ...over });
const allText = (r: unknown) => JSON.stringify(r);
// An unhedged claim ("are meant to show the app working" is what the samples were for, not a finding).
const CLAIM = /(?<!meant to )show the app working|samples show\b|prove the app works|works? correctly|runs? correctly|verified working|app (?:was )?(?:run|executed)\b/i;

// ---- #5 RAG samples -----------------------------------------------------------------------------------------------
{
  const live = 'Full: all three submit-form samples show the app working, each with a page citation.';
  // No PDF
  const noPdf = pp(ragAi(live), { samplesUnchecked: true });
  check('#5 no PDF: the plain sentence about three cited examples', noPdf.criteria[0].reason.endsWith('Three examples were submitted with citations. Their accuracy could not be checked because the source PDF was not included.'), noPdf.criteria[0].reason);
  check('#5 no PDF: no field claims the app worked (reason, headline, strengths, improvements, relevance note)', !CLAIM.test(allText({ c: noPdf.criteria, s: noPdf.strengths, i: noPdf.improvements, n: noPdf.relevance_note })), allText({ c: noPdf.criteria.map((c) => c.reason), s: noPdf.strengths, i: noPdf.improvements, n: noPdf.relevance_note }));
  check('#5 no PDF: marks unchanged, no penalty for the optional PDF (8/8, 17 total)', noPdf.criteria[0].marks === 8 && noPdf.total === 17, `${noPdf.criteria[0].marks} ${noPdf.total}`);
  check('#5 no PDF: confidence policy unchanged (sample skill medium, others as the AI said)', noPdf.criteria[0].confidence === 'medium' && noPdf.criteria[1].confidence === 'high');
  check('#5 no PDF: unrelated text stays exactly ("Retries with backoff…", "Show the page number…")', noPdf.strengths[1] === 'Retries with backoff on API errors.' && noPdf.improvements[0] === 'Show the page number in every answer.', allText([noPdf.strengths, noPdf.improvements]));
  // Right PDF: answers consistent; the comparison is AI-read and the app was not run
  const right = pp(ragAi('Full: the three answers match the supplied PDF on pages 2, 4 and 6.'), { samplesWithPdf: true });
  check('#5 right PDF: "compared with the supplied PDF by the AI. Parakh did not run the app."', right.criteria[0].reason.endsWith(SAMPLES_WITH_PDF_LINE) && !/could not be checked/.test(right.criteria[0].reason), right.criteria[0].reason);
  check('#5 right PDF: the AI\'s source match stays ("match the supplied PDF")', /match the supplied PDF/.test(right.criteria[0].reason));
  check('#5 right PDF: still no runtime claim anywhere (a source match does not prove the app ran)', !CLAIM.test(allText({ c: right.criteria.map((c) => c.reason), s: right.strengths, i: right.improvements, n: right.relevance_note })), allText([right.strengths, right.improvements, right.relevance_note]));
  check('#5 right PDF: marks and confidence as the AI and the policy give them', right.criteria[0].marks === 8 && right.criteria[0].confidence === 'high' && !right.samples_unchecked);
  // Wrong PDF / impossible page / right page wrong answer: the AI's own findings and marks stay (preserved behaviour)
  const wrong = pp(ragAi('Partial: the supplied PDF is about leave policy; the samples are about refunds. Sample 2 cites page 14 but the PDF has 6 pages. Sample 3 cites page 2, which says 15 days, not 30.', {
    criteria: [
      { criterion_id: 'e', marks: 3, max_marks: 8, reason: 'Partial: the supplied PDF is about leave policy; the samples are about refunds. Sample 2 cites page 14 but the PDF has 6 pages. Sample 3 cites page 2, which says 15 days, not 30.', lost_because: 'The answers do not match the supplied PDF.', evidence: [{ sample: 2 }], confidence: 'high' },
      { criterion_id: 'r', marks: 9, max_marks: 10, reason: 'Partial: no overlap.', lost_because: 'No overlap.', evidence: [{ file: 'src/app.js', line_start: 1, line_end: 3 }], confidence: 'high' },
    ],
    total: 12,
  }), { samplesWithPdf: true });
  check('#5 wrong PDF / impossible page / wrong answer on a right page: kept as found, marks 3/8', wrong.criteria[0].marks === 3 && /page 14 but the PDF has 6 pages/.test(wrong.criteria[0].reason) && /15 days, not 30/.test(wrong.criteria[0].reason) && /leave policy/.test(wrong.criteria[0].reason));
  // Citation missing / refusal to an unrelated question
  const refusal = hedgeSampleClaims('Sample 3 has no citation. The off-topic question gets a refusal, which shows the guardrail working.');
  check('#5 missing citation stays; a refusal "is meant to show" the guardrail (no PDF)', /no citation/.test(refusal) && /is meant to show the guardrail working/.test(refusal), refusal);
  // Unverified runtime claim by the AI
  const rt = hedgeRuntimeClaims('The samples were verified working end to end and the answers run correctly.');
  check('#5 AI claims runtime verification without evidence → softened ("reported working", no "correctly")', !/verified working|run correctly/.test(rt) && /reported working/.test(rt), rt);
  check('#5 the imperative "Show the page number…" is never rewritten', hedgeSampleClaims('Show the page number in every answer.') === 'Show the page number in every answer.');
  check('#5 hedging twice changes nothing more', hedgeSampleClaims(hedgeSampleClaims(live)) === hedgeSampleClaims(live));
  // Contradiction across fields: fixing one label must not leave the claim in another
  const mixed = hedgeResultText({ criteria: [{ reason: 'PDF not provided, so content could not be checked.', lost_because: 'All three samples show the app working.' }], strengths: ['All three submit-form samples show the app working.'], improvements: [], relevance_note: 'The samples prove the app works correctly.' }, true);
  check('#5 one result, every field: headline, strengths and relevance note softened together', !CLAIM.test(allText(mixed)), allText(mixed));
  // Stored results (faculty-approved): the faculty's own words stay
  const ai = { criteria: [{ criterion_id: 'e', name: 'Evidence it works', reason: 'old', notes: [] }], strengths: ['All three samples show the app working.'], improvements: ['The samples prove the app works correctly.'], samples_unchecked: true };
  const fin = { ...ai, improvements: ['The samples prove the app works correctly.', 'My note: samples show the app working, I watched it live.'] };
  const shown = presentUncheckedSamples(fin, [{ input: 'a', output: 'b [page 2]' }], isSampleCriterion, ai);
  check('#5 faculty-approved result: the AI\'s words softened, the faculty\'s own words exactly as written', !CLAIM.test(shown.improvements[0]) && shown.improvements[1] === 'My note: samples show the app working, I watched it live.', shown.improvements);
}

// ---- #6 label polarity -------------------------------------------------------------------------------------------
{
  check('#6 .env: chip agrees with its detail on a clean repo', presentCheck({ label: '.env committed', status: 'pass', detail: 'no .env file committed' }).label === 'No .env file committed');
  check('#6 .env committed → "…file committed"; not run → neutral name', presentCheck({ label: '.env committed', status: 'fail' }).label === '.env file committed' && presentCheck({ label: '.env committed', status: 'na' }).label === 'Environment file check');
  check('#6 a check that did not run is never a pass (unverified stays unverified)', presentCheck({ label: 'Errors in outputs', status: 'unverified', detail: 'Unverified' }).status === 'unverified');
  check('#6 evidence chip naming a check uses the same agreeing name', presentEvidenceChecks([{ check: '.env committed' }], [{ label: '.env committed', status: 'pass', detail: 'no .env file committed' }])[0].check === 'No .env file committed');
  check('#6 chart images: problem / pass / neutral', presentCheck({ label: 'Chart images', status: 'warn' }).label === 'Chart image missing or blank' && presentCheck({ label: 'Chart images', status: 'pass' }).label === 'Chart images saved' && presentCheck({ label: 'Chart images', status: 'na' }).label === 'Chart image check');
  check('#6 secrets finding never shows the value', presentCheck({ label: 'Secrets', status: 'fail', detail: 'x' }).label === 'Possible secret found — value hidden');
}

// ---- #9a notebook checks by task ---------------------------------------------------------------------------------
const PANDAS_TASK = 'Pandas basics: load employees.csv, clean it and answer three questions with groupby. This is not a modelling task.';
const CHURN_TASK = 'Customer churn prediction: train a classification model, report accuracy and recall on a test set.';
const cell = (index: number, source: string, outputs: unknown[] = [{}], count: number | null = index) => ({ index, type: 'code', execution_count: count, source: source.split('\n').map((l, i) => `${String(i + 1).padStart(4)}| ${l}`).join('\n'), outputs });
const pandasCells = [cell(1, 'import pandas as pd'), cell(2, "df = pd.read_csv('employees.csv')"), cell(3, 'df.describe()'), cell(4, "df.groupby('dept')['salary'].mean()")];
{
  check('#9a "not a modelling task" is not modelling', !modellingTask(PANDAS_TASK));
  check('#9a churn prediction (train, test set, accuracy) is modelling', modellingTask(CHURN_TASK));
  check('#9a "precision" alone (decimal places) is not modelling; "data model" is not', !modellingTask('Round to 2 decimal places of precision.') && !modellingTask('Design the data model for the shop.'));
  check('#9a code signals: sklearn / model class / .fit → modelling; pandas only → not', modellingCode(['from sklearn.linear_model import LogisticRegression']) && modellingCode(['m.fit(X_train, y_train)']) && !modellingCode(["df.groupby('a').mean()"]));
  const nb = (task?: string, cells = pandasCells) => checkNotebook({ cells, not_run: [], errors: [], metrics: [] }, task);
  const pandas = nb(PANDAS_TASK);
  const ids = pandas.checks.map((c) => c.id);
  check('#9a pandas notebook: no split / leakage / CV / random_state / metrics checks', !['split', 'leakage', 'cv', 'random_state', 'metrics', 'interpretation'].some((i) => ids.includes(i)), ids);
  check('#9a pandas notebook: generic checks stay (run state, order, errors)', ['not_run', 'order', 'tracebacks'].every((i) => ids.includes(i)), ids);
  check('#9a pandas notebook: EDA is information (never a pass or a problem)', pandas.checks.find((c) => c.id === 'eda')?.status === 'info');
  check('#9a pandas notebook: the AI facts carry no "Train/test split ✗"', !/Train\/test split|Cross-validation|random_state/.test(staticFacts(pandas)));
  const churnCells = [...pandasCells, cell(5, 'from sklearn.model_selection import train_test_split\nX_train, X_test, y_train, y_test = train_test_split(X, y, random_state=1)'), cell(6, 'm = LogisticRegression()\nm.fit(X_train, y_train)')];
  const churn = nb(CHURN_TASK, churnCells);
  check('#9a churn notebook: modelling checks present', ['split', 'leakage', 'cv', 'random_state', 'metrics'].every((i) => churn.checks.some((c) => c.id === i)), churn.checks.map((c) => c.id));
  check('#9a task silent but the notebook fits a model → modelling checks present', nb('Analyse the data.', churnCells).checks.some((c) => c.id === 'split'));
  check('#9a callers without a task keep every check (as before)', nb(undefined).checks.some((c) => c.id === 'split'));
  // Stored report made before this round (ML checks always ran): shown through the same helper
  const stored = { kind: 'notebook', project: 'notebook', total: 8, passed: 4, checks: [
    { id: 'not_run', label: 'Notebook run', status: 'pass', detail: 'every code cell has run', refs: [] },
    { id: 'split', label: 'Train/test split', status: 'fail', detail: 'no train_test_split found', refs: [] },
    { id: 'leakage', label: 'Data leakage', status: 'info', detail: "can't be checked without a train/test split", refs: [] },
    { id: 'cv', label: 'Cross-validation', status: 'warn', detail: 'no cross-validation found', refs: [] },
    { id: 'random_state', label: 'random_state', status: 'warn', detail: 'no seed', refs: [] },
    { id: 'eda', label: 'EDA', status: 'pass', detail: '3 steps', refs: [{ cell: 10 }, { cell: 10, line_start: 2 }, { cell: 10, line_start: 4 }] },
    { id: 'metrics', label: 'Printed metrics', status: 'warn', detail: 'no metric', refs: [] },
  ] };
  const shown = applicableStaticReport(stored, taskText({ problem_statement: PANDAS_TASK }));
  check('#9a stored pandas report: modelling checks hidden, totals recounted', shown.checks.length === 2 && shown.total === 2 && shown.passed === 1, shown);
  check('#9a stored pandas report: EDA chips deduped ("cell 10 cell 10 cell 10" → "cell 10")', uniqueRefs(stored.checks[5].refs).length === 1);
  const churnStored = applicableStaticReport(stored, CHURN_TASK);
  check('#9a stored report of a modelling task: every check kept', churnStored.checks.length === stored.checks.length);
  check('#9a the stored report itself is not changed (display only)', stored.checks.length === 7 && stored.total === 8);
}

// ---- #9b wording --------------------------------------------------------------------------------------------------
{
  check('#9b titles: notebook vs submitted code', NOTEBOOK_CHECKS_TITLE === 'Checks on your notebook' && CODE_CHECKS_TITLE === 'Checks based on your submitted code');
  const done = notebookWords({ id: 'not_run', label: 'Notebook run', status: 'pass', detail: 'every code cell has run' });
  check('#9b saved execution complete → "Saved execution records found for all code cells."', done.detail === 'Saved execution records found for all code cells.' && done.label === 'Saved execution records' && !('id' in done), done);
  check('#9b no outputs → "No saved outputs found. Run all cells and save the notebook."', notebookWords({ id: 'not_run', label: 'Notebook run', status: 'fail', detail: 'not run' }).detail === 'No saved outputs found. Run all cells and save the notebook.');
  check('#9b out of order → "Cells were run out of order. Some results may be outdated."', notebookWords({ id: 'order', label: 'Execution order', status: 'warn', detail: 'Cell 5 …' }).detail!.startsWith('Cells were run out of order. Some results may be outdated.'));
  check('#9b other checks unchanged', notebookWords({ id: 'tracebacks', label: 'Errors in outputs', status: 'pass', detail: 'no tracebacks' }).detail === 'no tracebacks');
}

// ---- #9c blank chart images --------------------------------------------------------------------------------------
{
  const png = (w: number, h: number) => {
    const b = Buffer.alloc(33);
    b.writeUInt32BE(0x89504e47, 0);
    b.writeUInt32BE(0x0d0a1a0a, 4);
    b.writeUInt32BE(13, 8);
    b.write('IHDR', 12, 'ascii');
    b.writeUInt32BE(w, 16);
    b.writeUInt32BE(h, 20);
    return b.toString('base64');
  };
  check('#9c PNG size read from the header (no library)', JSON.stringify(pngSize(png(640, 480))) === '{"width":640,"height":480}' && pngSize('not a png') === null);
  const nbJson = (w: number, h: number) => Buffer.from(JSON.stringify({ cells: [{ cell_type: 'code', execution_count: 1, source: "df.plot(kind='bar')", outputs: [{ output_type: 'display_data', data: { 'image/png': png(w, h), 'text/plain': '<Figure>' } }] }] }));
  const tiny = ingestNotebook(nbJson(1, 1));
  const real = ingestNotebook(nbJson(640, 480));
  check('#9c a 1×1 px saved chart is recorded as blank; a 640×480 chart is not', tiny.cells[0].blank_images?.length === 1 && !real.cells[0].blank_images);
  const rep = checkNotebook({ cells: tiny.cells as never, not_run: [], errors: [], metrics: [] }, 'Make a bar chart of salary by department.');
  const c = rep.checks.find((x) => x.id === 'blank_chart');
  check('#9c "Chart image missing or blank" check (Check level), and the AI gets the fact', c?.status === 'warn' && presentCheck(c!).label === 'Chart image missing or blank' && /Chart image missing or blank/.test(staticFacts(rep)), c);
  const rub = [{ id: 'b', name: 'Bar chart', description: 'A bar chart of salary by department.', max_marks: 2 }, { id: 'q', name: 'Answers', max_marks: 3 }];
  const a: Ai = { relevance: 'relevant', relevance_note: '', requirements: [], total: 5, strengths: [], improvements: [], confidence: 'high', flags: [], criteria: [
    { criterion_id: 'b', marks: 2, max_marks: 2, reason: 'Full: a bar chart is saved.', lost_because: '', evidence: [{ file: 'nb.ipynb', line_start: 1, line_end: 1 }], confidence: 'high' },
    { criterion_id: 'q', marks: 3, max_marks: 3, reason: 'Full.', lost_because: '', evidence: [{ file: 'nb.ipynb', line_start: 1, line_end: 1 }], confidence: 'high' },
  ] };
  const base = { ai: a, rubric: rub, index: { files: { 'nb.ipynb': 5 }, questions: [], sheets: {}, pages: 0, samples: 0 }, latePenaltyPct: 0, engineRan: false, fallbackUsed: false, cutRatio: 0 };
  const r = postprocess({ ...base, blankCharts: 'cell 1: 1×1 px' });
  check('#9c the chart skill is at most medium (closer look); marks unchanged (2/2)', r.criteria[0].confidence === 'medium' && r.criteria[0].marks === 2 && r.total === 5, r.criteria[0]);
  check('#9c other skills keep their confidence; overall not high', r.criteria[1].confidence === 'high' && r.confidence !== 'high');
  check('#9c no blank chart → nothing changes', postprocess(base).criteria[0].confidence === 'high');
}

// ---- #11 student text ---------------------------------------------------------------------------------------------
{
  check('#11a "Output only:" removed for students', studentRubricText('Output only: all three computed answers are right.') === 'All three computed answers are right.');
  check('#11a after a level / name label too ("Correct answers: Output only: …")', studentRubricText('Correct answers: Output only: all three computed answers.') === 'Correct answers: All three computed answers.');
  check('#11a "Method only:" and "Process:" removed; other text untouched', studentRubricText('Method only: correct join keys.') === 'Correct join keys.' && studentRubricText('Process: clean steps.') === 'Clean steps.' && studentRubricText('Q2 output: 15 rows.') === 'Q2 output: 15 rows.');
  check('#11a "Output: 1,234" (a value, not a label) stays', studentRubricText('Output: 1,234 rows.') === 'Output: 1,234 rows.');
  check('#11b the task names "employees.csv" → that exact file name', downloadName('employees.csv', 'Pandas basics: employee salary analysis', 'Load "employees.csv" with pd.read_csv("employees.csv").') === 'employees.csv');
  check('#11b not named in the task → the slugged name as before', downloadName('sales_data.xlsx', 'Excel – Sales dashboard', 'Use the sales workbook.') === 'sales_data_excel_sales_dashboard.xlsx');
  check('#11b a longer name that only contains it does not count', downloadName('data.csv', 'X', 'Load my_data.csv first.') === 'data_x.csv');
}

// ---- Round 13.3 ---------------------------------------------------------------------------------------------------
{
  // #2: chips citing a check, in the skills AND the requirements, named from the check's result (the two seed cases).
  const kabir = presentResultChecks(
    {
      criteria: [{ criterion_id: 's', evidence: [{ file: 'README.md', line_start: 1 }, { check: '.env committed' }] }],
      requirements: [{ requirement: '.env not committed', status: 'met', evidence: [{ check: '.env committed' }] }],
    },
    { static: { checks: [{ id: 'env_committed', label: '.env committed', status: 'pass', detail: 'no .env file committed; .env.example present' }] } },
  ) as any;
  check('13.3 #2 clean repo: skill chip says "No .env file committed"', kabir.criteria[0].evidence[1].check === 'No .env file committed' && kabir.criteria[0].evidence[0].file === 'README.md', kabir.criteria[0].evidence);
  check('13.3 #2 clean repo: requirement chip says "No .env file committed" (was ".env committed")', kabir.requirements[0].evidence[0].check === 'No .env file committed' && kabir.requirements[0].requirement === '.env not committed', kabir.requirements[0]);
  const harish = presentResultChecks(
    {
      criteria: [{ criterion_id: 'm', evidence: [{ check: 'Data leakage' }] }],
      requirements: [{ requirement: 'No leakage', evidence: [{ cell: 4 }, { check: 'Data leakage' }] }],
    },
    { static: { checks: [{ id: 'leakage', label: 'Data leakage', status: 'pass', detail: 'scaler fitted after the split' }] } },
  ) as any;
  // Round 14 A2: a clean leakage check is named for what it looked at ("No leakage pattern found by this check").
  check('13.3 #2 no leakage: skill and requirement chips say "No leakage pattern found by this check"', harish.criteria[0].evidence[0].check === 'No leakage pattern found by this check' && harish.requirements[0].evidence[1].check === 'No leakage pattern found by this check', harish);
  const leak = presentResultChecks({ requirements: [{ evidence: [{ check: 'Data leakage' }] }] }, { static: { checks: [{ label: 'Data leakage', status: 'fail', detail: 'scaler fitted before the split' }] } }) as any;
  check('13.3 #2 real leakage keeps a problem name ("Possible data leakage")', leak.requirements[0].evidence[0].check === 'Possible data leakage', leak);
  const old = presentResultChecks({ criteria: [{ evidence: [{ check: '.env committed' }] }], requirements: [{ evidence: [{ check: 'Data leakage' }] }] }, null) as any;
  check('13.3 #2 stored result without its checks: neutral names, never the failing one', old.criteria[0].evidence[0].check === 'Environment file check' && old.requirements[0].evidence[0].check === 'Data leakage check', old);

  // #4: no level name in front of a student-facing reason.
  const L = ['Full', 'Partial', 'Mostly correct', 'None'];
  check('13.3 #4 "Full: …" → the reason alone', withoutLevelPrefix('Full: both guardrails are handled.', L) === 'Both guardrails are handled.');
  check('13.3 #4 "Partial: Full (slightly below): …" → the reason alone', withoutLevelPrefix('Partial: Full (slightly below): chunks are cut by raw character count.', L) === 'Chunks are cut by raw character count.');
  check('13.3 #4 "Mostly correct: …" (a multi-word level)', withoutLevelPrefix('Mostly correct: two joins are right.', L) === 'Two joins are right.');
  check('13.3 #4 text that only starts with a level-like word stays verbatim', withoutLevelPrefix('Fully indexed queries run fast.', L) === 'Fully indexed queries run fast.' && withoutLevelPrefix('Partial marks: see Q2.', L) === 'Partial marks: see Q2.');
  check('13.3 #4 no rubric levels → unchanged', withoutLevelPrefix('Full: ok.', []) === 'Full: ok.');

  // #3: the seed fixtures (replayed into the demo) make no runtime / "app works" claims.
  const CLAIM = /\b(guardrail working|shows? the (app|guardrail|chatbot) (working|works)|app (works|is working)|verified working|proves?|proven|confirms? (the app|it works|that the app)|works (end to end|correctly|as intended)|working (correctly|as intended)|runs correctly|which a test confirms)\b/i;
  const bad: string[] = [];
  for (const dir of ['fixtures', 'adversarial']) {
    const base = new URL(`../../seed/${dir}/`, import.meta.url);
    for (const f of (await readdir(base)).filter((x) => x.endsWith('.json'))) {
      const j = JSON.parse(await readFile(new URL(f, base), 'utf8'));
      const walk = (x: unknown, path: string): void => {
        if (typeof x === 'string') { if (CLAIM.test(x)) bad.push(`${dir}/${f} ${path}: ${x.slice(0, 120)}`); }
        else if (Array.isArray(x)) x.forEach((v, i) => walk(v, `${path}[${i}]`));
        else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) walk(v, `${path}.${k}`);
      };
      walk(j.evaluation?.ai_result ?? j.evaluation ?? {}, 'ai_result');
    }
  }
  check('13.3 #3 seed fixtures: no "shows the guardrail working" / "proves" / "verified working" claims', bad.length === 0, bad);
  const rag = JSON.parse(await readFile(new URL('../../seed/fixtures/rag-good.json', import.meta.url), 'utf8'));
  const e = rag.evaluation.ai_result.criteria[4];
  check('13.3 #3 RAG seed: the honest sentence, marks 8/8 kept', e.reason.endsWith(samplesUncheckedLine(3, true)) && /consistent with the refusal coded in the prompt/.test(e.reason) && e.marks === 8, e);
}

await pool.end();
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
