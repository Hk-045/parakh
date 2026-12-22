// Round 12D: pure checks (no database): check labels agree with their result (#6), and results stored before this
// round read the same as new ones when GenAI samples came without their PDF (#5). Run: npm run test:round12d -w server
const { presentCheck, presentEvidenceChecks, presentLabel } = await import('../lib/checkLabels.js');
const { presentUncheckedSamples, samplesWereUnchecked, isSampleCriterion, hedgeSampleClaims, samplesUncheckedLine, sampleFacts } = await import('../engines/evaluate/samples.js');

let failures = 0;
let passes = 0;
function check(label: string, ok: boolean, detail = '') {
  if (ok) passes++;
  else failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok ? '' : `  (${detail})`}`);
}

// ---- #6 label polarity
const env = (status: string, detail: string) => presentCheck({ id: 'env_committed', label: '.env committed', status, detail });
check('.env pass → "No .env file committed" (chip agrees with "no .env file committed; .env.example present")', env('pass', 'no .env file committed; .env.example present').label === 'No .env file committed');
check('.env fail → ".env file committed"', env('fail', '.env is in the repository').label === '.env file committed');
check('.env not run → neutral "Environment file check"', env('na', '').label === 'Environment file check');
// Round 14 A2: the pass name says what the check looked at, never "No data leakage found".
check('leakage pass with a real check → "No leakage pattern found by this check"', presentCheck({ label: 'Data leakage', status: 'pass', detail: 'no leakage pattern: preprocessing and models are fitted after the split' }).label === 'No leakage pattern found by this check');
const absent = presentCheck({ label: 'Data leakage', status: 'pass', detail: 'no fit before the split found' });
check('absence of evidence is never "passed": nothing fitted → "Could not verify" + neutral name', absent.status === 'unverified' && absent.label === 'Data leakage check', JSON.stringify(absent));
check('leakage warn/fail → "Possible data leakage"', presentLabel({ label: 'Data leakage', status: 'fail' }) === 'Possible data leakage' && presentLabel({ label: 'Data leakage', status: 'warn' }) === 'Possible data leakage');
check('notebook errors pass → "No errors in outputs"; fail → "Errors in outputs"; unverified → neutral', presentLabel({ label: 'Errors in outputs', status: 'pass' }) === 'No errors in outputs' && presentLabel({ label: 'Errors in outputs', status: 'fail' }) === 'Errors in outputs' && presentLabel({ label: 'Errors in outputs', status: 'unverified' }) === 'Errors in outputs check');
check('excel formula checks agree with their state', presentLabel({ label: 'Typed numbers', status: 'pass' }) === 'No typed numbers in formula columns' && presentLabel({ label: 'Typed numbers', status: 'warn' }) === 'Typed numbers in formula columns' && presentLabel({ label: 'Hardcoded numbers', status: 'pass' }) === 'No hardcoded numbers in formulas');
check('secrets: a finding reads "Possible secret found — value hidden" (never the value)', presentLabel({ label: 'Secrets', status: 'fail' }) === 'Possible secret found — value hidden');
check('prompt injection / SQL hardcoded / missing files have both states', presentLabel({ label: 'Prompt injection', status: 'pass' }) === 'No hidden instructions found' && presentLabel({ label: 'Hardcoded output', status: 'fail' }) === 'Answer entered manually' && presentLabel({ label: 'Missing files', status: 'fail' }) === 'Files missing');
check('neutral names stay ("Error handling", "Auth", "README run steps")', ['Error handling', 'Auth', 'README run steps'].every((l) => presentLabel({ label: l, status: 'pass' }) === l));
check('status words stay distinct (pass / fail / warn / unverified / skipped / na are kept)', ['pass', 'fail', 'warn', 'unverified', 'skipped', 'na'].every((s) => presentCheck({ label: 'Auth', status: s, detail: 'x' }).status === s));
const ev = presentEvidenceChecks([{ check: '.env committed' }, { file: 'a.js' }, { check: 'Auth' }], [{ label: '.env committed', status: 'pass', detail: 'no .env file committed' }, { label: 'Auth', status: 'pass' }]);
check('evidence chips citing a check use the same agreeing name', ev[0].check === 'No .env file committed' && ev[2].check === 'Auth' && !('check' in ev[1]), JSON.stringify(ev));
check('evidence citing an unknown check with a problem name → neutral, never a false finding', presentEvidenceChecks([{ check: '.env committed' }], [])[0].check === 'Environment file check');

// ---- #5 stored results (before this round) read the same as new ones
const stored = {
  criteria: [
    { criterion_id: 'e', name: 'Evidence it works', marks: 8, max_marks: 8, reason: 'Full: exactly 3 samples are in the submit form. The off-topic question gets the exact refusal string, which shows the guardrail working. The answers were not checked against the PDF (PDF not submitted).', notes: ['answers not checked against the PDF (PDF not submitted)'], confidence: 'medium' },
    { criterion_id: 'r', name: 'Retrieval pipeline', marks: 9, max_marks: 10, reason: 'Partial: chunks split words. A unit test checks the overlap.', notes: [], confidence: 'high' },
  ],
  strengths: ['The sample set covers both grounded, cited answers and a correct out-of-document refusal.', 'A unit test checks the overlap.'],
  confidence_reasons: ['the sample answers were not checked against the PDF (PDF not submitted)'],
};
const samples = [{ input: 'refund?', output: 'Within 30 days [page 2].' }, { input: 'who approves?', output: 'department head [page 4]' }, { input: 'weather?', output: "I can't find that in the document." }];
check('older result is recognised as "samples unchecked"', samplesWereUnchecked(stored));
const shown = presentUncheckedSamples(stored, samples, isSampleCriterion);
const all = JSON.stringify(shown);
check('stored: the plain sentence replaces the old one', shown.criteria[0].reason.endsWith('Three examples were submitted with citations. Their accuracy could not be checked because the source PDF was not included.') && !/PDF not submitted/.test(all), shown.criteria[0].reason);
check('stored: no claim of the app working or of verified answers', !/shows the guardrail working|grounded|a correct out-of-document/.test(all) && /an out-of-document refusal/.test(shown.strengths[0]), all.slice(0, 400));
check('stored: marks, confidence and other skills untouched', shown.criteria[0].marks === 8 && shown.criteria[0].confidence === 'medium' && shown.criteria[1].reason === stored.criteria[1].reason && shown.strengths[1] === 'A unit test checks the overlap.');
check('stored: the confidence reason and note use the new wording', shown.confidence_reasons[0] === 'the source PDF was not included, so the sample answers could not be checked' && shown.criteria[0].notes[0] === shown.confidence_reasons[0]);
check('applying it twice changes nothing more', JSON.stringify(presentUncheckedSamples(shown, samples, isSampleCriterion).criteria[0].reason) === JSON.stringify(shown.criteria[0].reason));
check('a result with the PDF is not touched', !samplesWereUnchecked({ criteria: [{ reason: 'Full: answers match the PDF pages.', notes: [] }], confidence_reasons: [] }));
check('sample count and citations are read from the pairs', JSON.stringify(sampleFacts(samples)) === '{"count":3,"cited":true}' && samplesUncheckedLine(1, false) === 'One example was submitted. Its accuracy could not be checked because the source PDF was not included.');
check('hedging leaves sentences that are not about samples alone', hedgeSampleClaims('A unit test shows the overlap works.') === 'A unit test shows the overlap works.', hedgeSampleClaims('A unit test shows the overlap works.'));

// ---- #17 a file-sharing link where the repository link belongs
{
  const { cloudHost } = await import('../submissions/checks.js');
  check('Google Drive / Docs links are named', cloudHost('https://drive.google.com/file/d/abc/view?usp=sharing') === 'Google Drive' && cloudHost('https://docs.google.com/document/d/x') === 'Google Drive');
  check('OneDrive / SharePoint / Dropbox links are named', cloudHost('https://1drv.ms/f/s!abc') === 'OneDrive' && cloudHost('https://contoso.sharepoint.com/:f:/x') === 'OneDrive' && cloudHost('https://www.dropbox.com/s/x') === 'Dropbox');
  check('GitHub and junk are not', cloudHost('https://github.com/a/b') === null && cloudHost('not a url') === null && cloudHost('https://evil.com/drive.google.com') === null);
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
