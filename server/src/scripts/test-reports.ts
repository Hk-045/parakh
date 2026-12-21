// Round 10: the shared status and metrics helpers behind the admin reports (pure: no database, no server, no AI).
// Run: npm run test:reports -w server
const M = await import('../lib/metrics.js');
const S = await import('../lib/status.js');
type WorkPair = import('../lib/metrics.js').WorkPair;

let failures = 0;
function check(label: string, ok: boolean, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}

const NOW = new Date('2026-12-21T06:00:00Z');
const DAY = 86_400_000;
const ago = (d: number) => new Date(NOW.getTime() - d * DAY).toISOString();
let n = 0;
/** A pair: assignment a1 (closed 10 days ago, 10 marks) in batch b1, student enrolled long ago, nothing submitted. */
function pair(over: Partial<WorkPair> = {}): WorkPair {
  return {
    assignment_id: 'a1', title: 'Sales SQL', created_by: 'f1', total_marks: 10, deadline: ago(10), cohort_id: 'b1',
    student_id: `s${++n}`, student_name: `Student ${n}`, enrolled_at: ago(100), removed_at: null, deactivated_at: null,
    submission_id: null, sub_cohort_id: null, status: null, is_late: null, submitted_at: null, ready_at: null,
    total_final: null, released_at: null, release_at: null, ai_changed: null, ...over,
  };
}
const submitted = (over: Partial<WorkPair> = {}) => pair({ submission_id: `sub${n + 1}`, sub_cohort_id: 'b1', status: 'ai_draft_ready', is_late: false, submitted_at: ago(12), ready_at: ago(12), ...over });
const released = (score: number, over: Partial<WorkPair> = {}) =>
  submitted({ status: 'released', total_final: score, released_at: ago(8), ai_changed: false, ...over });

// ---- Status helper ----
check('status: AI draft, flagged and failed are all waiting', ['ai_draft_ready', 'under_review', 'needs_manual_review', 'manual_review'].every((s) => S.reviewState(s, null) === 'waiting'));
check('status: processing, reviewed, scheduled and released are not waiting',
  S.reviewState('evaluating', null) === 'processing' && S.reviewState('reviewed', null) === 'reviewed' && S.reviewState('ai_draft_ready', ago(-1)) === 'scheduled' && S.reviewState('released', null) === 'released');
check('status: failed evaluation is counted on its own, and not when scheduled', S.isFailedEvaluation('needs_manual_review', null) && !S.isFailedEvaluation('ai_draft_ready', null) && !S.isFailedEvaluation('manual_review', ago(-1)));

// ---- Zero denominator / not enough data ----
{
  const s = M.summarize([], NOW);
  check('zero denominator: no rows → rates and average are null, never 0', s.submission_rate === null && s.on_time_rate === null && s.average === null && s.result_days === null && s.changed_ai_pct === null);
  check('not enough data: a batch with no rows', M.batchHealth(s, []).status === 'no_data');
  const open = M.summarize([pair({ deadline: ago(-5) }), pair({ deadline: ago(-5) })], NOW);
  check('open assignment only: expected 0, 1 open, rate null', open.expected === 0 && open.open_assignments === 1 && open.submission_rate === null, JSON.stringify({ e: open.expected, o: open.open_assignments }));
  check('not enough data: a new batch with only an open assignment is not "Needs attention"', M.batchHealth(open, M.perAssignment([pair({ deadline: ago(-5) })], NOW)).status === 'no_data');
  const noRelease = [submitted(), submitted(), submitted()];
  const nr = M.summarize(noRelease, NOW);
  check('not enough data: everyone submitted but nothing released yet', M.batchHealth(nr, M.perAssignment(noRelease, NOW)).status === 'no_data' && nr.submission_rate === 100);
  check('faculty with no assignments: not enough data', M.facultyHealth({ waiting: 0, oldest_waiting_days: null, assignments: 0 }).status === 'no_data');
}

// ---- Threshold boundaries ----
{
  const base = { expected: 10, released: 5 };
  const closedOk = [{ title: 'x', closed: true, eligible: 10, submitted: 8 }];
  check('batch: submission rate 69.9% → needs attention', M.batchHealth({ ...base, submission_rate: 69.9, average: 80 }, closedOk).status === 'needs_attention');
  check('batch: submission rate 70% → on track', M.batchHealth({ ...base, submission_rate: 70, average: 80 }, closedOk).status === 'on_track');
  check('batch: average 59.9% → needs attention', M.batchHealth({ ...base, submission_rate: 90, average: 59.9 }, closedOk).status === 'needs_attention');
  check('batch: average 60% → on track', M.batchHealth({ ...base, submission_rate: 90, average: 60 }, closedOk).status === 'on_track');
  const h = M.batchHealth({ ...base, submission_rate: 90, average: 80 }, [{ title: 'Customer churn prediction', closed: true, eligible: 10, submitted: 7 }]);
  check('batch: 30% of eligible students missed a closed assignment → needs attention, reason names it', h.status === 'needs_attention' && h.reasons[0] === "only 70% submitted 'Customer churn prediction'", h.reasons.join('; '));
  // Round 11 #6: several closed assignments under the line → one reason (count + lowest), not one line each.
  const many = M.batchHealth({ ...base, submission_rate: 90, average: 80 }, [
    { title: 'Joins practice', closed: true, eligible: 100, submitted: 69 },
    { title: 'Sales dashboard', closed: true, eligible: 100, submitted: 68 },
    { title: 'Churn', closed: true, eligible: 100, submitted: 95 },
  ]);
  check("batch: two assignments under 70% → one reason \"2 assignments had 70% or less submitted (lowest 68%: 'Sales dashboard')\"",
    many.status === 'needs_attention' && many.reasons.length === 1 && many.reasons[0] === "2 assignments had 70% or less submitted (lowest 68%: 'Sales dashboard')", JSON.stringify(many.reasons));
  check('batch: the summary line says it once', (M.batchLine(many, { average: 80, on_time_rate: 90 }, null).text.match(/submitted/g) ?? []).length === 1, M.batchLine(many, { average: 80, on_time_rate: 90 }, null).text);
  // Round 11 #6: "Not enough data" says why, consistent with an average shown beside it.
  const noClosed = M.batchHealth({ expected: 0, submission_rate: null, average: 78, released: 4 }, []);
  check('no data: released results but no closed assignment → "No closed assignments yet"', noClosed.status === 'no_data' && noClosed.reasons[0] === 'No closed assignments yet', JSON.stringify(noClosed));
  check('…and its line does not say "results appear after release"', !/released/.test(M.batchLine(noClosed, { average: 78, on_time_rate: null }, null).text), M.batchLine(noClosed, { average: 78, on_time_rate: null }, null).text);
  const noRel = M.batchHealth({ expected: 10, submission_rate: 100, average: null, released: 0 }, []);
  check('no data: nothing released → "No results released yet"', noRel.status === 'no_data' && noRel.reasons[0] === 'No results released yet', JSON.stringify(noRel));
  const empty = M.batchHealth({ expected: 0, submission_rate: null, average: null, released: 0 }, []);
  check('no data: new batch → "Nothing closed or released yet"', empty.status === 'no_data' && empty.reasons[0] === 'Nothing closed or released yet', JSON.stringify(empty));
  check('batch: 29% missed is fine', M.batchHealth({ ...base, submission_rate: 90, average: 80 }, [{ title: 'x', closed: true, eligible: 100, submitted: 71 }]).status === 'on_track');
  check('batch: an open assignment never triggers the 30% rule', M.batchHealth({ ...base, submission_rate: 90, average: 80 }, [{ title: 'x', closed: false, eligible: 10, submitted: 0 }]).status === 'on_track');

  check('faculty: oldest review exactly 5 days → on track', M.facultyHealth({ waiting: 3, oldest_waiting_days: 5, assignments: 2 }).status === 'on_track');
  check('faculty: 5.1 days → needs attention', M.facultyHealth({ waiting: 3, oldest_waiting_days: 5.1, assignments: 2 }).status === 'needs_attention');
  check('faculty: 19 waiting → on track; 20 → needs attention', M.facultyHealth({ waiting: 19, oldest_waiting_days: 1, assignments: 2 }).status === 'on_track' && M.facultyHealth({ waiting: 20, oldest_waiting_days: 1, assignments: 2 }).status === 'needs_attention');
  const fresh = submitted({ deadline: ago(2), ready_at: ago(9), submitted_at: ago(9) });
  check('faculty: waiting age counts from the deadline when the work came in earlier', Math.round(M.waitingDays(fresh, NOW)) === 2, String(M.waitingDays(fresh, NOW)));
}

// ---- Late join, removal, deactivation, archived batch ----
{
  const late = pair({ enrolled_at: ago(5) }); // joined after the deadline (10 days ago)
  check('late join: not eligible for an assignment that closed before they joined', !M.isEligible(late, NOW));
  const rows = [released(8), released(9), late];
  const s = M.summarize(rows, NOW);
  check('late join: the old submission rate does not fall', s.expected === 2 && s.submission_rate === 100, `${s.submitted}/${s.expected}`);
  check('late join: an open assignment is theirs', M.isEligible(pair({ enrolled_at: ago(5), deadline: ago(-3) }), NOW));
  const removedAfter = released(7, { removed_at: ago(2) });
  check('removed after the deadline: their history still counts', M.isEligible(removedAfter, NOW) && M.summarize([removedAfter], NOW).expected === 1);
  check('removed before the deadline: not expected', !M.isEligible(pair({ removed_at: ago(20) }), NOW));
  check('removed: open assignments are no longer theirs', !M.isEligible(pair({ removed_at: ago(1), deadline: ago(-3) }), NOW));
  const deact = pair({ deactivated_at: ago(3) });
  check('deactivated after the deadline: the missed assignment still counts (history stays)', M.isEligible(deact, NOW) && M.studentHelp([deact, pair({ student_id: deact.student_id, assignment_id: 'a2', deadline: ago(4) })], NOW).missed === 2);
  check('deactivated: no new (open) assignments', !M.isEligible(pair({ deactivated_at: ago(3), deadline: ago(-2) }), NOW));
  // An archived batch keeps its rows: the same history gives the same numbers (archiving changes no pair).
  check('archived batch: history gives the same numbers', JSON.stringify(M.summarize(rows, NOW)) === JSON.stringify(M.summarize(rows.map((r) => ({ ...r })), NOW)));
}

// ---- Multi-batch duplicates, resubmission ----
{
  const a = released(9, { student_id: 'arman', cohort_id: 'fsd', sub_cohort_id: 'genai', submission_id: 'subA' });
  const b = { ...a, cohort_id: 'genai' };
  const s = M.summarize([a, b, released(7, { cohort_id: 'fsd' })], NOW);
  check('multi-batch: one student reached through two batches counts once at org level', s.expected === 2 && s.released === 2 && s.average === 80, `${s.expected} expected, ${s.released} released, avg ${s.average}`);
  check('multi-batch: the kept row is the batch it was submitted in', M.uniquePairs([a, b], NOW)[0].cohort_id === 'genai');
  check('multi-batch: per batch, each batch counts its own row', M.summarize([a], NOW).expected === 1 && M.summarize([b], NOW).expected === 1);
  // Only the latest submission is ever a row (submissions.is_latest), so a resubmission is one submission.
  const resub = released(6, { submitted_at: ago(11) });
  check('resubmission: one student = one submission', M.summarize([resub], NOW).submitted === 1);
}

// ---- Late submission, on-time rate, average, result time ----
{
  const rows = [released(8, { is_late: true, submitted_at: ago(9) }), released(6), pair()];
  const s = M.summarize(rows, NOW);
  check('late submission: counts as submitted, not on time', s.submitted === 2 && s.on_time === 1 && Math.abs(s.submission_rate! - 200 / 3) < 1e-9 && Math.abs(s.on_time_rate! - 100 / 3) < 1e-9, `${s.submission_rate} / ${s.on_time_rate}`);
  check('average: released results only, as %', s.average === 70);
  const rt = M.summarize([released(8, { submitted_at: ago(10), released_at: ago(8) }), released(8, { submitted_at: ago(10), released_at: ago(6) }), released(8, { submitted_at: ago(10), released_at: ago(2) })], NOW);
  check('result time: median days from submission to first release', rt.result_days === 4, String(rt.result_days));
  // A re-release keeps released_at (first release); rereleased_at is separate, so the result time does not move.
  const rr = M.summarize([released(8, { submitted_at: ago(10), released_at: ago(8) })], NOW);
  check('re-release: result time uses the first release', rr.result_days === 2);
}

// ---- Scheduled release, failed evaluation, changed AI marks ----
{
  const rows = [
    submitted({ status: 'reviewed', release_at: ago(-1) }),
    submitted({ status: 'ai_draft_ready', release_at: ago(-1) }),
    submitted({ status: 'needs_manual_review' }),
    submitted({ status: 'ai_draft_ready' }),
    submitted({ status: 'reviewed' }),
    released(7, { ai_changed: true }),
    released(7, { ai_changed: false }),
    released(7, { ai_changed: null }),
  ];
  const s = M.summarize(rows, NOW);
  check('scheduled release: out of "waiting for review"', s.waiting === 2, String(s.waiting));
  check('failed evaluation: counted on its own (1) and inside waiting', s.failed === 1);
  check('reviewed = reviewed + scheduled + released', s.reviewed === 6, String(s.reviewed));
  check('changed AI marks: share of released results with an AI mark (1 of 2)', s.changed_ai_pct === 50 && s.changed_ai_base === 2);
}

// ---- Students who need help ----
{
  const id = 'kabir';
  const two = [pair({ student_id: id }), pair({ student_id: id, assignment_id: 'a2', deadline: ago(3) })];
  check('student: 2 missed closed assignments → needs help', M.studentHelp(two, NOW).needs_help && M.studentHelp(two, NOW).reasons[0] === 'missed 2 assignments');
  check('student: 1 missed → fine', !M.studentHelp([two[0]], NOW).needs_help);
  const low = [released(4, { student_id: id, released_at: ago(1) }), released(5, { student_id: id, assignment_id: 'a2', released_at: ago(2) }), released(4.3, { student_id: id, assignment_id: 'a3', released_at: ago(3) }), released(10, { student_id: id, assignment_id: 'a4', released_at: ago(30) })];
  const h = M.studentHelp(low, NOW);
  check('student: last 3 released average 44% → needs help (older results ignored)', h.needs_help && h.reasons[0] === 'average 44% in last 3', h.reasons.join('; '));
  check('student: one low result alone is not enough', !M.studentHelp([released(2, { student_id: id })], NOW).needs_help);
  check('student: missed work for an assignment that closed before they joined is not "missed"', M.studentHelp([pair({ student_id: id, enrolled_at: ago(2) }), pair({ student_id: id, assignment_id: 'a2', enrolled_at: ago(2) })], NOW).missed === 0);
}

// ---- Skills and lines ----
{
  const rows = [
    ...['s1', 's2', 's3'].map((s) => ({ student_id: s, category: 'visuals', label: 'Visuals', marks: 1, max_marks: 4 })),
    ...['s1', 's2', 's3'].map((s) => ({ student_id: s, category: 'correctness', label: 'Correctness', marks: 4, max_marks: 4 })),
    { student_id: 's1', category: 'insights', label: 'Insights', marks: 0, max_marks: 4 },
    ...['s1', 's2', 's3'].map((s) => ({ student_id: s, category: 'other', label: 'Other', marks: 0, max_marks: 4 })),
  ];
  const w = M.weakSkills(rows);
  check('weak skills: weakest first, thin (under 3 criteria) and "Other" left out', w.length === 2 && w[0].label === 'Visuals' && w[0].students_low === 3, JSON.stringify(w.map((x) => x.label)));
  const sw = M.strongestWeakest(rows.filter((r) => r.student_id === 's1'));
  check('student skills: strongest and weakest', sw.strongest?.label === 'Correctness' && sw.weakest?.label === 'Insights');
  const line = M.batchLine({ status: 'on_track', reasons: [] }, { average: 82, on_time_rate: 90 }, w[0]);
  check('batch line: doing well, with the weakest skill', line.text === 'Doing well: 82% average, 90% of work submitted on time. Weakest skill: Visuals — 3 students scored below 60% here.', line.text);
  check('batch line: needs attention says why first', M.batchLine({ status: 'needs_attention', reasons: ["only 61% submitted 'Customer churn prediction'"] }, { average: 80, on_time_rate: 80 }, null).text === "Needs attention: only 61% submitted 'Customer churn prediction'.");
  check('batch line: not enough data', /^Not enough data yet/.test(M.batchLine({ status: 'no_data', reasons: [] }, { average: null, on_time_rate: null }, null).text));
  const fl = M.facultyLine({ status: 'on_track', reasons: [] }, { assignments: 8, result_days: 2.2, waiting: 3, oldest_waiting_days: 4.2 }, 2);
  // Round 12 #15: the line names the problem; the numbers stay in the tiles.
  check('faculty line: on track, no tile numbers repeated', fl.text === 'Teaches 2 batches. On track: no review has waited more than 5 days.', fl.text);
  const fa = M.facultyLine({ status: 'needs_attention', reasons: [] }, { assignments: 8, result_days: 2, waiting: 3, oldest_waiting_days: 6.6 }, 2);
  check('faculty line: overdue says the problem and the oldest wait', fa.text === 'Reviews are overdue. The oldest submission has been waiting 7 days.', fa.text);
  const many = M.facultyLine({ status: 'needs_attention', reasons: [] }, { assignments: 8, result_days: 2, waiting: 23, oldest_waiting_days: 2 }, 2);
  check('faculty line: 20+ waiting', many.text === '23 reviews are waiting.', many.text);
  // Round 12 #14: a strong lowest skill is not called weak.
  const strong = M.batchLine({ status: 'on_track', reasons: [] }, { average: 90, on_time_rate: 95 }, { category: 'viz', label: 'Visuals', average: 93.4, students_low: 0, criteria: 3 });
  check('batch line: a 93% lowest skill is "Lowest-scoring", not weak', strong.text.endsWith('Lowest-scoring skill: Visuals (93% average).') && !/Weakest/.test(strong.text), strong.text);
}

// ---- Round 12 #5: rates from raw counts, rounded once on screen ----
{
  const rate = (sub: number, exp: number, late = 0) => {
    const rows = [
      ...Array.from({ length: sub - late }, () => released(8)),
      ...Array.from({ length: late }, () => released(8, { is_late: true })),
      ...Array.from({ length: exp - sub }, () => pair()),
    ];
    return M.summarize(rows, NOW);
  };
  const a = rate(26, 34);
  check('26 of 34: exact rate leaves the server (76.47…, not 76.5)', a.submitted === 26 && a.expected === 34 && a.submission_rate === 2600 / 34 && Math.round(a.submission_rate!) === 76, String(a.submission_rate));
  const b = rate(48, 53);
  check('48 of 53: 90.57… → 91 once', Math.round(b.submission_rate!) === 91, String(b.submission_rate));
  const c = rate(7, 10);
  // The overall-rate rule alone (no single assignment); 7 of 10 on ONE assignment is also "30% missed" (its own rule).
  check('exactly 70%: the rate rule is not triggered (not below 70)', c.submission_rate === 70 && M.batchHealth(c, []).status === 'on_track', String(c.submission_rate));
  const c2 = rate(699, 1000);
  check('69.9% is below 70% (compared unrounded)', M.batchHealth({ ...c2, average: 80 }, []).status === 'needs_attention');
  const z = M.summarize([pair({ deadline: ago(-2) })], NOW);
  check('zero expected: rate is null (never 0%)', z.expected === 0 && z.submission_rate === null && z.on_time_rate === null);
  const l = rate(26, 34, 3);
  check('late: submitted 26, on time 23 of 34', l.on_time === 23 && l.on_time_rate === 2300 / 34);
  const sh = released(9, { student_id: 'shared', cohort_id: 'b1', sub_cohort_id: 'b1', submission_id: 'subS' });
  const shared = M.summarize([sh, { ...sh, cohort_id: 'b2' }, pair()], NOW);
  check('shared assignment (two batches): one student counts once → 1 of 2', shared.expected === 2 && shared.submitted === 1 && shared.submission_rate === 50);
  const le = M.summarize([released(8), pair(), pair({ enrolled_at: ago(5) })], NOW);
  check('late enrollment: a student who joined after the deadline is not expected → 1 of 2', le.expected === 2 && le.submission_rate === 50);
}

// ---- Round 12 #8 / #9: the help rule, and the batch the issue is in ----
{
  const id = 'r12';
  const two = [released(4.9, { student_id: id, released_at: ago(1) }), released(4.9, { student_id: id, assignment_id: 'a2', released_at: ago(2) })];
  const h = M.studentHelp(two, NOW);
  check('help rule: 2 released results at 49% → needs help ("last 2")', h.needs_help && h.reasons[0] === 'average 49% in last 2', h.reasons.join('; '));
  check('help rule text says "last 3; the last 2 if only 2 are released"', /the last 3; the last 2 if only 2 are released; one result alone never counts/.test(M.RULE_TEXT.student), M.RULE_TEXT.student);
  const R = await import('../lib/reports.js');
  const multi = [
    released(8, { student_id: 'm', cohort_id: 'da', sub_cohort_id: 'da', assignment_id: 'x1' }),
    pair({ student_id: 'm', cohort_id: 'ds', assignment_id: 'y1' }),
    pair({ student_id: 'm', cohort_id: 'ds', assignment_id: 'y2', deadline: ago(4) }),
  ];
  check('multi-batch: the alert links to the batch with the missed work (DS), not the first batch (DA)', R.issueBatch(multi, NOW).cohort_id === 'ds', R.issueBatch(multi, NOW).cohort_id);
  const lowIn = [
    released(3, { student_id: 'm2', cohort_id: 'fsd', sub_cohort_id: 'fsd', assignment_id: 'f1', released_at: ago(1) }),
    released(4, { student_id: 'm2', cohort_id: 'fsd', sub_cohort_id: 'fsd', assignment_id: 'f2', released_at: ago(2) }),
    released(9, { student_id: 'm2', cohort_id: 'genai', sub_cohort_id: 'genai', assignment_id: 'g1', released_at: ago(3) }),
  ];
  check('multi-batch: low results link to the batch they were in', R.issueBatch(lowIn, NOW).cohort_id === 'fsd');
}

// ---- Round 12C: results overdue, review requests waiting, "waiting more than 5 days" ----
{
  // a1 'Sales SQL' closed 10 days ago (pair default). One AI draft waits, one released.
  const base = [submitted({ student_id: 'o1' }), released(8, { student_id: 'o2' })];
  const o = M.overdueResults(base, NOW);
  check('overdue: closed 10 days ago, 1 result neither released nor scheduled → one item', o.length === 1 && o[0].pending === 1 && Math.round(o[0].days) === 10, JSON.stringify(o));
  check('overdue: every result released → none', M.overdueResults([released(8, { student_id: 'o3' })], NOW).length === 0);
  check('overdue: the rest scheduled → not overdue', M.overdueResults([submitted({ student_id: 'o4', release_at: ago(-1) }), released(8, { student_id: 'o5' })], NOW).length === 0);
  check('overdue: reviewed but held (not released) → overdue', M.overdueResults([submitted({ student_id: 'o6', status: 'reviewed' })], NOW).length === 1);
  check('overdue: failed evaluation still waiting → overdue', M.overdueResults([submitted({ student_id: 'o7', status: 'needs_manual_review' })], NOW).length === 1);
  check('overdue: deadline 4.9 days ago → not yet; 5 days → overdue',
    M.overdueResults([submitted({ student_id: 'o8', deadline: ago(4.9) })], NOW).length === 0 && M.overdueResults([submitted({ student_id: 'o9', deadline: ago(5) })], NOW).length === 1);
  check('overdue: open assignment → never', M.overdueResults([submitted({ student_id: 'o10', deadline: ago(-2) })], NOW).length === 0);
  check('overdue: nothing submitted → nothing to release, not overdue', M.overdueResults([pair({ student_id: 'o11' })], NOW).length === 0);
  const two = M.overdueResults([submitted({ student_id: 'p1', assignment_id: 'a2', title: 'Churn', deadline: ago(7) }), submitted({ student_id: 'p2', deadline: ago(6) }), submitted({ student_id: 'p3', deadline: ago(6) })], NOW);
  check('overdue: one item per assignment, oldest first', two.length === 2 && two[0].title === 'Churn' && two[1].pending === 2, JSON.stringify(two.map((x) => [x.title, x.pending])));
  check('overdue text: many → "2 assignments with overdue results · oldest 7 days"', M.overdueText(two) === '2 assignments with overdue results · oldest 7 days', String(M.overdueText(two)));
  check("overdue text: one names it → \"Results overdue for 'Churn' · 7 days past the deadline\"", M.overdueText(two.slice(0, 1)) === "Results overdue for 'Churn' · 7 days past the deadline", String(M.overdueText(two.slice(0, 1))));
  check('overdue detail (faculty report): which assignments and days',
    M.overdueDetail(two) === "Results overdue: 'Churn' (closed 7 days ago, 1 pending), 'Sales SQL' (closed 6 days ago, 2 pending).", String(M.overdueDetail(two)));
  check('overdue detail: one assignment', M.overdueDetail(two.slice(1)) === "Results overdue: 'Sales SQL' closed 6 days ago, 2 results not released or scheduled.", String(M.overdueDetail(two.slice(1))));

  const req = (d: number, status = 'open') => ({ created_at: ago(d), status });
  check('requests: open 3 days → waiting; 2.9 days → not yet', M.requestsWaiting([req(3)], NOW)?.count === 1 && M.requestsWaiting([req(2.9)], NOW) === null);
  check('requests: resolved ones never count; in review counts', M.requestsWaiting([req(9, 'resolved'), req(4, 'in_review')], NOW)?.count === 1);
  const r3 = M.requestsWaiting([req(3.2), req(6), req(4), req(1)], NOW);
  check('requests: 3 of 4 waited 3+ days, oldest 6', r3?.count === 3 && Math.round(r3.oldest_days) === 6, JSON.stringify(r3));
  check('requests text', M.requestsText(r3) === '3 student review requests waiting · oldest 6 days' && M.requestsText({ count: 1, oldest_days: 4.2 }) === '1 student review request waiting · 4 days', String(M.requestsText(r3)));

  const calm = { waiting: 2, oldest_waiting_days: 1, assignments: 3 };
  check('faculty: overdue results alone → needs attention', M.facultyHealth(calm, { overdue: two.slice(0, 1) }).status === 'needs_attention');
  check('faculty: review requests alone → needs attention', M.facultyHealth(calm, { requests: r3 }).status === 'needs_attention');
  check('faculty: neither → on track (as before)', M.facultyHealth(calm, { overdue: [], requests: null }).status === 'on_track' && M.facultyHealth(calm).status === 'on_track');
  const all3 = M.facultyHealth({ waiting: 3, oldest_waiting_days: 6.6, assignments: 3 }, { overdue: two, requests: r3 });
  check('faculty: all three rules, one reason each, reviews first',
    all3.reasons.length === 3 && all3.reasons[0] === 'oldest review waiting 7 days' && all3.reasons[1] === '2 assignments with overdue results · oldest 7 days' && all3.reasons[2] === '3 student review requests waiting · oldest 6 days', all3.reasons.join(' | '));
  check('faculty rule text names the two new rules', /released nor scheduled/.test(M.RULE_TEXT.faculty) && /review request has waited 3\+ days/.test(M.RULE_TEXT.faculty), M.RULE_TEXT.faculty);
  const line = M.facultyLine(M.facultyHealth(calm, { overdue: two.slice(0, 1), requests: { count: 1, oldest_days: 4 } }), { ...calm, result_days: 2 }, 2, { overdue: two.slice(0, 1), requests: { count: 1, oldest_days: 4 } });
  check('faculty line: says which assignment, how many days, and the request',
    line.tone === 'warning' && line.text === "Results overdue: 'Churn' closed 7 days ago, 1 result not released or scheduled. A student review request has waited 3+ days (oldest 4 days).", line.text);

  const w = M.summarize([submitted({ student_id: 'w1', ready_at: ago(12) }), submitted({ student_id: 'w2', deadline: ago(2), ready_at: ago(3) }), submitted({ student_id: 'w3', ready_at: ago(12), release_at: ago(-1) })], NOW);
  check('tile: waiting more than 5 days counts waiting reviews only (scheduled left out)', w.waiting === 2 && w.waiting_over === 1, JSON.stringify({ waiting: w.waiting, over: w.waiting_over }));
}

{
  // Round 13 #19: one attention row per faculty member, every reason, in severity order; other destinations stay apart.
  const R = await import('../lib/reports.js');
  const it = (kind: string, id: string, reason: string, to = `/admin/faculty/${id}`) => ({ kind, id, title: id, reason, to });
  const g = R.groupByFaculty([
    it('faculty', 'neha', '3 reviews waiting, oldest 6 days'),
    it('faculty', 'arun', '2 reviews waiting'),
    it('results_overdue', 'neha', "results overdue: 'Customer churn prediction' (7 days)"),
    it('review_requests', 'arun', '1 review request waiting 4 days'),
    it('results_overdue', 'zoya', "results overdue: 'Sales' (3 days)"),
  ]);
  check('attention grouping: one row per faculty member, first-seen (most severe) order', g.map((x) => x.id).join() === 'neha,arun,zoya', g.map((x) => x.id).join());
  check('attention grouping: every reason and kind kept, in order', g[0].reason === "3 reviews waiting, oldest 6 days; results overdue: 'Customer churn prediction' (7 days)" && g[0].kinds.join() === 'faculty,results_overdue' && g[0].kind === 'faculty' && g[1].kinds.join() === 'faculty,review_requests', JSON.stringify(g));
  check('attention grouping: a different destination is never merged', R.groupByFaculty([it('faculty', 'x', 'a'), it('batch', 'x', 'b', '/admin/batches/x')]).length === 2);
}

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll report helper checks passed.');
process.exitCode = failures ? 1 : 0;
