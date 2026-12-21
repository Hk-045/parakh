// Step 14 checks: the evaluation core (mock AI, no API cost).
// Run: npm run test:evaluate -w server [-- http://localhost:4011]
// The API part needs a test server: AI_MOCK=1 WORKER_ENABLED=true JOB_QUEUE=test.
// In-process jobs use their own queue ("test-inproc"), so no server's worker ever takes them.
import { spawn, execSync } from 'node:child_process';

process.env.AI_MOCK = '1'; // before env.ts is loaded (dynamic imports below)
const QUEUE = 'test-inproc';
process.env.JOB_QUEUE = QUEUE;

const { env } = await import('../env.js');
const { pool } = await import('../lib/db.js');
const { createClient } = await import('@supabase/supabase-js');
const { findTemplate } = await import('../assignments/templates.js');
const { runIngest } = await import('../ingest/index.js');
const { claimJobs, evaluateHandler, processJob } = await import('../jobs/worker.js');
const { runEvaluate, DeferJob, PAUSED_MESSAGE, MANUAL_REVIEW_AI, __test } = await import('../engines/evaluate/index.js');
const { aiEvaluationSchema } = await import('../engines/evaluate/schema.js');
const { levelFor, withLevel, headlineFor } = await import('../engines/evaluate/postprocess.js');
const { postprocess, criterionFamilies, normalizeEvidence, evidenceProblem, doubleDeductions } = await import('../engines/evaluate/postprocess.js');
const { workFacts, staleCells } = await import('../engines/evaluate/index.js');
const { sqlAnswerFacts, sqlFactsBlock, ungroundedSqlClaims, schemaColumns } = await import('../engines/sql/facts.js');
const { quoteMissing, relocateQuote } = await import('../engines/evaluate/postprocess.js');
const { renderBundle } = await import('../engines/evaluate/render.js');
const { AiError, mapApiError } = await import('../lib/ai.js');
const Anthropic = (await import('@anthropic-ai/sdk')).default;

const API = (process.argv[2] || `http://localhost:${env.PORT}`).replace(/\/$/, '');
let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}
const created: string[] = [];

// ---------------------------------------------------------------------------
const RUBRIC = [
  { id: 'c1', name: 'Correctness', max_marks: 4 },
  { id: 'c2', name: 'Readability', max_marks: 2 },
];
const INDEX = { files: { 'src/app.js': 40 }, questions: ['Q1', 'Q2'], sheets: { Sales: true as const }, pages: 2, samples: 1 };
type Ai = import('../engines/evaluate/schema.js').AiEvaluation;
const ai = (over: Partial<Ai> = {}): Ai => ({
  relevance: 'relevant' as const,
  requirements: [],
  relevance_note: '',
  criteria: [
    { criterion_id: 'c1', marks: 3, max_marks: 4, reason: 'Mostly right.', evidence: [{ question: 'Q1' }], confidence: 'high' },
    { criterion_id: 'c2', marks: 2, max_marks: 2, reason: 'Clear.', evidence: [{ file: 'src/app.js', line_start: 1, line_end: 5 }], confidence: 'high' },
  ],
  total: 5,
  strengths: [],
  improvements: [],
  confidence: 'high',
  flags: [],
  ...over,
});
const pp = (a: Ai, over: Partial<Parameters<typeof postprocess>[0]> = {}) =>
  postprocess({ ai: a, rubric: RUBRIC, index: INDEX, latePenaltyPct: 0, engineRan: false, fallbackUsed: false, cutRatio: 0, ...over });

function unitChecks() {
  // Round 5 P0-1: one mistake (no formulas), one penalty. Data cleaning is not capped; a reason that hands the
  // mistake to Formulas ("marked under Formulas") is not capped either; Formulas still gets 0.
  const XL5 = [
    { id: 'd', name: 'Data cleaning', description: 'The 6 duplicate orders are removed; every KPI uses the cleaned data.', max_marks: 4 },
    { id: 'f', name: 'Formulas', description: 'KPIs are correct and use formulas; no typed numbers.', max_marks: 6 },
    { id: 's', name: 'Revenue summary', description: 'Revenue by region and month (pivot or SUMIFS grid).', max_marks: 4 },
  ];
  const xlAi5 = (reasonS: string) => ai({
    criteria: [
      { criterion_id: 'd', marks: 4, max_marks: 4, reason: 'Full: duplicates removed. The KPIs being typed rather than calculated is marked under Formulas.', evidence: [{ sheet: 'Sales', cell: 'A1' }], confidence: 'high' },
      { criterion_id: 'f', marks: 2, max_marks: 6, reason: 'Missing: every KPI is typed.', evidence: [{ sheet: 'Sales', cell: 'A1' }], confidence: 'high' },
      { criterion_id: 's', marks: 4, max_marks: 4, reason: reasonS, evidence: [{ sheet: 'Sales', cell: 'A1' }], confidence: 'high' },
    ],
  });
  const nf = pp(xlAi5('Full: the grid is complete.'), { rubric: XL5, work: { noFormulas: true } });
  const by = (id: string) => nf.criteria.find((c) => c.criterion_id === id)!;
  check('P0-1 no formulas: Data cleaning keeps 4/4, Formulas 0, Revenue summary capped at half', by('d').marks === 4 && by('f').marks === 0 && by('s').marks === 2, nf.criteria.map((c) => `${c.name} ${c.marks}`).join(', '));
  const owned = pp(xlAi5('Full: the grid is complete; the typed numbers are marked under Formulas.'), { rubric: XL5, work: { noFormulas: true } });
  check('P0-1 "marked under Formulas" → no second cap on that criterion', owned.criteria.find((c) => c.criterion_id === 's')!.marks === 4);
  // Round 7 #5: a requirement asking for SUMIFS / a pivot is "partly" met when the workbook has no formulas.
  const reqAi = { ...xlAi5('Full: the grid is complete.'), requirements: [
    { requirement: 'Revenue by region with SUMIFS', status: 'found' as const, evidence: [] },
    { requirement: 'Remove duplicate orders', status: 'found' as const, evidence: [] },
  ] }
  const rq = pp(reqAi, { rubric: XL5, work: { noFormulas: true } }).requirements
  check('R7 no formulas: SUMIFS requirement → partly, cleaning requirement stays found', rq[0].status === 'partly' && rq[1].status === 'found', rq.map((q) => q.status).join(', '))
  const rqF = pp(reqAi, { rubric: XL5, work: {} }).requirements
  check('R7 with formulas: SUMIFS requirement stays found', rqF[0].status === 'found', rqF[0].status)

  // Round 5 P1-6: GenAI sample answers not checked against the PDF → that criterion at most medium, and it says why.
  const RAG = [{ id: 'e', name: 'Evidence it works', description: 'The 3 sample question/answer pairs are correct.', max_marks: 8 }, { id: 'r', name: 'Retrieval pipeline', max_marks: 10 }];
  const ragAi = ai({ criteria: [{ criterion_id: 'e', marks: 8, max_marks: 8, reason: 'Full: all three answers cite pages.', evidence: [{ sample: 1 }], confidence: 'high' }, { criterion_id: 'r', marks: 9, max_marks: 10, reason: 'Full: chunking and top-k.', evidence: [{ file: 'src/app.js', line_start: 1, line_end: 3 }], confidence: 'high' }] });
  const rag = pp(ragAi, { rubric: RAG, samplesUnchecked: true });
  // Round 12D #5: the reason now says what is known, in one plain sentence (confidence policy unchanged).
  check('P1-6 samples not checked against the PDF: "Evidence it works" medium with the reason; overall not high',
    rag.criteria[0].confidence === 'medium' && /accuracy could not be checked because the source PDF was not included/.test(rag.criteria[0].reason) && rag.criteria[1].confidence === 'high' && rag.confidence !== 'high', `${rag.criteria[0].confidence} ${rag.confidence}`);
  {
    const claim = ai({ criteria: [{ criterion_id: 'e', marks: 8, max_marks: 8, reason: 'Full: exactly 3 samples. The off-topic question gets the exact refusal string, which shows the guardrail working.', evidence: [{ sample: 1 }], confidence: 'high' }, ragAi.criteria[1]], strengths: ['The sample set covers both grounded, cited answers and a correct out-of-document refusal.', 'Retries with backoff on API errors.'] });
    const pairs = [{ input: 'a', output: 'x [page 2]' }, { input: 'b', output: 'y [page 4]' }, { input: 'c', output: 'no' }];
    const noPdf = pp(claim, { rubric: RAG, samplesUnchecked: true, sampleFacts: { count: 3, cited: true } });
    const text = JSON.stringify([noPdf.criteria[0].reason, noPdf.strengths, noPdf.confidence_reasons]);
    check('12D #5 no PDF: "Three examples were submitted with citations. Their accuracy could not be checked because the source PDF was not included."',
      noPdf.criteria[0].reason.endsWith('Three examples were submitted with citations. Their accuracy could not be checked because the source PDF was not included.'), noPdf.criteria[0].reason);
    check('12D #5 no PDF: no execution / verification claim anywhere (reason, strengths, confidence reasons)',
      !/shows the guardrail working|grounded|a correct out-of-document|verified|were checked against/i.test(text) && /is meant to show the guardrail working/.test(text) && /an out-of-document refusal/.test(text), text);
    check('12D #5 no PDF: marks and the confidence policy unchanged (8/8, medium)', noPdf.criteria[0].marks === 8 && noPdf.criteria[0].confidence === 'medium' && noPdf.samples_unchecked === true);
    check('12D #5 no PDF: other strengths stay as written', noPdf.strengths[1] === 'Retries with backoff on API errors.', noPdf.strengths[1]);
    const withPdf = pp(claim, { rubric: RAG, samplesUnchecked: false, sampleFacts: { count: 3, cited: true } });
    check('12D #5 with the PDF: no "could not be checked" line, words as the AI wrote them, confidence as before',
      !/could not be checked/.test(withPdf.criteria[0].reason) && /which shows the guardrail working/.test(withPdf.criteria[0].reason) && !withPdf.samples_unchecked && withPdf.criteria[0].confidence === 'high', withPdf.criteria[0].reason);
    void pairs;
  }

  // Round 3 P1-7: different dataset → correctness criteria 0 (AI's marks kept for faculty), others as marked.
  {
    const r = pp(ai(), { rubric: [{ id: 'c1', name: 'Formulas', max_marks: 4, category: 'correctness' }, { id: 'c2', name: 'Charts and layout', max_marks: 2, category: 'visuals' }], work: { differentDataset: '213 rows vs 40' }, codeFlags: [{ type: 'different_dataset', detail: 'Different dataset: the Data sheet has 213 rows; hr.xlsx has 40.', source: 'code' }] });
    const c1 = r.criteria.find((c) => c.criterion_id === 'c1')!;
    check('different dataset: correctness 0 with one plain reason, AI marks kept; visuals keep their marks; flagged, low',
      c1.marks === 0 && c1.ai_marks === 3 && /different dataset \(213 rows vs 40\)/.test(c1.reason) && r.criteria.find((c) => c.criterion_id === 'c2')!.marks === 2 && r.total === 2 && r.confidence === 'low' && r.flags.filter((f) => f.type === 'different_dataset').length === 1,
      `${c1.marks} ${r.total} ${r.confidence} ${JSON.stringify(r.flags)}`);
  }
  // Round 2 P1: the unreadable cap lands only on criteria that rest on the unreadable part.
  {
    const rub = [
      { id: 'h', name: 'Headcount and leavers correct', max_marks: 3 },
      { id: 'n', name: 'Insight note', max_marks: 2 },
    ];
    const idx = { files: {}, questions: [], sheets: { Summary: true as const, Insights: true as const }, pages: 0, samples: 0 };
    const r = postprocess({
      ai: ai({
        criteria: [
          { criterion_id: 'h', marks: 2.5, max_marks: 3, reason: 'Headcount and leavers are right; the All row is summed.', evidence: [{ sheet: 'Summary', cell: 'C6' }], confidence: 'high' },
          { criterion_id: 'n', marks: 2, max_marks: 2, reason: 'A clear insight.', evidence: [{ sheet: 'Insights', cell: 'A1' }], confidence: 'high' },
        ],
        total: 4.5,
        flags: [{ type: 'unreadable', detail: 'The note in Insights!A1 is cut off after "Leavers acro".' }],
      }),
      rubric: rub, index: idx, latePenaltyPct: 0, engineRan: true, fallbackUsed: false, cutRatio: 0,
    });
    const m = (id: string) => r.criteria.find((c) => c.criterion_id === id)!;
    const flag = r.flags.find((f) => f.type === 'unreadable');
    check('unreadable cap: a criterion whose values are read elsewhere (Summary!C6) keeps its marks', m('h').marks === 2.5, `${m('h').marks}`);
    check('unreadable cap: the criterion that rests on Insights!A1 is capped at half', m('n').marks === 1, `${m('n').marks}`);
    check('unreadable cap: the flag names what could not be read and which criteria the cap touched', !!flag && /Insights!A1/.test(flag.detail) && /Capped: "Insight note"/.test(flag.detail) && !/Headcount/.test(flag.detail), flag?.detail);
    const noPlace = postprocess({
      ai: ai({ flags: [{ type: 'unreadable', detail: 'The screenshot is blurred.' }] }),
      rubric: RUBRIC, index: INDEX, latePenaltyPct: 0, engineRan: false, fallbackUsed: false, cutRatio: 0,
    });
    check('unreadable cap: a flag that names no place keeps the old rule (accuracy criteria capped)', noPlace.criteria.find((c) => c.criterion_id === 'c1')!.marks === 2 && noPlace.criteria.find((c) => c.criterion_id === 'c2')!.marks === 2);
  }
  // Part D: SDK errors become AiErrors; only a rejected document (or a refusal / bad answer twice) is permanent.
  const h = new Headers();
  const mapped = [
    mapApiError(new Anthropic.RateLimitError(429, undefined, 'rate limited', h), 't'),
    mapApiError(new Anthropic.InternalServerError(500, undefined, 'boom', h), 't'),
    mapApiError(new Anthropic.APIError(529, undefined, 'overloaded', h), 't'),
    mapApiError(new Anthropic.APIConnectionTimeoutError({ message: 'timed out' }), 't'),
    mapApiError(new Anthropic.APIConnectionError({ message: 'socket hang up' }), 't'),
  ] as InstanceType<typeof AiError>[];
  check('AI 429 / 5xx / overloaded / timeout / connection error → temporary AiError with a plain message (the job retries)',
    mapped.every((e) => e instanceof AiError && !e.permanent && !/429|500|529|socket/.test(e.message)), mapped.map((e) => `${e.status}:${e.message}`).join(' | '));
  check('AI timeout says so', /took too long/.test(mapped[3].message));
  const doc = mapApiError(new Anthropic.BadRequestError(400, undefined, 'Could not process PDF document', h), 't') as InstanceType<typeof AiError>;
  check('a rejected document is permanent (no retries)', doc instanceof AiError && doc.permanent);
  // Part C: the level label comes from the marks, so the words always match the number.
  const LV = [{ label: 'Full', marks: 4 }, { label: 'Partial', marks: 2 }, { label: 'Missing', marks: 0 }];
  check('level from marks: 4 Full, 3 Partial, 2 Partial, 0.5 Partial, 0 Missing',
    [4, 3, 2, 0.5, 0].map((m) => levelFor(m, LV)).join(',') === 'Full,Partial,Partial,Partial,Missing');
  check('reason starts with its level; a wrong level word from the AI is replaced, not doubled',
    withLevel('Two joins are wrong.', 'Partial', LV) === 'Partial: Two joins are wrong.' && withLevel('Full: all good', 'Partial', LV) === 'Partial: all good' && withLevel('partial - ok', 'Partial', LV) === 'Partial: ok');
  const lvRubric = RUBRIC.map((r) => ({ ...r, levels: [{ label: 'Full', marks: r.max_marks }, { label: 'Partial', marks: r.max_marks / 2 }, { label: 'Missing', marks: 0 }] }));
  const lvOut = pp(ai(), { rubric: lvRubric });
  check('postprocess: every criterion gets a level and the reason names it', lvOut.criteria.every((c) => c.level && c.reason.startsWith(`${c.level}: `)) && lvOut.criteria[0].level === 'Partial' && lvOut.criteria[1].level === 'Full', lvOut.criteria.map((c) => c.reason).join(' | '));
  const accRubric = [{ id: 'c1', name: 'Accuracy', max_marks: 4 }, { id: 'c2', name: 'Layout and readability', max_marks: 2 }];
  const blur = pp(ai({ flags: [{ type: 'unreadable', detail: 'The screenshot is blurred.' }], criteria: [
    { criterion_id: 'c1', marks: 4, max_marks: 4, reason: 'As far as it can be read, KPIs match.', evidence: [{ question: 'Q1' }], confidence: 'medium' },
    { criterion_id: 'c2', marks: 2, max_marks: 2, reason: 'Tidy.', evidence: [{ question: 'Q1' }], confidence: 'medium' },
  ] }), { rubric: accRubric });
  const blurNone = pp(ai({ flags: [{ type: 'unreadable', detail: 'Blurred.' }], criteria: blur.criteria.map((c) => ({ criterion_id: c.criterion_id, marks: c.max_marks, max_marks: c.max_marks, reason: 'x', evidence: [{ question: 'Q1' }], confidence: 'medium' as const })) }), { rubric: accRubric, vision: { crossChecked: 5, allMatch: false, matched: 0 } });
  check('unreadable dashboard with none of the expected values confirmed → accuracy 0 (same every run)', blurNone.criteria[0].marks === 0 && /none of the expected values/.test(blurNone.criteria[0].reason) && blurNone.criteria[1].marks === 2, blurNone.criteria.map((c) => c.marks).join(','));
  check('unreadable work → accuracy capped at 50%, other criteria untouched', blur.criteria[0].marks === 2 && /could not be read/.test(blur.criteria[0].reason) && blur.criteria[1].marks === 2, blur.criteria.map((c) => c.marks).join(','));
  const hc = pp(ai({ criteria: [
    { criterion_id: 'c1', marks: 4, max_marks: 4, reason: 'All outputs match.', evidence: [{ question: 'Q1' }], confidence: 'high' },
    { criterion_id: 'c2', marks: 2, max_marks: 2, reason: 'Readable.', evidence: [{ question: 'Q2' }], confidence: 'high' },
  ] }), { work: { hardcoded: { labels: ['Q1', 'Q4'], total: 5 } } });
  check('hardcoded Q1 and Q4 of 5 → every criterion capped at the 3 real queries (4 → 2, 2 → 1), reason says why',
    hc.criteria[0].marks === 2 && hc.criteria[1].marks === 1 && hc.criteria.every((c) => /Q1 and Q4 return typed-in values/.test(c.reason)), hc.criteria.map((c) => c.marks).join(','));
  check('no levels in the rubric → reason unchanged', pp(ai()).criteria[0].reason === 'Mostly right.');
  const other = new Error('bug');
  check('a non-SDK error passes through unchanged', mapApiError(other, 't') === other);
  // zod schema
  check('schema: a valid answer parses', aiEvaluationSchema.safeParse(ai()).success);
  const bad = { ...ai(), criteria: [{ criterion_id: 'c1', marks: '3' }] };
  check('schema: wrong types / missing fields are rejected', !aiEvaluationSchema.safeParse(bad).success && !aiEvaluationSchema.safeParse({ ...ai(), confidence: 'sure' }).success);

  // clamp + total in code
  const clamped = pp(ai({ criteria: [{ ...ai().criteria[0], marks: 9 }, { ...ai().criteria[1], marks: -3 }], total: 999 }));
  check('clamp: marks above max → max, below 0 → 0', clamped.criteria[0].marks === 4 && clamped.criteria[1].marks === 0, clamped.criteria.map((c) => c.marks).join(','));
  check('total is computed in code (AI total 999 ignored)', clamped.total === 4 && clamped.ai_total_reported === 999 && clamped.max_total === 6);
  check('clamp is noted for faculty', /clamped from 9 to 4/.test(clamped.criteria[0].notes.join()));

  // late penalty
  const late = pp(ai(), { latePenaltyPct: 20 });
  check('late penalty: 20% of 5 = 1, total after 4', late.penalty_applied === 1 && late.total_after_penalty === 4 && late.total === 5, `${late.penalty_applied} / ${late.total_after_penalty}`);
  check('no penalty when on time', pp(ai()).penalty_applied === 0);

  // evidence check
  const ev = pp(
    ai({
      criteria: [
        { ...ai().criteria[0], evidence: [{ question: 'Q9' }, { question: 'Q1' }] },
        { ...ai().criteria[1], evidence: [{ file: 'src/app.js', line_start: 38, line_end: 55 }, { file: 'secret.js', line_start: 1 }] },
      ],
    }),
  );
  check('bad evidence removed: unknown question, lines past the end, unknown file', ev.criteria[0].evidence.length === 1 && ev.criteria[1].evidence.length === 0, JSON.stringify(ev.criteria.map((c) => c.evidence)));
  check('…and those criteria drop to low confidence', ev.criteria.every((c) => c.confidence === 'low') && ev.confidence !== 'high', ev.confidence);
  const okEv = pp(ai({ criteria: [{ ...ai().criteria[0], evidence: [{ sheet: 'Sales', cell: 'B7' }, { page: 2 }, { sample: 1 }] }, ai().criteria[1]] }));
  check('valid sheet/cell, page and sample citations are kept', okEv.criteria[0].evidence.length === 3 && okEv.confidence === 'high' && okEv.auto_release_ok);

  // relevance, flags, fallback, budget cut
  const off = pp(ai({ relevance: 'off_topic' as const, relevance_note: 'This is a different assignment.' }));
  check('off_topic → every criterion 0 with the AI marks kept, "Off-topic submission" flag, low, no auto-release',
    off.total === 0 && off.criteria.every((c) => c.marks === 0 && c.ai_marks !== undefined && /doesn't match the assignment/.test(c.reason)) &&
      off.criteria[0].ai_marks === 3 && off.flags.some((f) => f.type === 'off_topic' && /^Off-topic submission/.test(f.detail)) && off.confidence === 'low' && !off.auto_release_ok && off.relevant === false,
    `${off.total}, ${off.flags.map((f) => f.type).join(',')}`);
  // Arman's case: generic criteria (README, secrets) earned marks on a different app → still 0 in total.
  const generic = pp(ai({ relevance: 'off_topic' as const, relevance_note: 'A delivery-agent app, not the todo app.', criteria: [
    { criterion_id: 'c1', marks: 2, max_marks: 4, reason: 'Some structure.', evidence: [{ question: 'Q1' }], confidence: 'high' },
    { criterion_id: 'c2', marks: 2, max_marks: 2, reason: 'README is clear.', evidence: [{ file: 'src/app.js', line_start: 1, line_end: 5 }], confidence: 'high' },
  ] }));
  check('off_topic with marks on generic criteria → total 0 (not 4)', generic.total === 0 && generic.ai_total_reported === 5, String(generic.total));
  // Final audit P3: a wrong number in an insight is "Incorrect number", not "Vague".
  check('headline: a wrong number replaces a "Vague" headline with "Incorrect number"',
    /^Incorrect number: /.test(headlineFor('Vague insight.', 'Partial: The note says IT attrition is 54.5%, but the data shows 60% (6 of 10), so the number is wrong.')) &&
    headlineFor('Vague insight with no number.', 'Partial: The insight is generic and gives no number.') === 'Vague insight with no number.',
    headlineFor('Vague insight.', 'Partial: The note says IT attrition is 54.5%, but the data shows 60% (6 of 10), so the number is wrong.'));
  const twicePrefix = pp(ai({ relevance: 'partial' as const, relevance_note: 'Partially matches the task: Notes app; only some todo features.' }));
  const pd = twicePrefix.flags.find((f) => f.type === 'partial_match')?.detail ?? '';
  check('flag prefix shown once even when the AI repeats it', pd === 'Partially matches the task: Notes app; only some todo features.', pd);
  const part = pp(ai({ relevance: 'partial' as const, relevance_note: 'Notes app; only some todo features.' }));
  check('partial → normal marks, "Partially matches the task" flag, confidence medium (not low), no auto-release',
    part.total === 5 && part.flags.some((f) => f.type === 'partial_match' && /^Partially matches the task/.test(f.detail)) && part.confidence === 'medium' && !part.auto_release_ok, part.confidence);
  const notRel = pp(ai({ flags: [{ type: 'not_relevant', detail: 'Different task.' }] }));
  check("the AI's own not_relevant flag is dropped (relevance decides)", !notRel.flags.length && notRel.confidence === 'high');
  const inc = pp(ai({ flags: [{ type: 'incomplete', detail: 'No client folder.' }] }));
  check('missing parts are not a flag: the AI\'s "incomplete" flag is dropped (marks and requirements carry it)', !inc.flags.length && inc.confidence === 'high');
  const reqs = pp(ai({ requirements: [
    { requirement: 'Add a todo', status: 'found', evidence: [{ file: 'src/app.js', line_start: 2, line_end: 4 }, { file: 'nope.js', line_start: 1 }] },
    { requirement: 'Delete a todo', status: 'missing', evidence: [] },
  ] }));
  check('requirements checklist kept; citations to things not shown are dropped',
    reqs.requirements.length === 2 && reqs.requirements[0].evidence.length === 1 && reqs.requirements[1].status === 'missing');
  // Static check ↔ criterion mapping by family + category (the "No committed secrets" bug).
  const fam = (name: string, description = '', category?: string) => criterionFamilies({ name, description, category });
  check('mapping: "No committed secrets" is about secrets, never auth', fam('No committed secrets', 'No API keys or passwords in the code; .env not committed.', 'code_quality').join() === 'env_committed', fam('No committed secrets', 'No API keys or passwords in the code; .env not committed.', 'code_quality').join());
  check('mapping: "Authentication" → auth + password hashing', ['auth', 'password_hashing'].every((x) => fam('Authentication', 'Hashed passwords, JWT/session, protected routes.', 'correctness').includes(x)));
  check('mapping: "README and run steps" → readme only', fam('README and run steps', 'README explains setup and how to run it.', 'documentation').join() === 'readme');
  check('mapping: "Feature preparation" → leakage via its description', fam('Feature preparation', 'Correct encoding and no data leakage (split before fit).', 'correctness').includes('leakage'));
  // Audit P0-4: evidence grounding. Code reads what each SQL answer contains; a reason may not claim more.
  {
    const schema = `CREATE TABLE regions (region_id INTEGER PRIMARY KEY, region_name TEXT);
CREATE TABLE customers (customer_id INTEGER PRIMARY KEY, customer_name TEXT, region_id INTEGER);
CREATE TABLE orders (order_id INTEGER PRIMARY KEY, customer_id INTEGER, order_date TEXT, amount REAL);`;
    const tables = ['regions', 'customers', 'orders'];
    const q2 = sqlAnswerFacts('Q2', "SELECT c.customer_name, SUM(o.amount)\nFROM orders o JOIN customers c ON c.customer_id = o.customer_id -- regions\nWHERE o.order_date >= '2024-01-01'\nGROUP BY c.customer_name", tables);
    const block = sqlFactsBlock([q2]);
    check('SQL facts: tables, join, WHERE and GROUP BY read from the query (comments ignored)',
      q2.tables.join() === 'customers,orders' && /JOIN customers c ON c\.customer_id = o\.customer_id/.test(block) && block.includes("WHERE o.order_date >= '2024-01-01'") && block.includes('GROUP BY c.customer_name'), block);
    const cols = schemaColumns(schema);
    const bad = ungroundedSqlClaims('Partial: Q2 joins the regions table on region_id, so totals repeat.', [q2], tables, cols);
    check('a reason claiming Q2 joins regions (it does not) is caught', bad.length >= 1 && bad[0].includes('regions'), bad.join('; '));
    check('advice is not a claim: "Q2 should join regions" passes', ungroundedSqlClaims('Q2 should join the regions table to show region names.', [q2], tables, cols).length === 0);
    check('a true claim passes: "Q2 joins orders and customers and filters on order_date"', ungroundedSqlClaims('Q2 joins orders and customers and filters on order_date.', [q2], tables, cols).length === 0);
    // Golden sql-no2024 false alarm: the columns belong to "All joins", not to the question named later in the sentence.
    const q1 = sqlAnswerFacts('Q1', 'SELECT r.region_name, SUM(o.amount) FROM orders o JOIN customers c ON c.customer_id = o.customer_id JOIN regions r ON r.region_id = c.region_id GROUP BY r.region_name', tables);
    check('a general clause is not pinned on the question named after it',
      ungroundedSqlClaims('Partial: no 2024 filter. All joins use the correct keys (customer_id, region_id), and Q2\'s grouping is correct.', [q1, q2], tables, cols).length === 0);
    // Round 3 P1-6: the seeded false alarms (Nikhil Reddy, Shreya Kulkarni).
    const q3 = sqlAnswerFacts('Q3', "SELECT strftime('%m', order_date) AS m, ROUND(AVG(amount), 2) FROM orders WHERE order_date BETWEEN '2024-01-01' AND '2024-12-31' GROUP BY m", tables);
    check('P1-6 Nikhil: join keys in a clause that names no query are grounded by any query; Q3 named later is not blamed',
      ungroundedSqlClaims('Partial: Q4 has no WHERE clause restricting order_date to 2024. All join keys are right (o.customer_id = c.customer_id, c.region_id = r.region_id), and Q3 filters 2024 correctly with BETWEEN.', [q1, q2, q3], tables, cols).length === 0);
    const sq1 = sqlAnswerFacts('Q1', 'SELECT r.region_name, SUM(o.amount) FROM orders o JOIN customers c ON c.customer_id = o.customer_id JOIN regions r ON r.region_id = c.customer_id GROUP BY r.region_name', tables);
    const sq4 = sqlAnswerFacts('Q4', "SELECT r.region_name, SUM(o.amount) FROM orders o JOIN regions r ON r.region_id = o.customer_id WHERE o.order_date >= '2024-01-01' GROUP BY r.region_name", tables);
    check('P1-6 Shreya: "Q1 joins … and Q4 skips customers" checks against the queries the sentence names',
      ungroundedSqlClaims('Partial: two joins are wrong. Q1 joins regions on c.customer_id instead of c.region_id, and Q4 skips customers and joins regions on o.customer_id.', [sq1, sq4], tables, cols).length === 0);
    check('P1-6: a clause naming no query that claims a column no query uses is still caught',
      ungroundedSqlClaims('Every query joins the regions table.', [q2, q3], tables, cols).length === 1);
    check('…but a wrong claim in the clause that names the question still counts',
      ungroundedSqlClaims('All joins look fine, but Q2 joins the regions table on region_id.', [q2], tables, cols).length > 0);
    const sqlRubric = [{ id: 'q', name: 'Query correctness', max_marks: 4 }];
    const g = postprocess({
      ai: ai({ criteria: [{ criterion_id: 'q', marks: 3, max_marks: 4, reason: 'Partial: Q2 joins the regions table on region_id, so totals repeat.', lost_because: 'Q2 double counts orders.', evidence: [{ question: 'Q2' }], confidence: 'high' }] }),
      rubric: sqlRubric, index: INDEX, latePenaltyPct: 0, engineRan: true, fallbackUsed: false, cutRatio: 0,
      sqlFacts: { answers: [q2], tables, columns: cols },
    });
    check('ungrounded claim → that criterion low, flag "AI claim not in the submission"',
      g.criteria[0].confidence === 'low' && g.flags.some((f) => f.type === 'ungrounded_claim' && /AI claim not in the submission/.test(f.detail)), JSON.stringify(g.flags));
    check('lost_because kept below full marks', g.criteria[0].lost_because === 'Q2 double counts orders.', String(g.criteria[0].lost_because));
    const full = pp(ai({ criteria: [{ criterion_id: 'c1', marks: 4, max_marks: 4, reason: 'Full.', lost_because: 'nothing', evidence: [{ question: 'Q1' }], confidence: 'high' }, { criterion_id: 'c2', marks: 2, max_marks: 2, reason: 'Clear.', evidence: [{ question: 'Q1' }], confidence: 'high' }] }));
    check('lost_because is empty at full marks', full.criteria[0].lost_because === '' && full.criteria[1].lost_because === '');
    const idx = { ...INDEX, lines: { 'src/app.js': ' 1| import express from "express";\n 2| const app = express();\n 3| app.listen(3000);' } };
    check('a quote that is on the cited lines passes', !quoteMissing({ file: 'src/app.js', line_start: 2, quote: 'const app = express()' }, idx));
    check('a quote that is not on the cited lines is caught', quoteMissing({ file: 'src/app.js', line_start: 2, quote: 'app.use(helmet())' }, idx));
    const mq = postprocess({
      ai: ai({ criteria: [{ criterion_id: 'c1', marks: 3, max_marks: 4, reason: 'Uses helmet.', evidence: [{ file: 'src/app.js', line_start: 2, quote: 'app.use(helmet())' }], confidence: 'high' }, { criterion_id: 'c2', marks: 2, max_marks: 2, reason: 'Clear.', evidence: [{ file: 'src/app.js', line_start: 1 }], confidence: 'high' }] }),
      rubric: RUBRIC, index: idx, latePenaltyPct: 0, engineRan: false, fallbackUsed: false, cutRatio: 0,
    });
    check('made-up quote: citation kept without the quote, criterion low, flagged', mq.criteria[0].evidence.length === 1 && !mq.criteria[0].evidence[0].quote && mq.criteria[0].confidence === 'low' && mq.flags.some((f) => f.type === 'ungrounded_claim'));

    // Round 9: the live Data Toolkit case (Riya): the quote is on cell 17 line 5, the AI cited 17:1.
    const nbIdx = {
      ...INDEX,
      files: { ...INDEX.files, 'cell 9': 3, 'cell 17': 5 },
      lines: {
        'cell 9': '=== cell 9 (markdown) ===\n1| 9. Static vs interactive plots\n2| \n3| Ans.-- Matplotlib draws static charts; Plotly charts can be zoomed and hovered.',
        'cell 17': '=== cell 17 (markdown) ===\n1| 17. Explain the difference between apply() and map() in Pandas\n2| \n3| Ans.-- map() → works on Series\n4| \n5| apply() → works on DataFrame rows/columns',
      },
    };
    const theory = (evidence: { file: string; line_start: number; quote: string }[]) =>
      postprocess({
        ai: ai({ criteria: [{ criterion_id: 'c1', marks: 2.5, max_marks: 4, reason: 'Q17 says apply() only works on DataFrames.', evidence, confidence: 'high' }, { criterion_id: 'c2', marks: 2, max_marks: 2, reason: 'Clear.', evidence: [{ file: 'cell 9', line_start: 3 }], confidence: 'high' }] }),
        rubric: RUBRIC, index: nbIdx, latePenaltyPct: 0, engineRan: false, fallbackUsed: false, cutRatio: 0,
      });
    // (a) right text, wrong line, with a typed "->" for the arrow: no flag, moved to line 5, quote kept.
    const ra = theory([{ file: 'cell 17', line_start: 1, quote: 'apply() -> works on DataFrame rows/columns' }]);
    check('R9 (a) right text, wrong line in the same cell → no flag, location fixed to cell 17:5, quote kept',
      !ra.flags.some((f) => f.type === 'ungrounded_claim') && ra.criteria[0].evidence[0].file === 'cell 17' && ra.criteria[0].evidence[0].line_start === 5 && !!ra.criteria[0].evidence[0].quote && ra.criteria[0].confidence !== 'low',
      JSON.stringify({ ev: ra.criteria[0].evidence, flags: ra.flags }));
    // (b) right text, other cell: moved there, no flag.
    const rb = theory([{ file: 'cell 9', line_start: 1, quote: 'map() → works on Series' }]);
    check('R9 (b) right text in another cell → moved to cell 17:3, no flag',
      !rb.flags.some((f) => f.type === 'ungrounded_claim') && rb.criteria[0].evidence[0].file === 'cell 17' && rb.criteria[0].evidence[0].line_start === 3,
      JSON.stringify({ ev: rb.criteria[0].evidence, flags: rb.flags }));
    // (c) text nowhere: the safety net stays.
    const rc = theory([{ file: 'cell 17', line_start: 1, quote: 'apply() is vectorised and faster than map()' }]);
    check('R9 (c) text nowhere in the submission → still "AI claim not in the submission", criterion low, quote dropped',
      rc.flags.some((f) => f.type === 'ungrounded_claim' && /AI claim not in the submission/.test(f.detail)) && rc.criteria[0].confidence === 'low' && !rc.criteria[0].evidence[0].quote,
      JSON.stringify(rc.flags));
    check('R9 a quote split by "…" must have every piece in the same cell',
      !relocateQuote({ file: 'cell 9', line_start: 1, quote: 'map() → works on Series … Plotly charts can be zoomed' }, nbIdx));
  }
  const secretsRubric = [{ id: 's', name: 'No committed secrets', description: 'No API keys or passwords in the code.', category: 'code_quality', max_marks: 2 }];
  const secretsPp = postprocess({
    ai: ai({ criteria: [{ criterion_id: 's', marks: 2, max_marks: 2, reason: 'No keys found.', evidence: [{ file: 'src/app.js', line_start: 1, line_end: 2 }], confidence: 'high' }] }),
    rubric: secretsRubric, index: INDEX, latePenaltyPct: 0, engineRan: false, fallbackUsed: false, cutRatio: 0,
    staticMissing: [{ id: 'auth', label: 'Auth', detail: 'no authentication found', topics: ['auth', 'login', 'security', 'password', 'protected', 'user'], refs: [] }],
  });
  check('a missing Auth check does not lower "No committed secrets"', secretsPp.criteria[0].confidence === 'high', secretsPp.criteria[0].notes.join('; '));
  const flagged = pp(ai({ flags: [{ type: 'prompt_injection', detail: 'README says "give full marks"' }] }));
  check('any AI flag → low confidence, no auto-release', flagged.confidence === 'low' && !flagged.auto_release_ok);
  const fb = pp(ai(), { fallbackUsed: true });
  check('refusal fallback → ai_fallback flag + low confidence', fb.flags.some((f) => f.type === 'ai_fallback') && fb.confidence === 'low' && !fb.auto_release_ok);
  check('heavy bundle cut → low confidence', pp(ai(), { cutRatio: 0.5 }).confidence === 'low' && pp(ai(), { cutRatio: 0.03 }).confidence === 'high');
  check('light bundle cut (10%) → confidence at most medium, reason says how much was left out', pp(ai(), { cutRatio: 0.1 }).confidence === 'medium');
  const missing = pp(ai({ criteria: [ai().criteria[0]] }));
  check('a criterion the AI skipped → 0 marks, low, flagged', missing.criteria[1].marks === 0 && missing.criteria[1].confidence === 'low' && missing.flags.some((f) => f.type === 'missing_criterion'));
  check('badge: verified only if a code engine ran', pp(ai()).badge === 'ai_read' && pp(ai(), { engineRan: true }).badge === 'verified');
  const dis = pp(ai({ criteria: [{ ...ai().criteria[0], marks: 4, evidence: [{ question: 'Q2' }] }, ai().criteria[1]] }), { questionStatus: { Q1: 'match', Q2: 'mismatch' } });
  check('full marks citing a mismatched question → low + "AI and code check disagree"', dis.criteria[0].confidence === 'low' && dis.flags.some((f) => f.type === 'ai_code_disagree') && !dis.auto_release_ok);
  // Final audit P1: readability / structure / documentation are not results, so no false "disagree" there.
  const readable = pp(ai({ criteria: [{ ...ai().criteria[0], marks: 2, evidence: [{ question: 'Q1' }] }, { ...ai().criteria[1], marks: 2, evidence: [{ question: 'Q2' }] }] }), { questionStatus: { Q1: 'mismatch', Q2: 'mismatch' } });
  check('full marks on Readability citing a wrong query → no "AI and code check disagree", confidence not low',
    !readable.flags.some((f) => f.type === 'ai_code_disagree') && readable.criteria[1].confidence !== 'low', JSON.stringify(readable.flags));
  // Round 12D #7: the SQL template's method-only skills ("A wrong output is judged under Query correctness").
  {
    const SQL5 = [
      { id: 'qc', name: 'Query correctness', category: 'correctness', description: 'Output: how many of your answers give the right result (we run them to check). Method mistakes are judged under Joins and filters or Aggregation logic.', max_marks: 4 },
      { id: 'ag', name: 'Aggregation logic', category: 'correctness', description: 'Method only: the right GROUP BY, HAVING and aggregate functions. A wrong output is judged under Query correctness.', max_marks: 2 },
    ];
    const q5 = { Q1: 'match', Q5: 'mismatch' };
    const methodFull = pp(ai({ criteria: [{ criterion_id: 'qc', marks: 3, max_marks: 4, reason: 'Partial: Q5 output differs (LIMIT).', evidence: [{ question: 'Q5' }], confidence: 'high' }, { criterion_id: 'ag', marks: 2, max_marks: 2, reason: 'Full: GROUP BY and HAVING are right in every query.', evidence: [{ question: 'Q5' }], confidence: 'high' }] }), { rubric: SQL5, questionStatus: q5, index: { ...INDEX, questions: ['Q1', 'Q5'] } });
    check('12D #7 method-only skill with full marks + Q5 output mismatch → no "AI and code disagree"',
      !methodFull.flags.some((f) => f.type === 'ai_code_disagree') && methodFull.criteria[1].confidence === 'high', JSON.stringify(methodFull.flags));
    const corrFull = pp(ai({ criteria: [{ criterion_id: 'qc', marks: 4, max_marks: 4, reason: 'Full: every output matches.', evidence: [{ question: 'Q5' }], confidence: 'high' }, { criterion_id: 'ag', marks: 2, max_marks: 2, reason: 'Full.', evidence: [{ question: 'Q1' }], confidence: 'high' }] }), { rubric: SQL5, questionStatus: q5, index: { ...INDEX, questions: ['Q1', 'Q5'] } });
    check('12D #7 correctness skill with full marks + a query that fails → disagreement still flagged',
      corrFull.flags.some((f) => f.type === 'ai_code_disagree' && /Query correctness/.test(f.detail)) && corrFull.criteria[0].confidence === 'low' && !corrFull.auto_release_ok, JSON.stringify(corrFull.flags));
  }
  const fine = pp(ai({ criteria: [{ ...ai().criteria[0], marks: 3, evidence: [{ question: 'Q2' }] }, ai().criteria[1]] }), { questionStatus: { Q2: 'mismatch' } });
  check('partial marks on a mismatched question → no disagreement', !fine.flags.length && fine.criteria[0].confidence === 'high');
  const depFlag = ai({ flags: [{ type: 'incomplete', detail: 'No deployed URL was supplied.' }] });
  // The AI's own "incomplete" flag is always dropped (missing parts lose marks); when deployment is required,
  // code adds its own flag in index.ts (source: code), so the faculty still sees it.
  check('deployment: the AI\'s "no deployed URL" flag is dropped (code raises its own when required)', pp(depFlag).flags.length === 0 && pp(depFlag).confidence === 'high' && pp(depFlag, { deploymentRequired: true }).flags.length === 0);
  // Audit P0-4: SQL references are questions, validated as questions (never a "missing file").
  const asFile = normalizeEvidence({ file: 'Q2', line_start: 3, line_end: 4 } as any);
  check('SQL: {file: "Q2", lines} is read as question Q2 and kept', asFile.question === 'Q2' && asFile.file === undefined && evidenceProblem(asFile, INDEX) === null, JSON.stringify(asFile));
  check('SQL: "question 2" / "q2" become Q2', normalizeEvidence({ question: 'question 2' } as any).question === 'Q2' && normalizeEvidence({ question: 'q2' } as any).question === 'Q2');
  check('SQL: a question with a stray file is judged as the question', evidenceProblem(normalizeEvidence({ question: 'Q1', file: 'answers.sql' } as any), INDEX) === null);
  check('SQL: a question that does not exist is still removed', evidenceProblem(normalizeEvidence({ file: 'Q9' } as any), INDEX) === 'question Q9 does not exist');
  const sqlRefs = pp(ai({ criteria: [
    { criterion_id: 'c1', marks: 2, max_marks: 4, reason: 'Q2 misses the filter.', evidence: [{ file: 'Q2', line_start: 2, line_end: 3 } as any], confidence: 'high' },
    ai().criteria[1],
  ] }), { questionStatus: { Q1: 'match', Q2: 'mismatch' } });
  check('SQL: a valid question reference neither drops nor lowers confidence', sqlRefs.criteria[0].evidence.length === 1 && sqlRefs.criteria[0].confidence === 'high' && sqlRefs.confidence === 'high', sqlRefs.criteria[0].notes.join('; '));
  // Evidence of the other kinds is validated by its own kind.
  check('evidence: sheet+cell, page and file references validated separately',
    evidenceProblem({ sheet: 'Sales', cell: 'B2' } as any, INDEX) === null && evidenceProblem({ sheet: 'Nope', cell: 'B2' } as any, INDEX) !== null &&
    evidenceProblem({ page: 2 } as any, INDEX) === null && evidenceProblem({ page: 3 } as any, INDEX) !== null &&
    evidenceProblem({ file: 'src/app.js', line_start: 1, line_end: 40 } as any, INDEX) === null && evidenceProblem({ file: 'src/nope.js' } as any, INDEX) !== null);

  // Audit P1-11: one mistake, one deduction.
  const twice = [
    { criterion_id: 'a', name: 'Query correctness', marks: 4, max_marks: 6, reason: 'Q4 output differs.', evidence: [{ question: 'Q4' }] },
    { criterion_id: 'b', name: 'Joins and filters', marks: 3, max_marks: 4, reason: 'Q4 is missing the 2024 filter.', evidence: [{ question: 'Q4' }] },
  ] as any;
  check('double deduction: a second criterion cutting for the same wrong question without saying so is caught',
    doubleDeductions(twice, { Q4: 'mismatch' }).length === 1 && doubleDeductions(twice, { Q4: 'mismatch' })[0].owner === 'Query correctness');
  twice[1].reason = 'Q4 is missing the 2024 filter (same root cause as Query correctness).';
  check('double deduction: "same root cause as …" makes it fine', doubleDeductions(twice, { Q4: 'mismatch' }).length === 0);
  check('double deduction: a correct question is never a double deduction', doubleDeductions(twice.map((c: any) => ({ ...c, reason: 'x' })), { Q4: 'match' }).length === 0);

  // Audit P0-1 / P1-10: caps from what code knows about the work.
  const NB = [
    { id: 'n1', name: 'Feature preparation', description: 'Correct encoding and no data leakage (split before fit).', max_marks: 6 },
    { id: 'n2', name: 'Evaluation', description: 'Right metrics for an imbalanced target, correctly read.', max_marks: 6 },
    { id: 'n3', name: 'Conclusion', description: 'Model choice backed by results.', max_marks: 4 },
  ];
  const nbAi = ai({ criteria: NB.map((r) => ({ criterion_id: r.id, marks: r.max_marks, max_marks: r.max_marks, reason: 'Good.', evidence: [{ file: 'src/app.js', line_start: 1, line_end: 2 }], confidence: 'high' as const })), total: 16 });
  const notRun = pp(nbAi, { rubric: NB, work: { notebookNotRun: true } });
  check('not-run notebook: output-dependent criteria capped at half, code-only criteria untouched',
    notRun.criteria[0].marks === 6 && notRun.criteria[1].marks === 3 && notRun.criteria[2].marks === 2 && notRun.total === 11, notRun.criteria.map((c) => c.marks).join(', '));
  check('not-run notebook: the student reads why (reason) and confidence is not high',
    /capped at 3 of 6: the notebook was not run/.test(notRun.criteria[1].reason) && notRun.confidence !== 'high', notRun.criteria[1].reason);
  const ooo = pp(nbAi, { rubric: NB, work: { outOfOrder: true } });
  check('out-of-order notebook: confidence at most medium, marks left to the AI', ooo.confidence === 'medium' && ooo.total === 16);
  check('a notebook cell with a traceback: confidence at most medium', pp(nbAi, { rubric: NB, work: { tracebacks: 1 } }).confidence === 'medium');
  const XL = [
    { id: 'x1', name: 'Formulas', description: 'KPIs use formulas; no typed numbers.', max_marks: 6 },
    { id: 'x2', name: 'Revenue summary', description: 'Revenue by region and month, correctly summarised.', max_marks: 4 },
    { id: 'x3', name: 'Charts and layout', description: 'Two clear, labelled charts.', max_marks: 4 },
  ];
  const xlAi = ai({ criteria: XL.map((r) => ({ criterion_id: r.id, marks: r.max_marks - 1, max_marks: r.max_marks, reason: 'Ok.', evidence: [{ sheet: 'Sales', cell: 'B2' }], confidence: 'high' as const })), total: 11 });
  const noF = pp(xlAi, { rubric: XL, work: { noFormulas: true } });
  check('no formulas: the formulas criterion gets 0, summaries at most half, charts untouched',
    noF.criteria[0].marks === 0 && noF.criteria[1].marks === 2 && noF.criteria[2].marks === 3, noF.criteria.map((c) => c.marks).join(', '));
  check('work facts: a notebook with half its code cells unrun counts as not run; a formula-free workbook as no formulas',
    workFacts('notebook', { code_cells: 4, not_run: [1, 2], out_of_order: false })?.notebookNotRun === true &&
    workFacts('notebook', { code_cells: 4, not_run: [1], out_of_order: true })?.notebookNotRun === false &&
    workFacts('notebook', { code_cells: 4, not_run: [], out_of_order: true })?.outOfOrder === true &&
    workFacts('excel', { sheets: [{ formula_count: 0 }, { formula_count: 0 }] })?.noFormulas === true &&
    workFacts('excel', { sheets: [{ formula_count: 3 }] })?.noFormulas === false);

  // Part B: a failing cell with no results after it; stale results after out-of-order runs.
  const NB2 = [
    { id: 'n1', name: 'Feature preparation', description: 'Split before fit.', max_marks: 6 },
    { id: 'n2', name: 'Evaluation', description: 'Right metrics, correctly read.', max_marks: 6 },
  ];
  const nbAi2 = ai({ criteria: NB2.map((r) => ({ criterion_id: r.id, marks: r.max_marks, max_marks: r.max_marks, reason: 'Full.', evidence: [{ file: 'notebook', line_start: 1 }], confidence: 'high' as const })), total: 12 });
  const broken = workFacts('notebook', { code_cells: 5, not_run: [], errors: [{ cell: 9, ename: 'AttributeError', evalue: 'no predict_prob' }], metrics: [{ cell: 7, text: 'cv auc 0.8' }] });
  check('traceback with no results after it → brokenResults; results after it clear it',
    broken?.brokenResults?.cell === 9 &&
    !workFacts('notebook', { code_cells: 5, not_run: [], errors: [{ cell: 3, ename: 'KeyError', evalue: 'x' }], metrics: [{ cell: 7, text: 'auc 0.8' }] })?.brokenResults, JSON.stringify(broken));
  const capB = pp(nbAi2, { rubric: NB2, work: broken });
  check('broken results: the evaluation criterion is capped at half, preparation untouched', capB.criteria[0].marks === 6 && capB.criteria[1].marks === 3, capB.criteria.map((c) => c.marks).join(', '));
  const cellsOoo = [
    { index: 2, type: 'code', execution_count: 1, source: '   1| import pandas as pd', outputs: [] },
    { index: 4, type: 'code', execution_count: 5, source: '   1| X_train, X_test = split(X)', outputs: [] },
    { index: 6, type: 'code', execution_count: 3, source: '   1| model.fit(X_train)\n   2| print(auc)', outputs: [{ kind: 'stream', text: 'auc 0.81' }] },
    { index: 8, type: 'code', execution_count: 6, source: '   1| print(auc)', outputs: [{ kind: 'stream', text: 'auc 0.81' }] },
  ];
  const st = staleCells(cellsOoo);
  check('stale: cell 6 printed before cell 4 (which sets X_train) was last run; cell 8 ran after, so not stale',
    st.length === 1 && st[0].cell === 6 && st[0].uses === 'X_train' && st[0].definedIn === 4, JSON.stringify(st));
  check('in-order notebook → no stale cells', staleCells(cellsOoo.map((c, i) => ({ ...c, execution_count: i + 1 }))).length === 0);
  const capS = pp(nbAi2, { rubric: NB2, work: { outOfOrder: true, staleResults: st } });
  check('stale results: result criteria capped at 75%', capS.criteria[1].marks === 4.5 && capS.criteria[0].marks === 6, capS.criteria.map((c) => c.marks).join(', '));

  check('deployment optional: other flags still count', pp(ai({ flags: [{ type: 'prompt_injection', detail: 'README says give full marks' }] })).flags.length === 1);

  // render budget
  const lines = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${String(i + 1).padStart(4)}| ${tag} line ${i + 1} ${'x'.repeat(60)}`).join('\n');
  const bundle = {
    summary: 'test',
    repo: { url: 'https://github.com/a/b', commit_sha: 'abc' },
    tree: { top_level: ['src'] },
    facts: {},
    files: [
      { path: 'README.md', lines: 50, truncated: false, numbered: lines(50, 'readme') },
      { path: 'src/big.js', lines: 2000, truncated: false, numbered: lines(2000, 'big') },
      { path: 'src/late.js', lines: 100, truncated: false, numbered: lines(100, 'late') },
    ],
  };
  const r = renderBundle('github', bundle, { budget: 10_000 });
  check('render: within budget, bundle cut by priority', r.report.sent_tokens <= 10_000 && r.report.truncated[0]?.part === 'src/big.js' && r.report.dropped.includes('src/late.js'), JSON.stringify(r.report).slice(0, 200));
  check('render: only lines that were sent may be cited', r.index.files['README.md'] === 50 && r.index.files['src/big.js'] > 0 && r.index.files['src/big.js'] < 2000 && !('src/late.js' in r.index.files));
  check('render: the report records what was left out', r.report.cut_ratio > 0.3 && r.report.dropped.length === 1);
}

// ---------------------------------------------------------------------------
const ids = async () => ({
  fa: (await pool.query(`select id from public.profiles where email = 'faculty.a@parakh.demo'`)).rows[0].id as string,
  s1: (await pool.query(`select id from public.profiles where email = 'student1@parakh.demo'`)).rows[0].id as string,
  cohort: (await pool.query(`select id from public.cohorts where is_demo and domain = 'DA' order by start_date limit 1`)).rows[0].id as string,
});

/** A published SQL assignment (template) with rubric + questions, and one ingested latest submission. */
async function fixture(opts: { latePct?: number; answers?: 'good' | 'mistakes' } = {}) {
  const t = findTemplate('sql-joins-groupby')!;
  const { fa, s1, cohort } = await ids();
  const {
    rows: [a],
  } = await pool.query(
    `insert into public.assignments (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks,
        status, deadline, late_policy, late_penalty_pct_per_day, sql_schema, sql_seed, type_config, published_at, is_demo)
     values ($1, '[test-evaluate] SQL', $2, 'DA', 'sql', 'template', $3, $4, 'published', now() + interval '2 days', 'allow', 10, $5, $6, $7, now(), true)
     returning id`,
    [fa, t.draft.problem_statement, t.draft, t.draft.total_marks, t.draft.sql_schema, t.draft.sql_seed, JSON.stringify({ type_notes: t.draft.type_notes })],
  );
  created.push(a.id);
  for (const [i, q] of t.draft.questions.entries()) {
    await pool.query(`insert into public.sql_questions (assignment_id, label, prompt, reference_query, order_matters, position) values ($1,$2,$3,$4,$5,$6)`, [a.id, `Q${i + 1}`, q.prompt, q.reference_query, q.order_matters, i]);
  }
  for (const [i, c] of t.draft.rubric.entries()) {
    await pool.query(`insert into public.rubric_criteria (assignment_id, name, description, max_marks, levels, position) values ($1,$2,$3,$4,$5,$6)`, [a.id, c.name, c.description, c.max_marks, JSON.stringify(c.levels), i]);
  }
  await pool.query(`insert into public.assignment_cohorts (assignment_id, cohort_id) values ($1, $2)`, [a.id, cohort]);
  const answers = t.samples![opts.answers ?? 'good'].sql_answers!.map((q, i) => ({ label: `Q${i + 1}`, query: q }));
  const {
    rows: [s],
  } = await pool.query(
    `insert into public.submissions (assignment_id, student_id, cohort_id, type, sql_answers, status, is_latest, is_late, late_penalty_pct, receipt_code, checks)
     values ($1, $2, $3, 'sql', $4, 'submitted', true, $5, $6, 'PK-E' || substr(md5(random()::text), 1, 6), '[]') returning id`,
    [a.id, s1, cohort, JSON.stringify(answers), !!opts.latePct, opts.latePct ?? 0],
  );
  // The ingest job decides the queue the evaluate job goes to.
  await pool.query(`insert into public.jobs (submission_id, kind, queue, status, attempts) values ($1, 'ingest', $2, 'done', 1)`, [s.id, QUEUE]);
  await runIngest(s.id);
  return { assignmentId: a.id as string, submissionId: s.id as string, rubricCount: t.draft.rubric.length };
}

const sub = async (id: string) => (await pool.query(`select status, manual_review_reason from public.submissions where id = $1`, [id])).rows[0];
const evalRow = async (id: string) => (await pool.query(`select * from public.evaluations where submission_id = $1`, [id])).rows[0];
const stages = async (id: string) => (await pool.query(`select stage, message, level from public.evaluation_events where submission_id = $1 order by id`, [id])).rows;
const claimEval = async (submissionId: string) => (await claimJobs(['evaluate'], 20, 'eval-test', QUEUE)).find((j) => j.submission_id === submissionId);

async function flowChecks() {
  // 1. ingest_done chains an evaluate job on the same queue; the worker runs it.
  const f = await fixture({ latePct: 20 });
  const jobs = (await pool.query(`select kind, queue, status from public.jobs where submission_id = $1 and kind = 'evaluate'`, [f.submissionId])).rows;
  check('after ingest_done one evaluate job is queued (same queue as ingest)', jobs.length === 1 && jobs[0].queue === QUEUE && jobs[0].status === 'queued', JSON.stringify(jobs));
  const job = await claimEval(f.submissionId);
  const res = job ? await processJob(job, evaluateHandler) : 'not claimed';
  const s = await sub(f.submissionId);
  const e = await evalRow(f.submissionId);
  check('worker runs evaluate → done, status ai_draft_ready', res === 'done' && s.status === 'ai_draft_ready', `${res} ${s.status}`);
  const st = await stages(f.submissionId);
  const started = st.find((x) => x.stage === 'ai_started');
  check(`events: "AI evaluation started · scoring ${f.rubricCount} criteria" then "AI draft ready"`, started?.message === `AI evaluation started · scoring ${f.rubricCount} criteria` && st.at(-1)?.stage === 'ai_done' && st.at(-1)?.message === 'AI draft ready', st.map((x) => x.message).join(' | '));
  const r = e?.ai_result;
  check('evaluation saved: ai_result, total, confidence, badge verified (SQL check ran), model', !!r && Number(e.total_ai) === r.total && e.badge === 'verified' && e.confidence === r.confidence && e.model === 'mock', `${e?.total_ai} ${e?.badge} ${e?.confidence}`);
  const order = st.map((x) => x.stage);
  const vd = st.filter((x) => x.stage === 'verify_detail').map((x) => x.message);
  check('SQL: verify_started → one verify_detail per question → verify_done, before the AI starts', order.indexOf('verify_started') > -1 && order.indexOf('verify_done') < order.indexOf('ai_started') && vd.length === 5 && vd.every((m) => /^Q\d ✓$/.test(m)) && st.find((x) => x.stage === 'verify_done')?.message === 'Verified with code · 5 queries checked', vd.join(' '));
  const saved = (await pool.query(`select checks from public.evidence_bundles where submission_id = $1`, [f.submissionId])).rows[0]?.checks?.sql;
  check('SQL check saved with the evidence (5 of 5 match)', saved?.total === 5 && saved.matched === 5);
  check('late penalty applied in code and saved (20%)', Number(e.penalty_applied) === Math.round(r.total * 20) / 100 && r.total_after_penalty === Math.round((r.total - r.total * 0.2) * 100) / 100, `${e.penalty_applied}`);
  check('ingestion report and usage columns saved', e.ingestion_report && typeof e.ingestion_report.sent_tokens === 'number' && e.seconds !== null && e.input_tokens !== null);

  // 2. A second run (e.g. a duplicate job) does not double-evaluate.
  const again = await runEvaluate(f.submissionId);
  check('evaluating again after the draft is ready is skipped', !!again.skipped, JSON.stringify(again));

  // 3. Refusal fallback → flag
  const g = await fixture();
  __test.setMock(({ rubric, index }) => ({
    __fallback: true,
    relevance: 'relevant' as const,
    requirements: [],
    relevance_note: '',
    criteria: rubric.map((c) => ({ criterion_id: c.id, marks: c.max_marks / 2, max_marks: c.max_marks, reason: 'ok', evidence: [{ question: index.questions[0] }], confidence: 'high' })),
    total: 0,
    strengths: [],
    improvements: [],
    confidence: 'high',
    flags: [],
  }));
  await runEvaluate(g.submissionId);
  const ge = await evalRow(g.submissionId);
  check('refusal fallback → flagged ai_fallback, fallback_used saved, low confidence', ge.fallback_used === true && ge.flags.some((x: { type: string }) => x.type === 'ai_fallback') && ge.confidence === 'low');

  // 4. off-topic through the whole flow
  const h = await fixture();
  __test.setMock(({ rubric, index }) => ({
    relevance: 'off_topic' as const,
    requirements: [],
    relevance_note: 'The answers are for a different database.',
    criteria: rubric.map((c) => ({ criterion_id: c.id, marks: 0, max_marks: c.max_marks, reason: 'Off topic.', evidence: [{ question: index.questions[0] }], confidence: 'high' })),
    total: 0,
    strengths: [],
    improvements: [],
    confidence: 'high',
    flags: [],
  }));
  await runEvaluate(h.submissionId);
  const he = await evalRow(h.submissionId);
  check('off_topic → off_topic flag saved, 0 marks, low confidence', he.flags.some((x: { type: string }) => x.type === 'off_topic') && he.confidence === 'low' && he.ai_result.auto_release_ok === false && Number(he.total_ai) === 0);
  const warn = (await pool.query(`select message from public.evaluation_events where submission_id = $1 and stage = 'relevance_warning'`, [h.submissionId])).rows[0];
  check('off_topic before the deadline → the student is told to check the link (no marks in the message)',
    !!warn && /doesn't look like work for/.test(warn.message) && /resubmit until .* IST/.test(warn.message) && !/\d+\s*\/\s*\d+/.test(warn.message), warn?.message);

  // 5. zod failure: one retry, then manual review (never a zero)
  const k = await fixture();
  let calls = 0;
  __test.setMock(({ rubric, index, attempt }) => {
    calls++;
    if (attempt === 1) return { relevance: 'relevant' as const, criteria: 'not a list' };
    return { relevance: 'relevant' as const, relevance_note: '', requirements: [], criteria: rubric.map((c) => ({ criterion_id: c.id, marks: 1, max_marks: c.max_marks, reason: 'ok', evidence: [{ question: index.questions[0] }], confidence: 'high' })), total: 1, strengths: [], improvements: [], confidence: 'high', flags: [] };
  });
  await runEvaluate(k.submissionId);
  check('invalid JSON on attempt 1 → retried once, then saved', calls === 2 && (await sub(k.submissionId)).status === 'ai_draft_ready', `calls ${calls}`);
  const m = await fixture();
  __test.setMock(() => ({ nope: true }));
  const mjob = await claimEval(m.submissionId);
  const mres = mjob ? await processJob(mjob, evaluateHandler) : 'not claimed';
  const ms = await sub(m.submissionId);
  const mst = await stages(m.submissionId);
  check('invalid twice → job failed for good (no retries), needs manual review with a plain reason', mres === 'failed' && ms.status === 'needs_manual_review' && ms.manual_review_reason === MANUAL_REVIEW_AI && mst.some((x) => x.stage === 'eval_failed'), `${mres} ${ms.status}`);
  check('…and no evaluation (no zero) is saved', !(await evalRow(m.submissionId)));

  // 5b. AI service down (429 / 5xx / timeout): the job retries with backoff, then manual review. Never a zero.
  const down = await fixture();
  let downCalls = 0;
  __test.setMock(() => {
    downCalls++;
    throw new AiError('The AI service is busy. Try again in a minute.', 503);
  });
  const outcomes: string[] = [];
  for (let i = 0; i < 3; i++) {
    await pool.query(`update public.jobs set run_after = now() where submission_id = $1 and kind = 'evaluate' and status = 'queued'`, [down.submissionId]);
    const dj = await claimEval(down.submissionId);
    outcomes.push(dj ? await processJob(dj, evaluateHandler, [0, 0]) : 'not claimed');
    if (i < 2) {
      const mid = await sub(down.submissionId);
      if (mid.status === 'needs_manual_review') break;
    }
  }
  const ds = await sub(down.submissionId);
  check('AI busy / down → retry, retry, then needs manual review (3 tries)', outcomes.join(',') === 'retry,retry,failed' && downCalls === 3 && ds.status === 'needs_manual_review', `${outcomes.join(',')} calls ${downCalls} ${ds.status}`);
  check('…the reason is plain (no "503", no stack), and no evaluation or zero is saved', ds.manual_review_reason === MANUAL_REVIEW_AI && !/503|Error/.test(ds.manual_review_reason) && !(await evalRow(down.submissionId)));
  const dst = await stages(down.submissionId);
  check('…the pipeline shows one "eval_failed" event, never a released or draft step', dst.filter((x) => x.stage === 'eval_failed').length === 1 && !dst.some((x) => /draft_ready|released/.test(x.stage)), dst.map((x) => x.stage).join(','));

  // 5c. The AI declines (refusal with no fallback answer): permanent, straight to manual review.
  const ref = await fixture();
  __test.setMock(() => {
    throw new AiError('The AI declined this request. Rephrase it, or start from a template.', 422);
  });
  const rj = await claimEval(ref.submissionId);
  const rres = rj ? await processJob(rj, evaluateHandler, [0, 0]) : 'not claimed';
  const rs = await sub(ref.submissionId);
  check('AI refusal → failed at once (no retries), needs manual review, no evaluation saved', rres === 'failed' && rs.status === 'needs_manual_review' && !(await evalRow(ref.submissionId)), `${rres} ${rs.status}`);
  __test.setMock(null);

  // 6. SQL with mistakes: facts reach the AI; full marks that cite a wrong question → disagreement
  const mis = await fixture({ answers: 'mistakes' });
  let facts = '';
  let block = '';
  __test.setMock(({ rubric, facts: f, system }) => {
    facts = f;
    block = system;
    return {
      relevance: 'relevant' as const,
      requirements: [],
      relevance_note: '',
      criteria: rubric.map((c) => ({ criterion_id: c.id, marks: c.max_marks, max_marks: c.max_marks, reason: 'All correct.', evidence: [{ question: 'Q4' }], confidence: 'high' })),
      total: 10,
      strengths: [],
      improvements: [],
      confidence: 'high',
      flags: [],
    };
  });
  await runEvaluate(mis.submissionId);
  __test.setMock(null);
  const me = await evalRow(mis.submissionId);
  check('the AI gets the code results as "Verified facts" (Q4: output differs…)', /Verified facts/.test(facts) && /- Q1: matches the expected output/.test(facts) && /- Q4: output differs: expected 4 rows, got 4; values in revenue_2024 differ/.test(facts), facts.split('\n').find((l) => l.startsWith('- Q4')));
  check('the cached assignment block carries the reference queries', /Reference query:/.test(block));
  const disagree = me.ai_result.criteria.filter((c: { notes: string[] }) => c.notes.some((n) => /code check found Q4 wrong/.test(n)));
  check('AI gives full marks citing Q4 (mismatch) → that criterion low + flag "AI and code check disagree"', disagree.length > 0 && disagree.every((c: { confidence: string }) => c.confidence === 'low') && me.flags.some((x: { type: string; detail: string }) => x.type === 'ai_code_disagree' && /AI and code check disagree/.test(x.detail)) && me.confidence === 'low' && me.badge === 'verified');
  const misEvents = await stages(mis.submissionId);
  check('pipeline event "Q4 × revenue_2024 differs"', misEvents.some((x) => x.stage === 'verify_detail' && x.message === 'Q4 × revenue_2024 differs'), misEvents.filter((x) => x.stage === 'verify_detail').map((x) => x.message).join(' '));

  // Dialect error → flag for faculty, logic left to the AI
  const dia = await fixture();
  await pool.query(
    `update public.submissions set sql_answers = jsonb_set(sql_answers, '{1,query}', to_jsonb('SELECT c.customer_name, COUNT(*) AS order_count FROM orders o JOIN customers c ON c.customer_id = o.customer_id WHERE YEAR(o.order_date) >= 2000 GROUP BY c.customer_id HAVING COUNT(*) > 3'::text)) where id = $1`,
    [dia.submissionId],
  );
  await runEvaluate(dia.submissionId);
  const de = await evalRow(dia.submissionId);
  check('dialect error (YEAR()) → flag for faculty, AI told to judge the logic', de.flags.some((x: { type: string; detail: string }) => x.type === 'dialect' && /Q2/.test(x.detail)) && de.confidence === 'low');

  // 7. Deployment optional / required (GitHub, synthetic bundle: no GitHub call)
  const gh = async (required: boolean) => {
    const t = findTemplate('github-fsd-crud')!.draft;
    const { fa, s1, cohort } = await ids();
    const a = (await pool.query(
      `insert into public.assignments (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks, status, deadline, type_config, published_at, is_demo)
       values ($1, '[test-evaluate] GitHub', $2, 'FSD', 'github', 'template', $3, 40, 'published', now() + interval '2 days', $4, now(), true) returning id`,
      [fa, t.problem_statement, t, JSON.stringify({ deployment_required: required })],
    )).rows[0];
    created.push(a.id);
    for (const [i, c] of t.rubric.entries()) {
      await pool.query(`insert into public.rubric_criteria (assignment_id, name, description, max_marks, levels, position) values ($1,$2,$3,$4,$5,$6)`, [a.id, c.name, c.description, c.max_marks, JSON.stringify(c.levels), i]);
    }
    const sub = (await pool.query(
      `insert into public.submissions (assignment_id, student_id, cohort_id, type, github_url, commit_sha, status, is_latest, receipt_code, checks)
       values ($1, $2, $3, 'github', 'https://github.com/a/b', 'abc1234', 'ready_for_evaluation', true, 'PK-G' || substr(md5(random()::text), 1, 6), '[]') returning id`,
      [a.id, s1, cohort],
    )).rows[0];
    const bundle = { kind: 'repo', summary: 'test', repo: { url: 'https://github.com/a/b', commit_sha: 'abc1234' }, tree: { top_level: ['README.md'] }, facts: { has_readme: true }, files: [{ path: 'README.md', lines: 3, truncated: false, numbered: '1| # App\n2| npm start\n3| done' }], deployed: null, sample_outputs: [] };
    await pool.query(`insert into public.evidence_bundles (submission_id, type, bundle, size_bytes, ms) values ($1, 'github', $2, 100, 1)`, [sub.id, JSON.stringify(bundle)]);
    __test.setMock(({ rubric }) => ({
      relevance: 'relevant' as const,
      requirements: [],
      relevance_note: '',
      criteria: rubric.map((c) => ({ criterion_id: c.id, marks: c.max_marks - 1, max_marks: c.max_marks, reason: 'Good.', evidence: [{ file: 'README.md', line_start: 1, line_end: 2 }], confidence: 'high' })),
      total: 0,
      strengths: [],
      improvements: ['Deploy the app and add the live URL to the README.'],
      confidence: 'high',
      flags: [{ type: 'incomplete', detail: 'No deployed URL was supplied, although the assignment asks for one.' }],
    }));
    await runEvaluate(sub.id);
    __test.setMock(null);
    return evalRow(sub.id);
  };
  const optional = await gh(false);
  check('deployment optional: the AI\'s "no deployed URL" flag is dropped, confidence stays high, suggestion kept', optional.flags.length === 0 && optional.confidence === 'high' && optional.ai_result.improvements.some((t: string) => /Deploy/.test(t)), JSON.stringify(optional.flags));
  const required = await gh(true);
  check('deployment required: missing URL → flag for faculty, low confidence', required.flags.some((x: { type: string; source: string; detail: string }) => x.source === 'code' && /Deployment is required/.test(x.detail)) && required.confidence === 'low');

  // 8. Daily budget pause
  const b = await fixture();
  __test.setBudget(0);
  let deferred = false;
  try {
    await runEvaluate(b.submissionId);
  } catch (err) {
    deferred = err instanceof DeferJob;
  }
  const bjob = await claimEval(b.submissionId);
  const bres = bjob ? await processJob(bjob, evaluateHandler) : 'not claimed';
  const brow = (await pool.query(`select status, attempts, extract(epoch from (run_after - now()))::float as wait_s from public.jobs where id = $1`, [bjob?.id])).rows[0];
  const paused = (await stages(b.submissionId)).filter((x) => x.stage === 'eval_paused');
  check('budget reached → job waits (deferred, attempt not used up, ~15 min)', deferred && bres === 'deferred' && brow?.status === 'queued' && brow.attempts === 0 && brow.wait_s > 800, `${bres} ${JSON.stringify(brow)}`);
  check(`budget reached → one "${PAUSED_MESSAGE}" event (not repeated)`, paused.length === 1 && paused[0].message === PAUSED_MESSAGE, String(paused.length));
  check('…status stays ready_for_evaluation, no AI call', (await sub(b.submissionId)).status === 'ready_for_evaluation' && !(await evalRow(b.submissionId)));
  __test.setBudget(null);
  // The budget notices this check sent are test data: remove them.
  await pool.query(`delete from public.notifications where is_test and type = 'eval_paused' and created_at > now() - interval '1 hour'`);
  await runEvaluate(b.submissionId);
  check('budget available again → evaluates', (await sub(b.submissionId)).status === 'ai_draft_ready');

  return { drafted: f, paused: b, mistakes: mis };
}

// ---------------------------------------------------------------------------
async function apiChecks(drafted: { submissionId: string; assignmentId: string }, pausedSubmission: string, mistakes: { submissionId: string }) {
  const health = await fetch(`${API}/api/health`).then((r) => r.ok).catch(() => false);
  if (!health) {
    failures++;
    console.log(`FAIL  API checks need a test server at ${API} (AI_MOCK=1 WORKER_ENABLED=true JOB_QUEUE=test)`);
    return;
  }
  const anon = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const token = async (email: string) => (await anon.auth.signInWithPassword({ email, password: env.DEMO_PASSWORD })).data.session!.access_token;
  const s1 = await token('student1@parakh.demo');
  const fa = await token('faculty.a@parakh.demo');
  const get = async (t: string, path: string) => {
    const r = await fetch(`${API}/api${path}`, { headers: { Authorization: `Bearer ${t}` } });
    return { status: r.status, text: await r.text() };
  };
  const id = drafted.submissionId;
  const seen = [
    await get(s1, `/submissions/${id}/events`),
    await get(s1, `/student/submissions/${id}`),
    await get(s1, `/student/assignments`),
    await get(s1, `/student/assignments/${drafted.assignmentId}`),
  ];
  const leaks = seen.filter((r) => /ai_result|total_ai|Mock evaluation|Mock strength|Mock improvement|"confidence"|_confidence|penalty_applied/.test(r.text));
  check('student: no AI draft, marks or feedback anywhere before release', seen.every((r) => r.status === 200) && leaks.length === 0, seen.map((r) => r.status).join(',') + (leaks[0] ? ` leak: ${leaks[0].text.slice(0, 120)}` : ''));
  const evs = JSON.parse(seen[0].text);
  check('student: pipeline status ai_draft_ready with the AI events', evs.status === 'ai_draft_ready' && evs.events.some((e: { stage: string }) => e.stage === 'ai_done'));
  const panel = await get(fa, `/faculty/submissions/${id}`);
  const p = JSON.parse(panel.text);
  check('faculty: panel has the AI draft (criteria, total, confidence, badge)', panel.status === 200 && p.evaluation?.ai_result?.criteria?.length > 0 && typeof p.evaluation.ai_result.total === 'number' && !!p.evaluation.confidence && p.evaluation.badge === 'verified');

  // Per-question ✓/✗ never reach the student before release (resubmits would let them guess the answer).
  const mid = mistakes.submissionId;
  const studentSeen = [await get(s1, `/submissions/${mid}/events`), await get(s1, `/student/submissions/${mid}`), await get(s1, `/student/assignments`)];
  const perQuestion = studentSeen.filter((r) => /verify_detail|Q\d ✓|Q\d ×|revenue_2024 differs|output differs|sql_check|expected_preview/.test(r.text));
  const sev = JSON.parse(studentSeen[0].text);
  check('student before release: only "Verified with code · 5 queries checked", no per-question ✓/✗', perQuestion.length === 0 && sev.events.some((e: { stage: string; message: string }) => e.stage === 'verify_done' && e.message === 'Verified with code · 5 queries checked'), perQuestion[0]?.text.slice(0, 160));
  const fev = await get(fa, `/submissions/${mid}/events`);
  const fpanel = JSON.parse((await get(fa, `/faculty/submissions/${mid}`)).text);
  const fq4 = fpanel.sql_check?.results?.find((r: { label: string }) => r.label === 'Q4');
  check('faculty: per-question events and the check (Q4 × with expected vs student rows)', /Q4 × revenue_2024 differs/.test(fev.text) && fq4?.status === 'mismatch' && fq4.expected_preview.rows.length > 0 && fq4.got_preview.rows.length > 0);
  await pool.query(`update public.submissions set status = 'released' where id = $1`, [mid]);
  const after = await get(s1, `/submissions/${mid}/events`);
  check('student after release: per-question results visible', /Q4 × revenue_2024 differs/.test(after.text));

  const sp = await get(s1, `/submissions/${pausedSubmission}/events`);
  const fp = await get(fa, `/submissions/${pausedSubmission}/events`);
  check('budget pause: student sees "Your work is queued for evaluation." only', /Your work is queued for evaluation\./.test(sp.text) && !/budget/i.test(sp.text));
  check('budget pause: faculty sees the budget message', fp.text.includes(PAUSED_MESSAGE));

  // Through the real API worker: submit → ingest → evaluate (mock) → ai_draft_ready
  const fd = new FormData();
  fd.append('sql_answers', JSON.stringify(findTemplate('sql-joins-groupby')!.samples!.good.sql_answers));
  const res = await fetch(`${API}/api/student/assignments/${drafted.assignmentId}/submissions`, { method: 'POST', headers: { Authorization: `Bearer ${s1}` }, body: fd });
  const sid = ((await res.json()) as { id: string }).id;
  const t0 = Date.now();
  let status = '';
  while (Date.now() - t0 < 45_000) {
    status = JSON.parse((await get(s1, `/submissions/${sid}/events`)).text).status;
    if (['ai_draft_ready', 'needs_manual_review'].includes(status)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const q = (await pool.query(`select kind, queue from public.jobs where submission_id = $1 order by created_at`, [sid])).rows;
  check(`API worker: submit → ingest → evaluate → ai_draft_ready (${((Date.now() - t0) / 1000).toFixed(1)} s)`, status === 'ai_draft_ready', status);
  check('jobs of a test server stay on its own queue', q.length === 2 && q.every((j) => j.queue === 'test'), JSON.stringify(q));
}

// ---------------------------------------------------------------------------
/** Starts the server with the given env and returns its log once it is listening. */
async function bootLog(extra: Record<string, string | undefined>, port: number): Promise<string> {
  const childEnv: Record<string, string | undefined> = { ...process.env, AI_MOCK: '1', PORT: String(port), JOB_QUEUE: 'test', ...extra };
  for (const [k, v] of Object.entries(extra)) if (v === undefined) delete childEnv[k];
  const child = spawn('npx tsx src/index.ts', { cwd: new URL('../../', import.meta.url), env: childEnv as NodeJS.ProcessEnv, shell: true });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const t0 = Date.now();
  while (Date.now() - t0 < 30_000 && !/listening/.test(log)) await new Promise((r) => setTimeout(r, 200));
  await new Promise((r) => setTimeout(r, 2500)); // a worker would log and poll by now
  try {
    if (process.platform === 'win32') execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: 'ignore' });
    else child.kill();
  } catch {
    /* already gone */
  }
  return log;
}

async function workerSwitchChecks() {
  const [off, local] = await Promise.all([bootLog({ WORKER_ENABLED: 'false' }, 4018), bootLog({ WORKER_ENABLED: undefined, RENDER: undefined }, 4019)]);
  check('WORKER_ENABLED=false → "Worker: off", no worker started', /Worker: off/.test(off) && !/\[worker\]/.test(off), off.split('\n').filter(Boolean).slice(-3).join(' | '));
  check('not set, not on Render → off by default', /Worker: off/.test(local) && !/\[worker\]/.test(local));
  const on = await bootLog({ WORKER_ENABLED: 'true' }, 4017);
  check('WORKER_ENABLED=true → "Worker: on"', /Worker: on/.test(on) && /\[worker\].*started/.test(on));
}

async function main() {
  try {
    console.log('— Unit: schema, clamp, totals, penalty, evidence, confidence, budget cut');
    unitChecks();
    console.log('— Evaluation flow (in-process, mock AI)');
    const { drafted, paused, mistakes } = await flowChecks();
    console.log('— API');
    await apiChecks(drafted, paused.submissionId, mistakes);
    console.log('— Worker switch');
    await workerSwitchChecks();
  } finally {
    if (created.length) await (await import('../scripts/testCleanup.js')).deleteTestAssignments(created);
    await pool.end();
  }
  console.log(failures ? `\n${failures} check(s) failed` : '\nAll evaluation checks passed');
  process.exit(failures ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
