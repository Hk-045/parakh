// Round 14 PART A: pure checks (no database, no server, no AI: nothing here calls a model).
// A1 same work → same AI input key; A2 static checks fit the task and agree with the marks; A3 difference numbers
// hidden before the deadline; A4 work fingerprint; A5 blank SQL questions; A6 sheet names in Excel instructions.
// Run: npm run test:round14 -w server
const { evaluationKey, EVAL_REUSE_VERSION } = await import('../engines/evaluate/index.js');
const { postprocess, blankCapWhy } = await import('../engines/evaluate/postprocess.js');
const { blankCapText } = await import('../lib/studentText.js');
const { loadFixtures, seedChecks } = await import('../seed/fixtures.js');
const { workHash } = await import('../ingest/hash.js');
const { checkRepo, checkNotebook, dsChecks, insideTry, missingRunFiles, LEAKAGE_NOTHING_FOUND, webTask } = await import('../engines/static/checks.js');
const { runStaticChecks } = await import('../engines/static/index.js');
const { applicableStaticReport } = await import('../engines/static/applicable.js');
const { presentEvidenceChecks, presentResultChecks, presentLabel, uniqueEvidence } = await import('../lib/checkLabels.js');
const { hideAnswers, answerSecrets, withoutDerived } = await import('../lib/answer-guard.js');
const { runQuickChecks, blankQuestionsText, tooBigText, wrongTypeText } = await import('../submissions/checks.js');
const { checkSqlAnswers, eventLine, roundingMissing } = await import('../engines/sql/compare.js');
const { missingSheets, sheetWarnings, DATASET_SHEETS } = await import('../assignments/sheets.js');

let failures = 0;
let passes = 0;
function check(label: string, ok: boolean, detail: unknown = '') {
  if (ok) passes++;
  else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail !== '' ? `  (${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 500)})` : ''}`);
}
type Ai = import('../engines/evaluate/schema.js').AiEvaluation;

// ---------------------------------------------------------------- A1: the reuse key
{
  const base = {
    type: 'excel',
    system: ['RULES', '<assignment>Clean the Data sheet</assignment><rubric>…</rubric>'],
    user: [
      { type: 'text' as const, text: 'Verified facts: Total revenue ✗' },
      { type: 'text' as const, text: '<submission>\nWorkbook: sales_clean.xlsx · 2 sheets\n</submission>' },
      { type: 'text' as const, text: 'Mark this submission now.' },
    ],
    fileNames: ['sales_clean.xlsx'],
    model: 'claude-opus-5-5',
    effort: 'high',
    vision: false,
  };
  const k = evaluationKey(base);
  check('A1 key: same input → same key', k === evaluationKey({ ...base }));
  const renamed = { ...base, fileNames: ['My Work (final).xlsx'], user: base.user.map((b) => ({ ...b, text: b.text.replace('sales_clean.xlsx', 'My Work (final).xlsx') })) };
  check('A1 key: a renamed copy of the same workbook → same key', k === evaluationKey(renamed));
  check('A1 key: rubric/task changed → new key', k !== evaluationKey({ ...base, system: ['RULES', '<assignment>Clean the Data sheet</assignment><rubric>changed</rubric>'] }));
  check('A1 key: grader notes / prompt rules changed → new key', k !== evaluationKey({ ...base, system: ['RULES v2', base.system[1]] }));
  check('A1 key: faculty examples (few-shot) added → new key', k !== evaluationKey({ ...base, user: [...base.user.slice(0, 2), { type: 'text' as const, text: 'Past faculty corrections…' }, base.user[2]] }));
  check('A1 key: model changed → new key', k !== evaluationKey({ ...base, model: 'claude-sonnet-5-5' }));
  check('A1 key: effort changed → new key', k !== evaluationKey({ ...base, effort: 'medium' }));
  check('A1 key: different facts (other work) → new key', k !== evaluationKey({ ...base, user: [{ type: 'text' as const, text: 'Verified facts: Total revenue ✓' }, ...base.user.slice(1)] }));
  const code = { ...base, type: 'code', fileNames: ['app.py'], user: [{ type: 'text' as const, text: '<submission>### app.py</submission>' }] };
  const codeRenamed = { ...code, fileNames: ['main.py'], user: [{ type: 'text' as const, text: '<submission>### main.py</submission>' }] };
  check('A1 key: code uploads keep the file name (it is cited as evidence)', evaluationKey(code) !== evaluationKey(codeRenamed));
  const img = (data: string) => ({ ...base, type: 'dashboard', vision: true, user: [{ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png' as const, data } }] });
  check('A1 key: images count by their bytes', evaluationKey(img('AAAA')) === evaluationKey(img('AAAA')) && evaluationKey(img('AAAA')) !== evaluationKey(img('BBBB')));
  check('A1 key: a version constant is part of it', typeof EVAL_REUSE_VERSION === 'string' && EVAL_REUSE_VERSION.length > 0);
}

// ---------------------------------------------------------------- A1: one root cause, one deduction (no false disagreement)
{
  const rubric = [
    { id: 'clean', name: 'Data cleaning', description: 'Duplicates removed.', max_marks: 5, levels: [] },
    { id: 'rev', name: 'Revenue summary', description: 'Total revenue is correct.', max_marks: 5, levels: [] },
  ];
  const ai = (revReason: string, revMarks: number): Ai => ({
    relevance: 'relevant',
    relevance_note: 'Matches.',
    requirements: [],
    criteria: [
      { criterion_id: 'clean', marks: 3, max_marks: 5, reason: 'Partial: one duplicate order is left.', lost_because: 'One duplicate order is left.', evidence: [{ check: 'Data cleaning' }], confidence: 'high' },
      { criterion_id: 'rev', marks: revMarks, max_marks: 5, reason: revReason, lost_because: '', evidence: [{ check: 'Total revenue 2024' }], confidence: 'high' },
    ],
    total: 3 + revMarks,
    strengths: [],
    improvements: [],
    confidence: 'high',
    flags: [],
  });
  const index = { files: {}, questions: [], sheets: { Data: 10 }, pages: 0, samples: 0, checks: ['Data cleaning', 'Total revenue 2024'] };
  const failedRefs = { 'check:Total revenue 2024': 'wrong value in Summary!B2' };
  const same = postprocess({ ai: ai('Full: the SUMIFS is right; same root cause as Data cleaning, no further deduction.', 5), rubric, index, latePenaltyPct: 0, engineRan: true, fallbackUsed: false, cutRatio: 0, failedRefs } as never);
  check('A1 root cause: full marks naming "same root cause as Data cleaning" → no AI/code disagreement flag', !same.flags.some((f) => f.type === 'ai_code_disagree'), same.flags);
  const plain = postprocess({ ai: ai('Full: right.', 5), rubric, index, latePenaltyPct: 0, engineRan: true, fallbackUsed: false, cutRatio: 0, failedRefs } as never);
  check('A1 root cause: full marks on a wrong value with no root-cause note → still flagged', plain.flags.some((f) => f.type === 'ai_code_disagree'), plain.flags);
}

// ---------------------------------------------------------------- A4: the work fingerprint
{
  const a = Buffer.from('same bytes');
  check('A4 hash: same file bytes, different names → same fingerprint', workHash('excel', {}, [{ buffer: a }]) === workHash('excel', {}, [{ buffer: Buffer.from('same bytes') }]));
  check('A4 hash: different bytes → different fingerprint', workHash('excel', {}, [{ buffer: a }]) !== workHash('excel', {}, [{ buffer: Buffer.from('other') }]));
  check('A4 hash: file order does not matter', workHash('dashboard', {}, [{ buffer: a }, { buffer: Buffer.from('b') }]) === workHash('dashboard', {}, [{ buffer: Buffer.from('b') }, { buffer: a }]));
  check('A4 hash: SQL answers never get one', workHash('sql', {}, []) === null);
  check('A4 hash: pasted code (no file) never gets one', workHash('code', {}, []) === null);
  const r1 = workHash('github', { github_url: 'https://github.com/Kabir/Todo-App', commit_sha: 'ABC123' }, []);
  const r2 = workHash('github', { github_url: 'https://github.com/kabir/todo-app.git', commit_sha: 'abc123' }, []);
  check('A4 hash: same repo + commit (any case, .git) → same fingerprint', !!r1 && r1 === r2);
  check('A4 hash: another commit → different fingerprint', r1 !== workHash('github', { github_url: 'https://github.com/kabir/todo-app', commit_sha: 'def456' }, []));
  check('A4 hash: another subfolder → different fingerprint', r1 !== workHash('github', { github_url: 'https://github.com/kabir/todo-app/tree/main/server', commit_sha: 'abc123' }, []));
}

// ---------------------------------------------------------------- A2: leakage, resampling before the split
{
  const cells = (srcs: string[]) => srcs.map((s, i) => ({ cell: i + 1, type: 'code' as const, lines: s.split('\n'), execution_count: i + 1, has_outputs: true }));
  const leak = (srcs: string[]) => dsChecks(cells(srcs), { not_run: [], errors: [], metrics: [] }).checks.find((c) => c.id === 'leakage')!;
  const smote = leak([
    'import pandas as pd\nfrom imblearn.over_sampling import SMOTE\nfrom sklearn.model_selection import train_test_split',
    'sm = SMOTE(random_state=42)\nX_res, y_res = sm.fit_resample(X, y)',
    'X_train, X_test, y_train, y_test = train_test_split(X_res, y_res, test_size=0.2)',
  ]);
  check('A2 leakage: SMOTE.fit_resample before train_test_split → fail', smote.status === 'fail' && /resamples the data before train_test_split/.test(smote.detail), smote);
  const ros = leak([
    'ros = RandomOverSampler()\nXb, yb = ros.fit_resample(X, y)',
    'X_tr, X_te, y_tr, y_te = train_test_split(Xb, yb)',
  ]);
  check('A2 leakage: RandomOverSampler before the split → fail', ros.status === 'fail', ros);
  const up = leak([
    'minority_up = resample(minority, replace=True, n_samples=len(majority), random_state=1)\nbalanced = pd.concat([majority, minority_up])',
    'X = balanced.drop(columns=["churn"])\ny = balanced["churn"]',
    'X_train, X_test, y_train, y_test = train_test_split(X, y, random_state=1)',
  ]);
  check('A2 leakage: sklearn resample(replace=True) flowing into the split → fail', up.status === 'fail', up);
  const samp = leak([
    'extra = df[df.churn == 1].sample(n=300, replace=True)\ndf2 = pd.concat([df, extra])',
    'X_train, X_test, y_train, y_test = train_test_split(df2.drop("churn", axis=1), df2.churn)',
  ]);
  check('A2 leakage: .sample(replace=True) flowing into the split → fail', samp.status === 'fail', samp);
  const unused = leak([
    'boot = df.sample(frac=1.0, replace=True)\nprint(boot.mean())',
    'X_train, X_test, y_train, y_test = train_test_split(X, y)',
    'model = LogisticRegression()\nmodel.fit(X_train, y_train)',
  ]);
  check('A2 leakage: a bootstrap sample that never reaches the split → not leakage', unused.status !== 'fail', unused);
  const after = leak([
    'X_train, X_test, y_train, y_test = train_test_split(X, y, random_state=0)',
    'sm = SMOTE()\nX_train_res, y_train_res = sm.fit_resample(X_train, y_train)',
    'model = LogisticRegression()\nmodel.fit(X_train_res, y_train_res)',
  ]);
  check('A2 leakage: SMOTE on the training split only → no leakage', after.status === 'pass', after);
  check('A2 leakage: "nothing found" says what the check looked at', after.detail.startsWith(LEAKAGE_NOTHING_FOUND), after.detail);
  check('A2 leakage: the shown name of a clean result is not "No data leakage found"', presentLabel(after) === 'No leakage pattern found by this check', presentLabel(after));
  const scaler = leak(['scaler = StandardScaler()\nX = scaler.fit_transform(X)', 'X_train, X_test, y_train, y_test = train_test_split(X, y)']);
  check('A2 leakage: scaler fitted before the split still caught (unchanged)', scaler.status === 'fail', scaler);
}

// ---------------------------------------------------------------- A2: try really covering the API call
{
  const py = ['import openai', 'client = openai.OpenAI()', 'def ask(q):', '    resp = client.chat.completions.create(model="x", messages=[q])', '    return resp', '', 'try:', '    print(ask("hi"))', 'except Exception as e:', '    print(e)'];
  check('A2 try: Python call outside any try → not covered', !insideTry(py, 3, true));
  const pyIn = ['def ask(q):', '    try:', '        resp = client.chat.completions.create(model="x")', '    except Exception:', '        return None'];
  check('A2 try: Python call inside try → covered', insideTry(pyIn, 2, true));
  const js = ['async function ask(q) {', '  try {', '    const r = await openai.chat.completions.create({ model: "x" });', '    return r;', '  } catch (e) { return null; }', '}'];
  check('A2 try: JS call inside try { } → covered', insideTry(js, 2, false));
  const jsOut = ['try { setup(); } catch (e) {}', 'const r = await openai.chat.completions.create({ model: "x" });'];
  check('A2 try: JS call after a closed try → not covered', !insideTry(jsOut, 1, false));
  const jsCatch = ['const r = await openai.chat.completions.create({ model: "x" })', '  .catch((e) => null);'];
  check('A2 try: .catch( on the call → covered', insideTry(jsCatch, 0, false));

  // The live zip: API call outside try/except, README runs app.py which is not in the zip, GenAI task.
  const files = [
    { path: 'chatbot.py', lines: ['import os', 'from openai import OpenAI', 'client = OpenAI(api_key=os.environ["OPENAI_API_KEY"])', 'def answer(q):', '    r = client.chat.completions.create(model="gpt", messages=[{"role": "user", "content": q}], max_tokens=200, timeout=20)', '    return r.choices[0].message.content', '', 'try:', '    print(answer(input("Q: ")))', 'except KeyboardInterrupt:', '    pass'] },
    { path: 'README.md', lines: ['# Chatbot', 'pip install openai', 'python app.py'] },
  ];
  const r = checkRepo({ kind: 'code', files, domain: 'GenAI', hasReadme: true, envCommitted: [], hasEnvExample: false, clientServerSplit: false, genaiLibraries: ['openai'], task: 'Build a small GenAI chatbot script that answers questions with an LLM. Handle API errors.', knownPaths: ['chatbot.py', 'README.md'] });
  const by = (id: string) => r.checks.find((c) => c.id === id);
  check('A2 zip: "Error handling" is not Passed when the API call is outside every try', by('error_handling')?.status === 'warn' && /outside any try/.test(by('error_handling')!.detail), by('error_handling'));
  check('A2 zip: "LLM call handling" shows error handling ✗', !!by('llm_handling') && /error handling ✗/.test(by('llm_handling')!.detail), by('llm_handling'));
  check('A2 zip: README runs app.py, which is not in the zip → needs attention', by('readme')?.status === 'warn' && /app\.py/.test(by('readme')!.detail), by('readme'));
  check('A2 zip: no web checks for a chatbot script (routes, CRUD, auth)', !by('routes') && !by('crud') && !by('auth'), r.checks.map((c) => c.id));
  check('A2 zip: the secrets check always stays', !!by('env_committed'));
  check('A2 README: a file that is there is not "missing"', missingRunFiles({ path: 'README.md', lines: ['python src/app.py'] }, ['src/app.py']).length === 0);
  check('A2 README: unknown paths (incomplete listing) → no claim', (() => {
    const x = checkRepo({ kind: 'repo', files, domain: 'GenAI', hasReadme: true, envCommitted: [], hasEnvExample: false, clientServerSplit: false, genaiLibraries: ['openai'], task: 'chatbot' });
    return x.checks.find((c) => c.id === 'readme')?.status !== 'warn' || !/not in the submission/.test(x.checks.find((c) => c.id === 'readme')!.detail);
  })());
}

// ---------------------------------------------------------------- A2: checks by task (standalone script vs web app)
{
  const script = [{ path: 'stats.py', lines: ['nums = [3, 1, 4, 1, 5]', 'print(sum(nums) / len(nums))', 'print(max(nums))', 'print(min(nums))', 'print(sorted(nums))'] }];
  const task = 'Write a Python script that prints the mean, max, min and the sorted list of the given numbers.';
  const r = runStaticChecks('code', { files: script.map((f) => ({ path: f.path, numbered: f.lines.map((l, i) => `${i + 1}| ${l}`).join('\n') })), facts: { has_readme: false }, genai: { libraries: [] } }, 'DS', task)!;
  const ids = r.checks.map((c) => c.id);
  check('A2 script: a 5-line standalone script gets no routes / 400 / middleware / README / auth checks', !['routes', 'crud', 'auth', 'validation', 'error_handling', 'readme'].some((id) => ids.includes(id)), ids);
  check('A2 script: nothing "needs attention" for it', !r.checks.some((c) => c.status === 'warn' || c.status === 'fail'), r.checks);
  check('A2 script: detected as a standalone script', r.project === 'script', r.project);
  check('A2 script: the secrets check stays', ids.includes('env_committed'), ids);
  const asked = runStaticChecks('code', { files: script.map((f) => ({ path: f.path, numbered: f.lines.map((l, i) => `${i + 1}| ${l}`).join('\n') })), facts: { has_readme: false }, genai: { libraries: [] } }, 'FSD', 'Build a REST API with Express: routes for /todos with validation and error middleware.')!;
  check('A2 script: when the task asks for an API, missing routes are still a finding', asked.checks.some((c) => c.id === 'routes' && c.status === 'warn'), asked.checks.map((c) => `${c.id}:${c.status}`));
  check('A2 webTask: "REST API" is a web task, "print the mean" is not', webTask('Build a REST API') && !webTask(task));

  const express = [
    { path: 'server/index.js', lines: ["const express = require('express')", 'const app = express()', "app.get('/todos', (req, res) => res.json([]))", "app.post('/todos', (req, res) => { if (!req.body.title) return res.status(400).json({}); res.json({}) })", "app.delete('/todos/:id', (req, res) => res.json({}))", 'app.listen(3000)'] },
    { path: 'README.md', lines: ['npm install', 'node server/index.js'] },
  ];
  const fs = checkRepo({ kind: 'repo', files: express, domain: 'FSD', hasReadme: true, envCommitted: [], hasEnvExample: false, clientServerSplit: false, genaiLibraries: [], task: 'Build a full-stack todo app with an Express API.', knownPaths: express.map((f) => f.path) });
  const fids = fs.checks.map((c) => c.id);
  check('A2 full-stack: routes, CRUD, auth, validation, errors and README still checked', ['routes', 'crud', 'auth', 'validation', 'error_handling', 'readme'].every((id) => fids.includes(id)), fids);
  check('A2 full-stack: README with a real file is a pass', fs.checks.find((c) => c.id === 'readme')?.status === 'pass', fs.checks.find((c) => c.id === 'readme'));
  const old = checkRepo({ kind: 'repo', files: express, domain: 'FSD', hasReadme: true, envCommitted: [], hasEnvExample: false, clientServerSplit: false, genaiLibraries: [] });
  check('A2 full-stack: without the task (older callers) the same web checks run', ['routes', 'crud', 'auth'].every((id) => old.checks.some((c) => c.id === id)));

  // A stored report from before this round (a script checked "as an app"): web problems hidden at read time.
  const stored = {
    kind: 'code', project: 'web', project_reason: 'no CLI or library signals, so checked as an app', total: 7, passed: 1,
    checks: [
      { id: 'structure', label: 'Structure', status: 'info', detail: 'one app folder' },
      { id: 'routes', label: 'Routes', status: 'warn', detail: 'no Express, FastAPI or Flask routes found' },
      { id: 'validation', label: 'Input validation', status: 'warn', detail: 'none found (no schema library, no 400 responses)' },
      { id: 'error_handling', label: 'Error handling', status: 'warn', detail: 'none found (no error middleware, no try/catch)' },
      { id: 'readme', label: 'README run steps', status: 'fail', detail: 'no README' },
      { id: 'env_committed', label: '.env committed', status: 'pass', detail: 'no .env file committed' },
    ],
  };
  const shown = applicableStaticReport(stored, task) as typeof stored;
  check('A2 stored: an old script report shows none of the web problems', !shown.checks.some((c) => c.status === 'warn' || c.status === 'fail') && shown.checks.length === 1, shown.checks);
  check('A2 stored: a task that asked for an API keeps them', (applicableStaticReport(stored, 'Build an Express API') as typeof stored).checks.length === 6);
}

// ---------------------------------------------------------------- A2: chips under a skill that lost marks
{
  const checks = [{ id: 'leakage', label: 'Data leakage', status: 'pass', detail: `${LEAKAGE_NOTHING_FOUND}: …` }];
  const lost = presentEvidenceChecks([{ check: 'Data leakage' }], checks, { lostMarks: true });
  check('A2 chip: a skill that lost marks shows the neutral check name, not a passing one', lost[0].check === 'Data leakage check', lost);
  const kept = presentEvidenceChecks([{ check: 'Data leakage' }], checks);
  check('A2 chip: a full-marks skill keeps the result name', kept[0].check === 'No leakage pattern found by this check', kept);
  const res = presentResultChecks({ criteria: [{ marks: 7, max_marks: 10, evidence: [{ check: 'Data leakage' }] }, { marks: 5, max_marks: 5, evidence: [{ check: 'Data leakage' }] }] }, { static: { checks } });
  check('A2 chip: the shared helper (faculty review, concerns) uses the same rule', res.criteria![0].evidence![0].check === 'Data leakage check' && res.criteria![1].evidence![0].check === 'No leakage pattern found by this check', res);
  const order = checkNotebook({ cells: [{ index: 1, type: 'code', execution_count: 1, source: '1| x = 1', outputs: [{}] }, { index: 2, type: 'code', execution_count: 2, source: '1| print(x)', outputs: [{}] }], not_run: [], errors: [], metrics: [] }, 'Clean the data');
  const oc = order.checks.find((c) => c.id === 'order')!;
  check('A2 order: "ran in order" says it is the run order only, not that outputs are right', /run order only/.test(oc.detail) && presentLabel(oc) === 'Run order: top to bottom', [oc.detail, presentLabel(oc)]);
}

// ---------------------------------------------------------------- A3: numbers that give the answer away
{
  const sec = answerSecrets({ excel: { checks: [{ kind: 'value', label: 'Total revenue 2024', expected: '11585000', found: { value: '11806400' } }] } }, null, {});
  check('A3 derived: the difference to the expected value is protected', (sec.derived ?? []).includes(221400), sec.derived);
  const t = hideAnswers('Partial: One duplicate order is left, inflating total revenue by 221,400. Your total of 11,806,400 is too high.', sec);
  check('A3 derived: "by 221,400" is cut, the meaning stays', !/221,?400/.test(t) && /One duplicate order is left, inflating total revenue\./.test(t) && /11,806,400/.test(t), t);
  check('A3 derived: the student\'s own value stays', /11,806,400/.test(t), t);
  const pct = hideAnswers('Revenue is about 1.9% too high because one order is counted twice.', sec);
  check('A3 derived: a percentage gap goes, the direction stays', !/1\.9/.test(pct) && /too high because one order is counted twice/.test(pct), pct);
  check('A3 derived: withoutDerived leaves unrelated numbers alone', withoutDerived('Row 214 has 12 items.', [221400]) === 'Row 214 has 12 items.');
  const clause = hideAnswers('Incorrect number: states ROC-AUC about 0.98, printed 0.963; no top 3 churn drivers given.', { numbers: [0.963], words: [] });
  check('A3 clause: the part without a protected value keeps its meaning', /no top 3 churn drivers given\.$/.test(clause) && !/0\.963/.test(clause) && /^Incorrect number: /.test(clause), clause);
  check('A3 clause: the replaced part still says the number is wrong', /does not match the expected result/.test(clause), clause);
  const whole = hideAnswers('Partial: Q2 shows 5350 instead of 3540.', { numbers: [3540], words: [] }, true);
  check('A3 unchanged: a sentence that is only about the value still gets the clean line', !/3540/.test(whole) && /after the deadline/.test(whole), whole);
  const none = 'Partial: the SUMIFS ignores the region filter.';
  check('A3 unchanged: text with no protected value is returned exactly', hideAnswers(none, sec) === none);
}

// ---------------------------------------------------------------- A5: blank SQL questions
{
  check('A5 words: one blank', blankQuestionsText(['Q3']) === 'Q3 is blank. You can still submit; blank questions get no marks.');
  check('A5 words: three blanks', blankQuestionsText(['Q3', 'Q4', 'Q5']) === 'Q3, Q4 and Q5 are blank. You can still submit; blank questions get no marks.');
  const schema = 'CREATE TABLE t (id INTEGER, v INTEGER);';
  const seed = 'INSERT INTO t VALUES (1, 10), (2, 20);';
  const a = { submission_type: 'sql' as const, sql_schema: schema, sql_seed: seed, question_count: 5 };
  const partial = await runQuickChecks(a, { sql_answers: ['SELECT id FROM t', 'SELECT SUM(v) FROM t', '', '', ''] } as never);
  check('A5 server: 2 answered + 3 blank is accepted (no blocking error)', partial.ok && !partial.checks.some((c) => c.level === 'error'), partial.checks);
  check('A5 server: the blank warning names Q3, Q4 and Q5', partial.checks.some((c) => c.level === 'warning' && c.text === blankQuestionsText(['Q3', 'Q4', 'Q5'])), partial.checks);
  const all = await runQuickChecks(a, { sql_answers: ['', '', '', '', ''] } as never);
  check('A5 server: all blank → "Answer at least one question."', !all.ok && all.checks.some((c) => c.level === 'error' && c.text === 'Answer at least one question.'), all.checks);
  const none = await runQuickChecks(a, {} as never);
  check('A5 server: no answers at all → blocked too', !none.ok, none.checks);
  const qs = [1, 2, 3, 4, 5].map((n) => ({ label: `Q${n}`, prompt: `q${n}`, reference_query: n === 2 ? 'SELECT SUM(v) FROM t' : 'SELECT id FROM t', order_matters: false, expected_output: null }));
  const rep = await checkSqlAnswers(schema, seed, qs as never, [{ label: 'Q1', query: 'SELECT id FROM t' }, { label: 'Q2', query: 'SELECT SUM(v) FROM t' }, { label: 'Q3', query: '' }, { label: 'Q4', query: '' }, { label: 'Q5', query: '' }]);
  const blanks = rep.results.filter((r) => r.status === 'empty');
  check('A5 engine: blank questions are not run and are "not answered" (not failed)', blanks.length === 3 && blanks.every((r) => r.chip === 'not answered' && r.got_rows === null), blanks);
  check('A5 engine: pipeline line says "not answered"', eventLine(blanks[0]) === 'Q3 · not answered', eventLine(blanks[0]));
  check('A5 engine: the answered ones matched', rep.matched === 2, rep.matched);

  // Marks: over the whole question set; 2 right of 5 never earns full Joins/Aggregation/Readability.
  const rubric = [
    { id: 'out', name: 'Correct output', description: 'Each query returns the expected rows.', max_marks: 10, levels: [] },
    { id: 'agg', name: 'Aggregation', description: 'GROUP BY and aggregates used well.', max_marks: 5, levels: [] },
    { id: 'read', name: 'Readability', description: 'Clear, formatted SQL.', max_marks: 5, levels: [] },
  ];
  const aiFull: Ai = {
    relevance: 'off_topic', relevance_note: 'Most questions are missing.', requirements: [],
    criteria: rubric.map((r) => ({ criterion_id: r.id, marks: r.max_marks, max_marks: r.max_marks, reason: 'Full: right.', lost_because: '', evidence: [{ question: 'Q1' }], confidence: 'high' as const })),
    total: 20, strengths: [], improvements: [], confidence: 'high',
    flags: [{ type: 'suspicious', detail: 'Three answers are blank.' }],
  };
  const out = postprocess({
    ai: aiFull, rubric, index: { files: {}, questions: ['Q1', 'Q2', 'Q3', 'Q4', 'Q5'], sheets: {}, pages: 0, samples: 0 }, latePenaltyPct: 0, engineRan: true, fallbackUsed: false, cutRatio: 0,
    questionStatus: { Q1: 'match', Q2: 'match', Q3: 'empty', Q4: 'empty', Q5: 'empty' },
    work: { blank: { labels: ['Q3', 'Q4', 'Q5'], total: 5 } },
  } as never);
  const m = Object.fromEntries(out.criteria.map((c) => [c.criterion_id, c.marks]));
  check('A5 marks: no skill gets full marks with 3 of 5 blank (2/5 share)', m.out === 4 && m.agg === 2 && m.read === 2, m);
  check('A5 marks: blanks alone are not off-topic and not a suspicious flag', out.relevance === 'relevant' && !out.flags.some((f) => f.type === 'off_topic' || f.type === 'suspicious'), [out.relevance, out.flags]);
  const typed = postprocess({
    ai: { ...aiFull, relevance: 'relevant', flags: [] }, rubric, index: { files: {}, questions: ['Q1', 'Q2', 'Q3', 'Q4', 'Q5'], sheets: {}, pages: 0, samples: 0 }, latePenaltyPct: 0, engineRan: true, fallbackUsed: false, cutRatio: 0,
    questionStatus: { Q1: 'match', Q2: 'match', Q3: 'match', Q4: 'match', Q5: 'match' },
    work: { hardcoded: { labels: ['Q5'], total: 5 } },
  } as never);
  check('A5 unchanged: the hardcoded-answer rule still takes its share (4/5)', typed.criteria.find((c) => c.criterion_id === 'out')!.marks === 8, typed.criteria);
}

// ---------------------------------------------------------------- A6: sheet names
{
  const task = ['On the Sales sheet, enter formulas in E2 and F2.', 'Add a sheet called Summary and put the totals there.', 'Use the Data sheet for lookups.'];
  check('A6 sheets: "Sales" is named but missing; "Summary" is created by the student; "Data" exists', JSON.stringify(missingSheets(task, DATASET_SHEETS)) === JSON.stringify(['Sales']), missingSheets(task, DATASET_SHEETS));
  check('A6 sheets: the warning text', sheetWarnings(task, DATASET_SHEETS)[0] === 'Your instructions mention a sheet called Sales, but the workbook has Data.', sheetWarnings(task, DATASET_SHEETS));
  check('A6 sheets: "sheet named Orders" is caught too', missingSheets(['Open the sheet named Orders and clean it.'], DATASET_SHEETS).includes('Orders'));
  check('A6 sheets: "create a new sheet Pivot" is not a warning', missingSheets(['Create a new Pivot sheet with a pivot table.'], DATASET_SHEETS).length === 0);
  check('A6 sheets: correct instructions → no warning', sheetWarnings(['On the Data sheet, enter formulas in E2.'], DATASET_SHEETS).length === 0);
}

// ================================================================ PART B
// ---------------------------------------------------------------- B1: rounding asked for, not found
{
  check('B1: "rounded to 2 decimals" + no ROUND → fact', roundingMissing('Average order value per region, rounded to 2 decimals.', 'SELECT region, AVG(amount) FROM orders GROUP BY region'));
  check('B1: ROUND present → no fact', !roundingMissing('Average per region, rounded to 2 decimal places.', 'SELECT region, ROUND(AVG(amount), 2) FROM orders GROUP BY region'));
  check('B1: printf present → no fact', !roundingMissing('Show it to 2 decimal places.', "SELECT printf('%.2f', AVG(amount)) FROM orders"));
  check('B1: no rounding asked → no fact', !roundingMissing('Total revenue per region.', 'SELECT region, SUM(amount) FROM orders GROUP BY region'));
  const schema = 'CREATE TABLE t (id INTEGER, v REAL);';
  const seed = 'INSERT INTO t VALUES (1, 10.0), (2, 20.0);';
  const qs = [{ label: 'Q1', prompt: 'Average v, rounded to 2 decimals.', reference_query: 'SELECT ROUND(AVG(v), 2) FROM t', order_matters: false, expected_output: null }];
  const rep = await checkSqlAnswers(schema, seed, qs as never, [{ label: 'Q1', query: 'SELECT AVG(v) FROM t' }]);
  const r = rep.results[0];
  check('B1 engine: the output still matches (no automatic deduction)', r.status === 'match' && rep.matched === 1, r);
  check('B1 engine: the fact is in the summary the AI and faculty read', r.rounding_missing === true && r.summary.includes('Rounding asked for, not found in Q1.'), r.summary);
  const rep2 = await checkSqlAnswers(schema, seed, qs as never, [{ label: 'Q1', query: 'SELECT ROUND(AVG(v), 2) FROM t' }]);
  check('B1 engine: a rounded query gets no fact', !rep2.results[0].rounding_missing && !rep2.results[0].summary.includes('Rounding'), rep2.results[0].summary);
}

// ---------------------------------------------------------------- B6: the same evidence chip once
{
  const ev = [
    { page: 2, visual: 'Key insights text box', quote: '' },
    { page: 2, visual: 'Key insights text box', quote: 'Revenue grew 12%' },
    { page: 3, visual: 'Key insights text box', quote: 'other' },
    { file: 'app.py', line_start: 4, line_end: 4, quote: 'a' },
    { file: 'app.py', line_start: 9, line_end: 9, quote: 'b' },
  ];
  const u = uniqueEvidence(ev) as typeof ev;
  check('B6: the repeated page 2 chip is shown once (keeps the quote)', u.filter((e) => e.page === 2).length === 1 && u.find((e) => e.page === 2)!.quote === 'Revenue grew 12%', u);
  check('B6: different findings are not merged (page 3, two lines)', u.length === 4, u);
}

// ---------------------------------------------------------------- B9: file errors from the real limits
{
  const MB = 1024 * 1024;
  check('B9: big ZIP', tooBigText('project.zip', 'zip', 32 * MB, 10 * MB) === 'This ZIP is 32 MB. The limit is 10 MB. Remove node_modules, build files or datasets and upload again.', tooBigText('project.zip', 'zip', 32 * MB, 10 * MB));
  check('B9: big notebook', tooBigText('a.ipynb', 'ipynb', 12 * MB, 10 * MB).endsWith('Clear very large outputs, but keep the ones your answers need.'));
  check('B9: big PDF / image', tooBigText('d.pdf', 'pdf', 30 * MB, 20 * MB).endsWith('Export a smaller PDF or smaller screenshots.') && tooBigText('s.png', 'png', 30 * MB, 20 * MB).endsWith('Export a smaller PDF or smaller screenshots.'));
  check('B9: wrong type', wrongTypeText({ exts: ['ipynb'], label: 'one .ipynb notebook' }, 'py') === 'This assignment needs an .ipynb notebook. You selected a .py file.', wrongTypeText({ exts: ['ipynb'], label: 'x' }, 'py'));
  const MIME: Record<string, string> = { pdf: 'application/pdf', zip: 'application/zip', py: 'text/x-python' };
  const f = (name: string, size = 100) => ({ originalname: name, mimetype: MIME[name.split('.').pop()!] ?? 'application/octet-stream', size, buffer: Buffer.from(name.endsWith('.pdf') ? '%PDF-1.4\n%%EOF' : 'x') });
  const nb = await runQuickChecks({ submission_type: 'notebook' } as never, { files: [f('model.py')] } as never);
  check('B9 server: a .py on a notebook assignment says what is needed', nb.checks.some((c) => c.level === 'error' && c.text.includes('This assignment needs an .ipynb notebook. You selected a .py file.')), nb.checks);
  const two = await runQuickChecks({ submission_type: 'dashboard' } as never, { files: [f('a.pdf'), f('b.pdf')], insights_text: 'x' } as never);
  check('B9 server: two PDFs → "Upload one PDF only. Remove the extra file."', two.checks.some((c) => c.level === 'error' && c.text === 'Upload one PDF only. Remove the extra file.'), two.checks);
  const big = await runQuickChecks({ submission_type: 'code' } as never, { files: [f('project.zip', 500 * MB)] } as never);
  check('B9 server: a big ZIP gets the ZIP advice, not the notebook advice', big.checks.some((c) => c.level === 'error' && c.text.includes('Remove node_modules')) && !big.checks.some((c) => /notebook/i.test(c.text)), big.checks);
}

// ================================================================ Round 14.1
// ---------------------------------------------------------------- 1: the live oversampling cell
{
  const cells = (srcs: string[]) => srcs.map((s, i) => ({ cell: i + 1, type: 'code' as const, lines: s.split('\n'), execution_count: i + 1, has_outputs: true }));
  const leak = (srcs: string[]) => dsChecks(cells(srcs), { not_run: [], errors: [], metrics: [] }).checks.find((c) => c.id === 'leakage')!;
  const live = leak([
    'import pandas as pd\nfrom sklearn.model_selection import train_test_split',
    [
      'churned = X[y == 1].sample((y == 0).sum(), replace=True, random_state=42)',
      'Xb = pd.concat([X[y == 0], churned]); yb = pd.Series([0] * (y == 0).sum() + [1] * len(churned))',
      'X_train, X_test, y_train, y_test = train_test_split(Xb, yb.values, test_size=0.2, random_state=42)',
    ].join('\n'),
  ]);
  check('14.1 #1: the live cell (nested brackets in .sample, followed through concat) → leakage found', live.status !== 'pass' && /resampl/i.test(live.detail), live);
  const multi = leak([
    'import pandas as pd\nfrom sklearn.model_selection import train_test_split',
    'churned = X[y == 1].sample(\n    (y == 0).sum(),\n    replace=True,\n    random_state=42,\n)\nXb = pd.concat([X[y == 0], churned])\nyb = pd.Series([0] * (y == 0).sum() + [1] * len(churned))',
    'X_train, X_test, y_train, y_test = train_test_split(\n    Xb, yb.values, test_size=0.2\n)',
  ]);
  check('14.1 #1: the same call over several lines → leakage found', multi.status !== 'pass', multi);
  const after = leak([
    'import pandas as pd\nfrom sklearn.model_selection import train_test_split',
    'X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, random_state=42)',
    'churned = X_train[y_train == 1].sample((y_train == 0).sum(), replace=True, random_state=42)\nXb = pd.concat([X_train[y_train == 0], churned])',
  ]);
  check('14.1 #1: resampling only the training part after the split → no flag', after.status === 'pass', after);
  const noReplace = leak([
    'from sklearn.model_selection import train_test_split',
    'small = df.sample(frac=0.5, random_state=1)',
    'X_train, X_test, y_train, y_test = train_test_split(small.drop(columns="y"), small.y)',
  ]);
  check('14.1 #1: a plain .sample without replace=True is not resampling', noReplace.status === 'pass', noReplace);
}

// ---------------------------------------------------------------- 2: blank SQL cap rounding, confidence, words
{
  const rubric = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, name: `Skill ${id}`, description: 'SQL skill.', max_marks: 2, levels: [] }));
  const ai: Ai = {
    relevance: 'relevant', relevance_note: '', requirements: [],
    criteria: rubric.map((r) => ({ criterion_id: r.id, marks: 2, max_marks: 2, reason: 'Right on the answered questions.', lost_because: '', evidence: [{ question: 'Q1' }], confidence: 'high' as const })),
    total: 10, strengths: [], improvements: [], confidence: 'high', flags: [],
  };
  const base = { ai, rubric, index: { files: {}, questions: ['Q1', 'Q2', 'Q3', 'Q4', 'Q5'], sheets: {}, pages: 0, samples: 0 }, latePenaltyPct: 0, engineRan: true, fallbackUsed: false, cutRatio: 0 };
  const out = postprocess({ ...base, questionStatus: { Q1: 'match', Q2: 'empty', Q3: 'empty', Q4: 'match', Q5: 'empty' }, work: { blank: { labels: ['Q2', 'Q3', 'Q5'], total: 5 } } } as never);
  check('14.1 #2: 2 of 5 answered on a 2-mark skill → cap 0.8 rounds to 1 (not 0.5)', out.criteria.every((c) => c.marks === 1), out.criteria.map((c) => c.marks));
  check('14.1 #2: blanks alone keep high confidence when the written queries ran and were checked', out.confidence === 'high', [out.confidence, out.confidence_reasons]);
  check('14.1 #2: the words', out.criteria[0].lost_because === 'Q2, Q3 and Q5 were not answered, so they earn no marks here.', out.criteria[0].lost_because);
  const errored = postprocess({ ...base, questionStatus: { Q1: 'match', Q2: 'empty', Q3: 'empty', Q4: 'error', Q5: 'empty' }, work: { blank: { labels: ['Q2', 'Q3', 'Q5'], total: 5 } } } as never);
  check('14.1 #2: a written query that errored still lowers confidence (not only blanks)', errored.confidence !== 'high', errored.confidence);
  const typed = postprocess({ ...base, questionStatus: { Q1: 'match', Q2: 'match', Q3: 'match', Q4: 'match', Q5: 'match' }, work: { hardcoded: { labels: ['Q2', 'Q3', 'Q5'], total: 5 } } } as never);
  check('14.1 #2 unchanged: the typed-in cap still rounds down (0.8 → 0.5)', typed.criteria.every((c) => c.marks === 0.5), typed.criteria.map((c) => c.marks));
  check('14.1 #2: blankCapWhy wording', blankCapWhy(['Q3']) === 'Q3 was not answered, so it earns no marks here');
  check('14.1 #2: stored old wording reads the new way for students', blankCapText('Marks capped by code: Q2, Q3, Q5 were not answered, so they earn nothing here; only the other 2 of 5 queries count.') === 'Q2, Q3 and Q5 were not answered, so they earn no marks here.', blankCapText('Marks capped by code: Q2, Q3, Q5 were not answered, so they earn nothing here; only the other 2 of 5 queries count.'));
  check('14.1 #2: typed-in cap wording is left alone', blankCapText('Marks capped by code: Q5 returns typed-in values instead of reading the tables, so it earns nothing here.').startsWith('Marks capped by code: Q5 returns'));
}

// ---------------------------------------------------------------- 4: only the number goes
{
  const sec = answerSecrets({ excel: { checks: [{ kind: 'value', label: 'Average order value', expected: '54389.67', found: { value: '54389.67' } }] } }, null, {});
  const faculty = 'Average order value in Calc!I4 is typed in as 54389.67 instead of a formula.';
  check('14.1 #4: the number is cut, the meaning stays', hideAnswers(faculty, sec) === 'Average order value in Calc!I4 is typed in instead of a formula.', hideAnswers(faculty, sec));
  const point = 'The expected average order value of 54389.67 was not reached.';
  check('14.1 #4: a sentence whose point is the expected value still gets the clean line', !hideAnswers(point, sec).includes('54389') && hideAnswers(point, sec) !== 'The expected average order value was not reached.', hideAnswers(point, sec));
}

// ---------------------------------------------------------------- 5: seed data never gets "Same file"
{
  const fixtures = await loadFixtures();
  const withHash = [...fixtures.values()].filter((f: any) => f.bundle?.checks?.hash || f.submission?.checks?.hash).length;
  const withFlag = [...fixtures.values()].filter((f: any) => JSON.stringify(f).includes('same_file') || JSON.stringify(f).includes('Same file as')).length;
  check(`14.1 #5: no recorded fixture (${fixtures.size}) carries a work hash, so Reset cannot match seed students`, withHash === 0, withHash);
  check('14.1 #5: no recorded fixture carries a "Same file" flag (queue buckets come from the stored flags)', withFlag === 0, withFlag);
  const stripped = seedChecks({ hash: { work: 'abc' }, sql: { matched: 1 } } as any);
  check('14.1 #5: the seed writes checks without the hash even if a fixture is re-recorded', !('hash' in stripped) && stripped.sql.matched === 1, stripped);
}

// ================================================================ Round 14.2
{
  const { typedInMatches, typedInLine, typedInFlag, withTypedInFlag } = await import('../lib/typedIn.js');
  const { queueRank, queueBucket } = await import('../routes/review.js');
  const { resetConfirmed } = await import('../routes/admin.js');
  const { facultyNote, lightenReview } = await import('../seed/replay.js');
  const { STORIES } = await import('../seed/plan.js');

  // #1 typed-in answers whose outputs match
  const results = [1, 2, 3, 4, 5].map((n) => ({ label: `Q${n}`, status: 'match' }));
  const criteria = [
    { marks: 2, max_marks: 4, reason: 'Q1, Q3 and Q4 compute the answer. Q2 and Q5 hard-code the expected customer names in the WHERE clause instead of deriving them, so they earn no credit.', lost_because: '' },
    { marks: 2, max_marks: 2, reason: 'Joins are right.', lost_because: '' },
  ];
  const typed = typedInMatches(criteria, results);
  check('14.2 #1: Q2 and Q5 (matching, but typed in per the AI) are named', JSON.stringify(typed) === '["Q2","Q5"]', typed);
  check('14.2 #1: the summary line', typedInLine(typed) === 'Q2 and Q5 match, but the answers look typed in, so they earned no credit.', typedInLine(typed));
  check('14.2 #1: no typed-in words → nothing named', typedInMatches([{ marks: 3, max_marks: 4, reason: 'Q2 misses the 2024 filter.' }], results).length === 0);
  check('14.2 #1: "no values are hard-coded in Q2" does not count', typedInMatches([{ marks: 3, max_marks: 4, reason: 'No values are hard-coded in Q2; Q4 misses a filter.' }], results).length === 0);
  check('14.2 #1: a full-marks criterion never names a question', typedInMatches([{ marks: 4, max_marks: 4, reason: 'Q2 hard-codes nothing; well done.' }], results).length === 0);
  const flag = typedInFlag(typed);
  check('14.2 #1: reuses the hardcoded-output flag, reason "Outputs match, but Q2 and Q5 look typed in"', flag.type === 'hardcoded_output' && flag.detail.startsWith('Outputs match, but Q2 and Q5 look typed in'), flag);
  const row = { status: 'ai_draft_ready', confidence: 'high', has_ai: true, scheduled: false, injection: false, flags: withTypedInFlag([], criteria, results) };
  check('14.2 #1: a stored high-confidence draft with typed-in answers goes to "Needs a closer look" (not bulk release)', queueBucket(row as never) === 'closer_look', queueBucket(row as never));
  check('14.2 #1: the flag is added once', withTypedInFlag(row.flags, criteria, results).length === 1);
  const pp = postprocess({
    ai: { relevance: 'relevant', relevance_note: '', requirements: [], criteria: [{ criterion_id: 'c', marks: 2, max_marks: 4, reason: criteria[0].reason, lost_because: 'Q2 and Q5 are hard-coded.', evidence: [{ question: 'Q2' }], confidence: 'high' }], total: 2, strengths: [], improvements: [], confidence: 'high', flags: [] },
    rubric: [{ id: 'c', name: 'Query correctness', description: 'Correct results.', max_marks: 4, levels: [] }],
    index: { files: {}, questions: ['Q1', 'Q2', 'Q3', 'Q4', 'Q5'], sheets: {}, pages: 0, samples: 0 }, latePenaltyPct: 0, engineRan: true, fallbackUsed: false, cutRatio: 0,
    questionStatus: { Q1: 'match', Q2: 'match', Q3: 'match', Q4: 'match', Q5: 'match' },
  } as never);
  check('14.2 #1: new evaluations carry the flag (and are not high confidence)', pp.flags.some((f) => f.type === 'hardcoded_output' && f.detail.startsWith('Outputs match')) && pp.confidence !== 'high', [pp.flags, pp.confidence]);

  // #3 reset needs the typed word on the server too
  check('14.2 #3: reset refused without { confirm: "RESET" }', !resetConfirmed(undefined) && !resetConfirmed({}) && !resetConfirmed({ confirm: 'reset' }) && resetConfirmed({ confirm: 'RESET' }));

  // #4 seed: specific, distinct notes; Riya light review; Abhishek's reason and place
  const used = new Set<string>();
  const n1 = facultyNote(false, 0.5, [{ question: 'Q3' }], 'Took off {amount} more: {where} is the core of this skill and it is not fully right.', used);
  const n2 = facultyNote(false, 0.5, [{ question: 'Q4' }], 'Took off {amount} more: {where} is the core of this skill and it is not fully right.', used);
  check('14.2 #4b: two notes on one result never repeat, and name the place', n1 !== n2 && n1.includes('Q3') && n2.includes('Q4') && !/Stricter than the AI/.test(n1 + n2), [n1, n2]);
  check('14.2 #4b: the amount reads right', facultyNote(true, 1, [{ sheet: 'Sales', cell: 'E2' }], '', new Set()).includes('a mark') && facultyNote(true, 1, [{ sheet: 'Sales', cell: 'E2' }], '', new Set()).includes('Sales!E2'));
  const heavy = {
    criteria: [
      { marks: 1.5, ai_marks: 2.5, max_marks: 4, edited: true, faculty_note: 'x', evidence: [{ question: 'Q2' }] },
      { marks: 0.5, ai_marks: 1, max_marks: 2, edited: true, faculty_note: 'x', evidence: [{ question: 'Q2' }] },
      { marks: 2, ai_marks: 2, max_marks: 2, edited: false, faculty_note: '', evidence: [] },
    ],
    edits: 2, total: 4,
  };
  const light = lightenReview(heavy);
  check('14.2 #4a: light review = AI marks except one skill, half a mark, specific note', light.edits === 1 && light.criteria[0].marks === 2 && light.criteria[1].marks === 1 && light.criteria[0].faculty_note.includes('Q2') && light.total === 5, light);
  check('14.2 #4a: Riya\'s SQL check-in is a light review; Harish untouched (positive, no edits)', !!STORIES['Riya Sharma'].lightReview?.includes('sqlq') && !!STORIES['Harish Kumar'].positive && !STORIES['Harish Kumar'].lightReview);
  check('14.2 #4c: Abhishek\'s reason is about the file', STORIES['Abhishek Mohanty'].manualReason?.nb === "The notebook file is damaged, so it couldn't be opened after 3 tries.");
  const manualFile = queueRank({ status: 'needs_manual_review', confidence: null, flags: [], manual_review_reason: STORIES['Abhishek Mohanty'].manualReason!.nb });
  const ours = queueRank({ status: 'needs_manual_review', confidence: null, flags: [], manual_review_reason: "We couldn't read this submission after 3 tries because of a problem on our side." });
  const medium = queueRank({ status: 'ai_draft_ready', confidence: 'medium', flags: [] });
  const high = queueRank({ status: 'ai_draft_ready', confidence: 'high', flags: [] });
  check('14.2 #4c: a damaged student file sorts last among "closer look" rows (after medium, before ready); our failures stay near the top', manualFile > medium && manualFile < high && ours < medium, [ours, medium, manualFile, high]);
  check('14.2 #4c: bucket unchanged (still "Needs a closer look", so counts stay 5 ready / 4 closer look)', queueBucket({ status: 'needs_manual_review', confidence: null, flags: [], has_ai: false, scheduled: false, injection: false } as never) === 'closer_look');
}

// ================================================================ Round 14.3: Overview domains and score bands
{
  const { bandOf, scoreBands, domainRows, scoreBandsByDomain, summarize } = await import('../lib/metrics.js');
  check('14.3 bands: edges have no gap for decimals', [0, 39.99, 40, 59.99, 60, 74.99, 75, 89.99, 90, 100].map(bandOf).join(',') === '0,0,1,1,2,2,3,3,4,4', [0, 39.99, 40, 59.99, 60, 74.99, 75, 89.99, 90, 100].map(bandOf));
  const now = new Date('2026-12-22T12:00:00Z');
  const past = '2026-12-01T00:00:00Z';
  const pair = (o: Record<string, unknown>) => ({
    assignment_id: 'a1', title: 'A', created_by: null, total_marks: 10, deadline: past, cohort_id: 'da1', student_id: 's1', student_name: 'S', enrolled_at: '2026-01-01T00:00:00Z',
    removed_at: null, deactivated_at: null, submission_id: null, sub_cohort_id: null, status: null, is_late: false, submitted_at: null, ready_at: null, total_final: null,
    released_at: null, release_at: null, ai_changed: null, ...o,
  }) as never;
  const released = (student: string, cohort: string, assignment: string, marks: number, late = false) =>
    pair({ assignment_id: assignment, student_id: student, cohort_id: cohort, sub_cohort_id: cohort, submission_id: `${assignment}-${student}`, status: 'released', total_final: marks, is_late: late, submitted_at: past, released_at: past });
  const batches = [{ id: 'da1', domain: 'DA' }, { id: 'ds1', domain: 'DS' }];
  const pairs = [
    released('s1', 'da1', 'a1', 3.95), released('s2', 'da1', 'a1', 6), released('s3', 'da1', 'a1', 9.5, true),
    // a2 is shared by DA and DS; s4 is in both batches: one result
    released('s4', 'da1', 'a2', 8), released('s4', 'ds1', 'a2', 8),
    pair({ assignment_id: 'a2', student_id: 's5', cohort_id: 'ds1', submission_id: 'x', sub_cohort_id: 'ds1', status: 'ai_draft_ready', submitted_at: past }),
    pair({ assignment_id: 'a2', student_id: 's6', cohort_id: 'ds1' }),
  ];
  const all = scoreBandsByDomain(batches, pairs, now);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  check('14.3 bands: "All" counts the shared result once (4 released results)', sum(all.all) === 4 && JSON.stringify(all.all) === '[1,0,1,1,1]', all.all);
  check('14.3 bands: each domain counts its own (DA 4, DS 1)', sum(all.DA) === 4 && sum(all.DS) === 1 && sum(all.FSD) === 0, all);
  check('14.3 bands: the five bars add up to the released results of the filter', sum(all.all) === summarize(pairs, now).released && sum(all.DS) === summarize(pairs.filter((p: any) => p.cohort_id === 'ds1'), now).released);
  const rows = domainRows(batches, pairs, [], now);
  const da = rows.find((r) => r.domain === 'DA')!;
  const ds = rows.find((r) => r.domain === 'DS')!;
  check('14.3 domains: four rows in order DA, DS, FSD, GenAI', rows.map((r) => r.domain).join(',') === 'DA,DS,FSD,GenAI');
  check('14.3 domains: DA numbers (2 assignments, 4 of 4 submitted, 1 late, 0 waiting)', da.assignments === 2 && da.submitted === 4 && da.expected === 4 && da.late === 1 && da.waiting === 0, da);
  check('14.3 domains: DS (shared assignment counted here too; 1 waiting; 2 of 3 submitted)', ds.assignments === 1 && ds.waiting === 1 && ds.submitted === 2 && ds.expected === 3, ds);
  check('14.3 domains: no data → nulls, not 0% (the client shows "–")', rows[2].assignments === 0 && rows[2].average === null && rows[2].submission_rate === null && rows[2].weakest === null, rows[2]);
  check('14.3 domains: waiting equals the Overview rule (summarize) per domain', ds.waiting === summarize(pairs.filter((p: any) => p.cohort_id === 'ds1'), now).waiting);
  check('14.3 scoreBands empty', JSON.stringify(scoreBands([], now)) === '[0,0,0,0,0]');
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
