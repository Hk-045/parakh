/**
 * Round 10: the definitions behind every admin report (Overview, Batches, Faculty, student profile).
 * Pure functions over plain rows, so each rule is tested on its own (scripts/test-reports.ts) and every screen
 * counts the same way. Data loading lives in lib/reports.ts.
 *
 * Eligible   a student is eligible for an assignment when they were in the batch at its deadline
 *            (enrolled on or before it, not removed or deactivated before it). For an open assignment:
 *            enrolled now and active. Joining later never lowers an old rate; leaving keeps the old history.
 * Expected   eligible (student, assignment) pairs whose deadline has passed. Above batch level each pair counts
 *            once, however many batches link the student to the assignment.
 * Submission rate  expected pairs with a submission (late included). On-time rate: submitted before the deadline.
 * Resubmission     only the latest submission counts (one student, one submission).
 * Average score    released results only, as % of the assignment total.
 * Result time      median days from the latest submission to its FIRST release (a re-release does not move it).
 * Not enough data  no expected pair, or no released result: never shown as 0%, never "Needs attention" on its own.
 *
 * Round 12: rates, averages and day counts leave here unrounded (from the raw counts); the screen rounds once
 * (client lib/rate.ts), and so do the sentences below (pctText). Rounding to 0.1 here first turned 26/34 = 76.47%
 * into 76.5 and then "77%".
 */
import { isFailedEvaluation, reviewState } from './status.js';

const DAY_MS = 86_400_000;
// num * 100 / den (not num / den * 100): exact when the true value is whole, so 7 of 10 is 70, not 70.00000000000001.
const pctOf = (num: number, den: number) => (den > 0 ? (num * 100) / den : null);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const t = (v: string | Date | null | undefined) => (v ? new Date(v).getTime() : null);

// ---- Rules (one place; the UI shows the text) ----------------------------------------------------------------

export const RULES = {
  batch: { rate: 70, average: 60, missedShare: 30 },
  // Round 12C: results overdue = a closed assignment 5+ days past its deadline with submitted work neither released nor
  // scheduled; a student's review request (concern) still open after 3 days.
  faculty: { oldestDays: 5, waiting: 20, overdueDays: 5, requestDays: 3 },
  student: { missed: 2, recent: 3, minResults: 2, average: 50 },
  skill: { minCriteria: 3, lowPct: 60 },
} as const;

export const RULE_TEXT = {
  batch: `Needs attention when the submission rate is below ${RULES.batch.rate}%, the average is below ${RULES.batch.average}%, or ${RULES.batch.missedShare}% or more of the students did not submit a closed assignment.`,
  faculty: `Needs attention when a review has waited more than ${RULES.faculty.oldestDays} days, ${RULES.faculty.waiting} or more reviews are waiting, an assignment closed ${RULES.faculty.overdueDays}+ days ago still has results neither released nor scheduled, or a student's review request has waited ${RULES.faculty.requestDays}+ days.`,
  // Round 12 #8: the rule as the code applies it: the last 3 released results, or the last 2 when only 2 are released
  // (one result alone never counts). The wording changed, not the rule.
  student: `Needs help after missing ${RULES.student.missed} or more closed assignments, or when the average of their most recent released results is below ${RULES.student.average}% (the last ${RULES.student.recent}; the last ${RULES.student.minResults} if only ${RULES.student.minResults} are released; one result alone never counts).`,
};

// ---- Rows ----------------------------------------------------------------------------------------------------

/** One (assignment given to a batch) × (student who was ever in that batch), with the latest submission. */
export interface WorkPair {
  assignment_id: string;
  title: string;
  created_by: string | null;
  total_marks: number;
  deadline: string | null;
  cohort_id: string;
  student_id: string;
  student_name: string;
  enrolled_at: string;
  removed_at: string | null;
  deactivated_at: string | null;
  submission_id: string | null;
  /** The batch the submission was made in (one student can reach one assignment through two batches) */
  sub_cohort_id: string | null;
  status: string | null;
  is_late: boolean | null;
  submitted_at: string | null;
  /** When the work became ready for a person (AI draft or failure), else submitted_at */
  ready_at: string | null;
  /** Released only */
  total_final: number | null;
  /** First release (kept on a re-release) */
  released_at: string | null;
  /** Scheduled release time, while not released */
  release_at: string | null;
  /** Released only: faculty changed at least one skill's AI mark (null when there was no AI mark to change) */
  ai_changed: boolean | null;
  /** Round 12C: why the evaluation failed, as stored when it gave up ("We couldn't read this submission after 3 tries…") */
  failed_reason?: string | null;
}

export const isClosed = (p: Pick<WorkPair, 'deadline'>, now: Date) => p.deadline !== null && new Date(p.deadline).getTime() < now.getTime();

/** Was the student in the batch for this assignment (see the header)? */
export function isEligible(p: Pick<WorkPair, 'deadline' | 'enrolled_at' | 'removed_at' | 'deactivated_at'>, now: Date): boolean {
  const at = isClosed(p, now) ? new Date(p.deadline!).getTime() : now.getTime();
  const left = [t(p.removed_at), t(p.deactivated_at)].filter((x): x is number => x !== null);
  return t(p.enrolled_at)! <= at && left.every((x) => x > at);
}

/**
 * One row per (assignment, student): a student linked to one assignment through two batches counts once.
 * Prefers an eligible row, then the batch the work was submitted in.
 */
export function uniquePairs(rows: WorkPair[], now: Date): WorkPair[] {
  const score = (r: WorkPair) => (isEligible(r, now) ? 2 : 0) + (r.sub_cohort_id && r.sub_cohort_id === r.cohort_id ? 1 : 0);
  const by = new Map<string, WorkPair>();
  for (const r of rows) {
    const k = `${r.assignment_id}|${r.student_id}`;
    const had = by.get(k);
    if (!had || score(r) > score(had)) by.set(k, r);
  }
  return [...by.values()];
}

const isReleased = (p: WorkPair) => p.status === 'released' && p.total_final !== null && p.total_marks > 0;
export const scorePct = (p: WorkPair) => (p.total_final! / p.total_marks) * 100;

/** Days a waiting review has waited: from when it was ready, or from the deadline if that is later. */
export function waitingDays(p: Pick<WorkPair, 'ready_at' | 'submitted_at' | 'deadline'>, now: Date): number {
  const since = Math.max(t(p.ready_at ?? p.submitted_at) ?? now.getTime(), t(p.deadline) ?? 0);
  return Math.max(0, (now.getTime() - since) / DAY_MS);
}

// ---- Summary of any set of rows (a batch, a faculty member's assignments, the whole org) -------------------

export interface Summary {
  /** Eligible pairs past their deadline */
  expected: number;
  submitted: number;
  on_time: number;
  missed: number;
  submission_rate: number | null;
  on_time_rate: number | null;
  released: number;
  average: number | null;
  assignments: number;
  closed_assignments: number;
  open_assignments: number;
  waiting: number;
  failed: number;
  oldest_waiting_days: number | null;
  /** Round 12C: waiting reviews that have waited more than RULES.faculty.oldestDays days */
  waiting_over: number;
  /** Submitted, then reviewed, scheduled or released (a faculty member has finished with it) */
  reviewed: number;
  result_days: number | null;
  changed_ai_pct: number | null;
  changed_ai: number;
  changed_ai_base: number;
}

export function summarize(rows: WorkPair[], now: Date): Summary {
  const pairs = uniquePairs(rows, now);
  const expected = pairs.filter((p) => isClosed(p, now) && isEligible(p, now));
  const submitted = expected.filter((p) => p.submission_id);
  const onTime = submitted.filter((p) => !p.is_late);
  const released = pairs.filter(isReleased);
  const subs = pairs.filter((p) => p.submission_id);
  const waiting = subs.filter((p) => reviewState(p.status, p.release_at) === 'waiting');
  const reviewed = subs.filter((p) => ['reviewed', 'scheduled', 'released'].includes(reviewState(p.status, p.release_at)));
  const resultDays = released
    .filter((p) => p.released_at && p.submitted_at)
    .map((p) => Math.max(0, (t(p.released_at)! - t(p.submitted_at)!) / DAY_MS));
  const changedBase = released.filter((p) => p.ai_changed !== null);
  const assignments = new Map<string, boolean>();
  for (const p of pairs) assignments.set(p.assignment_id, isClosed(p, now));
  const avg = mean(released.map(scorePct));
  const rate = pctOf(submitted.length, expected.length);
  const onTimeRate = pctOf(onTime.length, expected.length);
  const changed = pctOf(changedBase.filter((p) => p.ai_changed).length, changedBase.length);
  const days = median(resultDays);
  const oldest = waiting.length ? Math.max(...waiting.map((p) => waitingDays(p, now))) : null;
  return {
    expected: expected.length,
    submitted: submitted.length,
    on_time: onTime.length,
    missed: expected.length - submitted.length,
    submission_rate: rate,
    on_time_rate: onTimeRate,
    released: released.length,
    average: avg,
    assignments: assignments.size,
    closed_assignments: [...assignments.values()].filter(Boolean).length,
    open_assignments: [...assignments.values()].filter((c) => !c).length,
    waiting: waiting.length,
    failed: subs.filter((p) => isFailedEvaluation(p.status, p.release_at)).length,
    oldest_waiting_days: oldest,
    waiting_over: waiting.filter((p) => waitingDays(p, now) > RULES.faculty.oldestDays).length,
    reviewed: reviewed.length,
    result_days: days,
    changed_ai_pct: changed,
    changed_ai: changedBase.filter((p) => p.ai_changed).length,
    changed_ai_base: changedBase.length,
  };
}

/** Per closed assignment: how many eligible students submitted (for the "30% did not submit" rule and tables). */
export interface AssignmentCount {
  assignment_id: string;
  title: string;
  deadline: string | null;
  closed: boolean;
  eligible: number;
  submitted: number;
  average: number | null;
  waiting: number;
  reviewed: number;
  released: number;
}
export function perAssignment(rows: WorkPair[], now: Date): AssignmentCount[] {
  const by = new Map<string, WorkPair[]>();
  for (const p of uniquePairs(rows, now)) by.set(p.assignment_id, [...(by.get(p.assignment_id) ?? []), p]);
  return [...by.values()]
    .map((list) => {
      const s = summarize(list, now);
      const first = list[0];
      const closed = isClosed(first, now);
      const eligible = list.filter((p) => isEligible(p, now));
      return {
        assignment_id: first.assignment_id,
        title: first.title,
        deadline: first.deadline,
        closed,
        eligible: eligible.length,
        submitted: eligible.filter((p) => p.submission_id).length,
        average: s.average,
        waiting: s.waiting,
        reviewed: s.reviewed,
        released: s.released,
      };
    })
    .sort((a, b) => (t(a.deadline) ?? Infinity) - (t(b.deadline) ?? Infinity) || a.title.localeCompare(b.title));
}

// ---- Round 12C: results overdue, review requests waiting -----------------------------------------------------------

/** A closed assignment whose results are overdue: `pending` submissions neither released nor scheduled, `days` past the deadline. */
export interface OverdueResult {
  assignment_id: string;
  title: string;
  created_by: string | null;
  deadline: string;
  days: number;
  pending: number;
}

/**
 * Results overdue: the deadline passed RULES.faculty.overdueDays+ days ago and some submitted work has a result that
 * is neither released nor scheduled (still processing, waiting, failed or reviewed-but-held all count). Scheduled
 * releases are not overdue. Oldest first.
 */
export function overdueResults(rows: WorkPair[], now: Date): OverdueResult[] {
  const by = new Map<string, WorkPair[]>();
  for (const p of uniquePairs(rows, now)) if (p.submission_id) by.set(p.assignment_id, [...(by.get(p.assignment_id) ?? []), p]);
  const out: OverdueResult[] = [];
  for (const list of by.values()) {
    const a = list[0];
    if (!isClosed(a, now)) continue;
    const days = (now.getTime() - t(a.deadline)!) / DAY_MS;
    if (days < RULES.faculty.overdueDays) continue;
    const pending = list.filter((p) => !['released', 'scheduled'].includes(reviewState(p.status, p.release_at))).length;
    if (pending) out.push({ assignment_id: a.assignment_id, title: a.title, created_by: a.created_by, deadline: a.deadline!, days, pending });
  }
  return out.sort((x, y) => y.days - x.days || x.title.localeCompare(y.title));
}

/** A student's review request (concern) on one faculty member's assignment. */
export interface RequestRow {
  created_at: string;
  status: string;
}
export interface RequestsWaiting {
  count: number;
  oldest_days: number;
}
/** Review requests still open (not resolved) RULES.faculty.requestDays+ days after they were raised. Null when none. */
export function requestsWaiting(rows: RequestRow[], now: Date): RequestsWaiting | null {
  const ages = rows.filter((r) => r.status !== 'resolved').map((r) => (now.getTime() - t(r.created_at)!) / DAY_MS).filter((d) => d >= RULES.faculty.requestDays);
  return ages.length ? { count: ages.length, oldest_days: Math.max(...ages) } : null;
}

/** "Results overdue for 'Customer churn prediction' · 7 days past the deadline" / "2 assignments with overdue results · oldest 7 days". */
export function overdueText(list: OverdueResult[]): string | null {
  if (!list.length) return null;
  if (list.length === 1) return `Results overdue for '${list[0].title}' · ${daysText(list[0].days)} past the deadline`;
  return `${list.length} assignments with overdue results · oldest ${daysText(list[0].days)}`;
}

/** "1 student review request waiting · 4 days" / "3 student review requests waiting · oldest 6 days". */
export function requestsText(r: RequestsWaiting | null): string | null {
  if (!r) return null;
  return r.count === 1 ? `1 student review request waiting · ${daysText(r.oldest_days)}` : `${r.count} student review requests waiting · oldest ${daysText(r.oldest_days)}`;
}

/**
 * The faculty report's line, which assignments and how many days: "Results overdue: 'Customer churn prediction' closed
 * 7 days ago, 9 results not released or scheduled." Several: "Results overdue: 'A' (closed 7 days ago, 9 pending), 'B' (…)."
 */
export function overdueDetail(list: OverdueResult[]): string | null {
  if (!list.length) return null;
  if (list.length === 1) {
    const a = list[0];
    return `Results overdue: '${a.title}' closed ${daysText(a.days)} ago, ${plural(a.pending, 'result')} not released or scheduled.`;
  }
  return `Results overdue: ${list.map((a) => `'${a.title}' (closed ${daysText(a.days)} ago, ${a.pending} pending)`).join(', ')}.`;
}

// ---- Status: batch, faculty, student ---------------------------------------------------------------------------

export type HealthStatus = 'needs_attention' | 'on_track' | 'no_data';
export interface Health {
  status: HealthStatus;
  /** Plain reasons, most important first ("only 61% submitted 'Customer churn prediction'") */
  reasons: string[];
}

const pctText = (n: number) => `${Math.round(n)}%`;

/**
 * Batch: needs attention on evidence only (a rate below 70%, an average below 60%, or a closed assignment that
 * 30%+ of its eligible students missed). On track needs both a rate and released results; anything less is
 * "Not enough data", so a new batch never shows as a problem.
 */
export function batchHealth(s: Pick<Summary, 'expected' | 'submission_rate' | 'average' | 'released'>, assignments: Pick<AssignmentCount, 'title' | 'closed' | 'eligible' | 'submitted'>[]): Health {
  // The most specific reason first: the closed assignment most students missed (worst first, at most two);
  // the overall rate only when no single assignment explains it.
  const missed = assignments
    .filter((a) => a.closed && a.eligible > 0 && ((a.eligible - a.submitted) / a.eligible) * 100 >= RULES.batch.missedShare)
    .sort((a, b) => a.submitted / a.eligible - b.submitted / b.eligible);
  // Round 11 #6: several such assignments are one reason (count + the lowest), not one line each.
  const share = (a: (typeof missed)[number]) => pctText((a.submitted / a.eligible) * 100);
  const reasons =
    missed.length > 1
      ? [`${missed.length} assignments had ${100 - RULES.batch.missedShare}% or less submitted (lowest ${share(missed[0])}: '${missed[0].title}')`]
      : missed.map((a) => `only ${share(a)} submitted '${a.title}'`);
  if (!reasons.length && s.submission_rate !== null && s.submission_rate < RULES.batch.rate) reasons.push(`submission rate ${pctText(s.submission_rate)}`);
  if (s.average !== null && s.released > 0 && s.average < RULES.batch.average) reasons.push(`average ${pctText(s.average)}`);
  if (reasons.length) return { status: 'needs_attention', reasons };
  // Round 11 #6: "Not enough data" says which data is missing, so the chip and an average shown beside it agree.
  if (s.expected === 0 && s.released === 0) return { status: 'no_data', reasons: ['Nothing closed or released yet'] };
  if (s.released === 0) return { status: 'no_data', reasons: ['No results released yet'] };
  if (s.expected === 0 || s.submission_rate === null) return { status: 'no_data', reasons: ['No closed assignments yet'] };
  return { status: 'on_track', reasons: [] };
}

/** The reviews-waiting part of the faculty rule (a review waited more than 5 days, or 20+ wait). */
export function reviewReasons(s: Pick<Summary, 'waiting' | 'oldest_waiting_days'>): string[] {
  const reasons: string[] = [];
  if (s.oldest_waiting_days !== null && s.oldest_waiting_days > RULES.faculty.oldestDays) {
    reasons.push(`oldest review waiting ${daysText(s.oldest_waiting_days)}`);
  }
  if (s.waiting >= RULES.faculty.waiting) reasons.push(`${s.waiting} reviews waiting`);
  return reasons;
}

/**
 * Faculty: needs attention when a review waited more than 5 days or 20+ wait, (Round 12C) when results are overdue,
 * or when a student's review request has waited 3+ days. No assignments given: not enough data.
 */
export function facultyHealth(
  s: Pick<Summary, 'waiting' | 'oldest_waiting_days' | 'assignments'>,
  extra: { overdue?: OverdueResult[]; requests?: RequestsWaiting | null } = {},
): Health {
  const reasons = reviewReasons(s);
  const overdue = overdueText(extra.overdue ?? []);
  if (overdue) reasons.push(overdue.charAt(0).toLowerCase() + overdue.slice(1));
  const requests = requestsText(extra.requests ?? null);
  if (requests) reasons.push(requests);
  if (reasons.length) return { status: 'needs_attention', reasons };
  if (s.assignments === 0) return { status: 'no_data', reasons: [] };
  return { status: 'on_track', reasons: [] };
}

/** Student: needs help after 2+ missed closed eligible assignments, or a last-3 released average below 50% (2+ results). */
export interface StudentHelp {
  needs_help: boolean;
  reasons: string[];
  missed: number;
  eligible: number;
  submitted: number;
  released: number;
  average: number | null;
  recent_average: number | null;
  last_submitted_at: string | null;
}
export function studentHelp(rows: WorkPair[], now: Date): StudentHelp {
  const pairs = uniquePairs(rows, now);
  const eligibleClosed = pairs.filter((p) => isClosed(p, now) && isEligible(p, now));
  const missed = eligibleClosed.filter((p) => !p.submission_id).length;
  const released = pairs
    .filter(isReleased)
    .sort((a, b) => (t(b.released_at) ?? 0) - (t(a.released_at) ?? 0))
    .map(scorePct);
  const last = released.slice(0, RULES.student.recent);
  const recent = last.length >= RULES.student.minResults ? mean(last) : null;
  const reasons: string[] = [];
  if (missed >= RULES.student.missed) reasons.push(`missed ${missed} assignments`);
  if (recent !== null && recent < RULES.student.average) reasons.push(`average ${pctText(recent)} in last ${last.length}`);
  const subs = pairs.filter((p) => p.submitted_at).map((p) => p.submitted_at!);
  const avg = mean(released);
  return {
    needs_help: reasons.length > 0,
    reasons,
    missed,
    eligible: eligibleClosed.length,
    submitted: eligibleClosed.length - missed,
    released: released.length,
    average: avg,
    recent_average: recent,
    last_submitted_at: subs.sort().at(-1) ?? null,
  };
}

// ---- Skills (rubric criteria grouped into categories) ------------------------------------------------------------

export interface SkillRow {
  student_id: string;
  category: string;
  label: string;
  marks: number;
  max_marks: number;
}
export interface WeakSkill {
  category: string;
  label: string;
  average: number;
  /** Students whose own average in this skill is below 60% */
  students_low: number;
  criteria: number;
}
/** The lowest-scoring skills (3+ marked criteria each, "Other" left out), weakest first. */
export function weakSkills(rows: SkillRow[], limit = 3): WeakSkill[] {
  const by = new Map<string, { label: string; marks: number; max: number; n: number; students: Map<string, { m: number; x: number }> }>();
  for (const r of rows) {
    if (r.category === 'other' || r.max_marks <= 0) continue;
    const c = by.get(r.category) ?? { label: r.label, marks: 0, max: 0, n: 0, students: new Map() };
    c.marks += r.marks;
    c.max += r.max_marks;
    c.n++;
    const s = c.students.get(r.student_id) ?? { m: 0, x: 0 };
    s.m += r.marks;
    s.x += r.max_marks;
    c.students.set(r.student_id, s);
    by.set(r.category, c);
  }
  return [...by.entries()]
    .filter(([, c]) => c.n >= RULES.skill.minCriteria)
    .map(([category, c]) => ({
      category,
      label: c.label,
      average: (c.marks / c.max) * 100,
      students_low: [...c.students.values()].filter((s) => (s.m / s.x) * 100 < RULES.skill.lowPct).length,
      criteria: c.n,
    }))
    .sort((a, b) => a.average - b.average || a.label.localeCompare(b.label))
    .slice(0, limit);
}

/** Strongest and weakest skill for one student (any number of criteria; "Other" left out). */
export function strongestWeakest(rows: SkillRow[]): { strongest: WeakSkill | null; weakest: WeakSkill | null } {
  // A single student has few criteria per skill: rank every skill they were marked on.
  const by = new Map<string, { label: string; m: number; x: number; n: number }>();
  for (const r of rows) {
    if (r.category === 'other' || r.max_marks <= 0) continue;
    const c = by.get(r.category) ?? { label: r.label, m: 0, x: 0, n: 0 };
    c.m += r.marks;
    c.x += r.max_marks;
    c.n++;
    by.set(r.category, c);
  }
  const list = [...by.entries()]
    .map(([category, c]) => ({ category, label: c.label, average: (c.m / c.x) * 100, students_low: 0, criteria: c.n }))
    .sort((a, b) => a.average - b.average || a.label.localeCompare(b.label));
  if (list.length < 2) return { strongest: list[0] ?? null, weakest: null };
  return { strongest: list[list.length - 1], weakest: list[0] };
}

// ---- One-line summaries ------------------------------------------------------------------------------------------

export interface Line {
  tone: 'warning' | 'neutral';
  text: string;
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function batchLine(h: Health, s: Pick<Summary, 'average' | 'on_time_rate'>, weakest: WeakSkill | null): Line {
  if (h.status === 'needs_attention') return { tone: 'warning', text: `Needs attention: ${h.reasons.join('; ')}.` };
  if (h.status === 'no_data')
    return {
      tone: 'neutral',
      text: h.reasons[0] === 'No closed assignments yet'
        ? 'Not enough data yet — the submission rate appears once the first assignment closes.'
        : 'Not enough data yet — results appear after the first assignment is released.',
    };
  const parts = [`Doing well: ${pctText(s.average!)} average`];
  if (s.on_time_rate !== null) parts.push(`${pctText(s.on_time_rate)} of work submitted on time`);
  let text = `${parts.join(', ')}.`;
  // Round 12 #14: a skill is "weak" only below 60%; a 93% skill is the lowest-scoring one, not a weak one.
  if (weakest && weakest.average < RULES.skill.lowPct) text += ` Weakest skill: ${weakest.label} — ${weakest.students_low} ${weakest.students_low === 1 ? 'student' : 'students'} scored below ${RULES.skill.lowPct}% here.`;
  else if (weakest) text += ` Lowest-scoring skill: ${weakest.label} (${pctText(weakest.average)} average).`;
  return { tone: 'neutral', text };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export function daysText(d: number): string {
  if (d < 1) return 'less than a day';
  const r = Math.round(d);
  return plural(r, 'day');
}

/**
 * Round 12 #15: the faculty report's line names the problem, not the tile numbers again ("Reviews are overdue. The oldest
 * submission has been waiting 7 days."). The page puts its action (View pending reviews) beside it.
 */
export function facultyLine(
  h: Health,
  s: Pick<Summary, 'assignments' | 'result_days' | 'waiting' | 'oldest_waiting_days'>,
  batches: number,
  extra: { overdue?: OverdueResult[]; requests?: RequestsWaiting | null } = {},
): Line {
  const teaches = `Teaches ${plural(batches, 'batch', 'batches')}.`;
  if (h.status === 'needs_attention') {
    const parts: string[] = [];
    if (s.oldest_waiting_days !== null && s.oldest_waiting_days > RULES.faculty.oldestDays) parts.push(`Reviews are overdue. The oldest submission has been waiting ${daysText(s.oldest_waiting_days)}.`);
    if (s.waiting >= RULES.faculty.waiting) parts.push(`${plural(s.waiting, 'review')} ${s.waiting === 1 ? 'is' : 'are'} waiting.`);
    // Round 12C: which assignments and how many days; how many review requests and how old.
    const overdue = overdueDetail(extra.overdue ?? []);
    if (overdue) parts.push(overdue);
    const r = extra.requests;
    if (r) parts.push(`${r.count === 1 ? 'A student review request has' : `${r.count} student review requests have`} waited ${RULES.faculty.requestDays}+ days (oldest ${daysText(r.oldest_days)}).`);
    return { tone: 'warning', text: parts.join(' ') || 'Reviews need attention.' };
  }
  if (s.assignments === 0) return { tone: 'neutral', text: `${teaches} Not enough data yet — no assignments given.` };
  return {
    tone: 'neutral',
    text: s.waiting ? `${teaches} On track: no review has waited more than ${RULES.faculty.oldestDays} days.` : `${teaches} On track: no reviews waiting.`,
  };
}

// ---- Round 14.3: Overview "How each domain is doing" and "How students are scoring" ---------------------------

export const OVERVIEW_DOMAINS = ['DA', 'DS', 'FSD', 'GenAI'] as const;
export type OverviewDomain = (typeof OVERVIEW_DOMAINS)[number];

/** Score bands with no gaps for decimal marks: <40, 40 to <60, 60 to <75, 75 to <90, 90 to 100. */
export const SCORE_BANDS = [40, 60, 75, 90] as const;
export function bandOf(pct: number): number {
  let i = 0;
  while (i < SCORE_BANDS.length && pct >= SCORE_BANDS[i]) i++;
  return i;
}

/** Released results in five bands, each (assignment, student) once (uniquePairs). */
export function scoreBands(rows: WorkPair[], now: Date): number[] {
  const out = [0, 0, 0, 0, 0];
  for (const p of uniquePairs(rows, now).filter(isReleased)) out[bandOf(scorePct(p))]++;
  return out;
}

export interface DomainRow {
  domain: OverviewDomain;
  assignments: number;
  expected: number;
  submitted: number;
  submission_rate: number | null;
  late: number;
  waiting: number;
  released: number;
  average: number | null;
  weakest: string | null;
}

/**
 * One row per domain, from the same summarize() the Overview tiles and batch reports use. A domain's rows are the
 * pairs of its batches, so an assignment given to batches of two domains counts in each.
 */
export function domainRows(
  batches: { id: string; domain: string }[],
  pairs: WorkPair[],
  skills: (SkillRow & { cohort_id: string; key: string })[],
  now: Date,
): DomainRow[] {
  const domainOf = new Map(batches.map((b) => [b.id, b.domain]));
  return OVERVIEW_DOMAINS.map((domain) => {
    const mine = pairs.filter((p) => domainOf.get(p.cohort_id) === domain);
    const s = summarize(mine, now);
    // A student reaching one result through two batches of the domain counts once (same key).
    const seen = new Set<string>();
    const skillList = skills.filter((r) => domainOf.get(r.cohort_id) === domain && !seen.has(r.key) && !!seen.add(r.key));
    return {
      domain,
      assignments: s.assignments,
      expected: s.expected,
      submitted: s.submitted,
      submission_rate: s.submission_rate,
      late: s.submitted - s.on_time,
      waiting: s.waiting,
      released: s.released,
      average: s.average,
      weakest: weakSkills(skillList, 1)[0]?.label ?? null,
    };
  });
}

/** "All" counts each result once even when its assignment belongs to two domains; each domain counts its own. */
export function scoreBandsByDomain(batches: { id: string; domain: string }[], pairs: WorkPair[], now: Date): Record<'all' | OverviewDomain, number[]> {
  const domainOf = new Map(batches.map((b) => [b.id, b.domain]));
  const out = { all: scoreBands(pairs, now) } as Record<'all' | OverviewDomain, number[]>;
  for (const d of OVERVIEW_DOMAINS) out[d] = scoreBands(pairs.filter((p) => domainOf.get(p.cohort_id) === d), now);
  return out;
}
