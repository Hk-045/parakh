import { pool } from './db.js';
import { hideTest } from './testData.js';
import { CATEGORIES, CATEGORY_LABEL, categoryFor, type Category } from './categories.js';

/**
 * Numbers for the head command center, the at-risk list and the faculty cohort progress page.
 * Every number comes from the database (rows read here, counted below). Each rule lives in one place:
 * cohortStatus(), atRiskReasons(), accuracy(). Nothing is estimated: a number with no data is null.
 */

const round1 = (n: number) => Math.round(n * 10) / 10;
const pct = (num: number, den: number) => (den > 0 ? round1((num / den) * 100) : null);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Waiting for a faculty member (not "reviewed": that one is saved and only waits for release). */
export const PENDING_REVIEW = ['ai_draft_ready', 'under_review', 'needs_manual_review', 'manual_review'];
const IN_REVIEW = [...PENDING_REVIEW, 'reviewed'];

// ---- Rules (one place each; the UI shows the text in tooltips) -------------------------------------------

export const STATUS_RULE = { at_risk: { avg: 60, rate: 75 }, watch: { avg: 70, rate: 85 } };
export const STATUS_RULE_TEXT =
  `At risk: average below ${STATUS_RULE.at_risk.avg}% or submission rate below ${STATUS_RULE.at_risk.rate}%. ` +
  `Watch: average below ${STATUS_RULE.watch.avg}% or submission rate below ${STATUS_RULE.watch.rate}%. Otherwise on track.`;
export type CohortStatus = 'on_track' | 'watch' | 'at_risk' | 'no_data';

export function cohortStatus(avgPct: number | null, ratePct: number | null): CohortStatus {
  if (avgPct === null && ratePct === null) return 'no_data';
  const below = (v: number | null, limit: number) => v !== null && v < limit;
  if (below(avgPct, STATUS_RULE.at_risk.avg) || below(ratePct, STATUS_RULE.at_risk.rate)) return 'at_risk';
  if (below(avgPct, STATUS_RULE.watch.avg) || below(ratePct, STATUS_RULE.watch.rate)) return 'watch';
  return 'on_track';
}

/** Why a cohort is At risk or Watch, in a few words: the number(s) that crossed the line ("72% submitted", "avg 64%"). */
export function cohortStatusReason(avgPct: number | null, ratePct: number | null): string | null {
  const status = cohortStatus(avgPct, ratePct);
  if (status !== 'at_risk' && status !== 'watch') return null;
  const limits = STATUS_RULE[status];
  const parts: string[] = [];
  if (ratePct !== null && ratePct < limits.rate) parts.push(`${Math.round(ratePct)}% submitted`);
  if (avgPct !== null && avgPct < limits.avg) parts.push(`avg ${Math.round(avgPct)}%`);
  return parts.join(', ');
}

export const AT_RISK_RULE = { missing: 2, recent: 3, minResults: 2, avg: 50 };
export const AT_RISK_RULE_TEXT =
  `At risk: ${AT_RISK_RULE.missing} or more missing submissions (deadline passed), or an average below ${AT_RISK_RULE.avg}% ` +
  `over the last ${AT_RISK_RULE.recent} released results (needs at least ${AT_RISK_RULE.minResults}).`;

/** Reasons a student is at risk ("3 missing", "Avg 41%"); empty when they are not. */
export function atRiskReasons(missing: number, recentPcts: number[]): string[] {
  const out: string[] = [];
  if (missing >= AT_RISK_RULE.missing) out.push(`${missing} missing`);
  const last = recentPcts.slice(0, AT_RISK_RULE.recent);
  if (last.length >= AT_RISK_RULE.minResults) {
    const avg = mean(last)!;
    if (avg < AT_RISK_RULE.avg) out.push(`Avg ${Math.round(avg)}%`);
  }
  return out;
}

export const ACCURACY_MIN_CRITERIA = 20;

/** Where the numbers in scope come from (one flag per cohort): the seeded demo, real cohorts, or both. Shown on the accuracy card. */
export function dataSource(isDemo: boolean[]): 'demo' | 'real' | 'mixed' | 'none' {
  if (!isDemo.length) return 'none';
  if (isDemo.every(Boolean)) return 'demo';
  return isDemo.some(Boolean) ? 'mixed' : 'real';
}

// ---- Scope ---------------------------------------------------------------------------------------------

export interface Range {
  from: Date;
  to: Date;
}
export const DAYS = [7, 30, 90] as const;
export function rangeFor(days: number, now = new Date()): { current: Range; previous: Range } {
  const ms = days * 86_400_000;
  return { current: { from: new Date(now.getTime() - ms), to: now }, previous: { from: new Date(now.getTime() - 2 * ms), to: new Date(now.getTime() - ms) } };
}

// ---- Rows ----------------------------------------------------------------------------------------------

/** One row per (assignment given to a cohort) × (student enrolled in that cohort), with the latest submission. */
interface PairRow {
  assignment_id: string;
  title: string;
  total_marks: number;
  deadline: string;
  published_at: string;
  cohort_id: string;
  student_id: string;
  student_name: string;
  submission_id: string | null;
  /** The cohort the submission was made in (one student can reach one assignment through two cohorts) */
  sub_cohort_id: string | null;
  status: string | null;
  is_late: boolean | null;
  submitted_at: string | null;
  total_final: number | null;
  released_at: string | null;
  /** Faculty released it for after the deadline (scheduled); not waiting for a review any more */
  release_at: string | null;
}

async function pairRows(cohortIds: string[], range: Range | null): Promise<PairRow[]> {
  if (!cohortIds.length) return [];
  const { rows } = await pool.query<PairRow>(
    `select a.id as assignment_id, a.title, a.total_marks::float as total_marks, a.deadline, a.published_at, ac.cohort_id,
            cs.student_id, p.name as student_name,
            s.id as submission_id, s.cohort_id as sub_cohort_id, s.status, s.is_late, s.submitted_at,
            case when s.status = 'released' then e.total_final::float end as total_final,
            case when s.status = 'released' then e.released_at end as released_at,
            case when s.status <> 'released' then e.release_at end as release_at
       from public.assignments a
       join public.assignment_cohorts ac on ac.assignment_id = a.id
       join public.cohort_students cs on cs.cohort_id = ac.cohort_id
       join public.profiles p on p.id = cs.student_id
       left join public.submissions s on s.assignment_id = a.id and s.student_id = cs.student_id and s.is_latest
       left join public.evaluations e on e.submission_id = s.id
      where a.status = 'published' and ac.cohort_id = any($1::uuid[])${hideTest('a')}
        and ($2::timestamptz is null or a.published_at >= $2) and ($3::timestamptz is null or a.published_at < $3)`,
    [cohortIds, range?.from ?? null, range?.to ?? null],
  );
  return rows;
}

/**
 * One row per student's piece of work. An assignment given to two cohorts a student is in yields two
 * pair rows for the same submission; org-level counts, averages and lists count it once (the row of the
 * cohort it was submitted in). Per-cohort views filter by cohort first, so they keep their own row.
 */
export function uniqueWork<T extends { assignment_id: string; student_id: string; cohort_id: string; sub_cohort_id: string | null }>(rows: T[]): T[] {
  const by = new Map<string, T>();
  for (const r of rows) {
    const k = `${r.assignment_id}|${r.student_id}`;
    const had = by.get(k);
    if (!had || (r.sub_cohort_id && r.cohort_id === r.sub_cohort_id && had.cohort_id !== had.sub_cohort_id)) by.set(k, r);
  }
  return [...by.values()];
}

const isDue = (r: PairRow, now: Date) => new Date(r.deadline) < now;
const isReleased = (r: PairRow) => r.status === 'released' && r.total_final !== null && r.total_marks > 0;
const scorePct = (r: PairRow) => (r.total_final! / r.total_marks) * 100;
const isMissing = (r: PairRow, now: Date) => !r.submission_id && isDue(r, now);
/** Audit P1-13: three separate states. Waiting for faculty; reviewed (saved) but not released; scheduled to release. */
const isScheduled = (r: PairRow) => !!r.release_at && r.status !== 'released';
const isPending = (r: PairRow) => !!r.status && PENDING_REVIEW.includes(r.status) && !isScheduled(r);
const isReviewedOnly = (r: PairRow) => r.status === 'reviewed' && !isScheduled(r);

/** A weakest category needs this many released criteria behind it before it is named without a count. */
export const WEAKEST_MIN_CRITERIA = 3;

/** Released criteria: final marks next to the AI's, with the criterion's category. */
interface CriterionRow {
  cohort_id: string;
  assignment_id: string;
  title: string;
  marks: number;
  max_marks: number;
  ai_marks: number | null;
  category: Category;
}

async function criterionRows(cohortIds: string[], range: Range | null): Promise<CriterionRow[]> {
  if (!cohortIds.length) return [];
  const { rows } = await pool.query(
    `select ac.cohort_id, a.id as assignment_id, a.title,
            (c->>'marks')::float as marks, (c->>'max_marks')::float as max_marks, (c->>'ai_marks')::float as ai_marks,
            coalesce(rc.name, c->>'name') as name, coalesce(rc.description, '') as description, rc.category
       from public.assignments a
       join public.assignment_cohorts ac on ac.assignment_id = a.id
       join public.cohort_students cs on cs.cohort_id = ac.cohort_id
       join public.submissions s on s.assignment_id = a.id and s.student_id = cs.student_id and s.is_latest and s.status = 'released'
       join public.evaluations e on e.submission_id = s.id
       cross join lateral jsonb_array_elements(coalesce(e.final_result->'criteria', '[]'::jsonb)) c
       left join public.rubric_criteria rc on rc.id::text = c->>'criterion_id'
      where a.status = 'published' and ac.cohort_id = any($1::uuid[])${hideTest('a')}
        and ($2::timestamptz is null or a.published_at >= $2) and ($3::timestamptz is null or a.published_at < $3)`,
    [cohortIds, range?.from ?? null, range?.to ?? null],
  );
  return rows
    .filter((r) => r.max_marks > 0 && r.marks !== null)
    .map((r) => ({
      cohort_id: r.cohort_id,
      assignment_id: r.assignment_id,
      title: r.title,
      marks: r.marks,
      max_marks: r.max_marks,
      ai_marks: r.ai_marks,
      category: categoryFor(r.name ?? '', r.description, r.category),
    }));
}

interface ConcernRow {
  cohort_id: string;
  status: string;
  marks_changed: boolean;
}
async function concernRows(cohortIds: string[], range: Range | null): Promise<ConcernRow[]> {
  if (!cohortIds.length) return [];
  const { rows } = await pool.query<ConcernRow>(
    `select ac.cohort_id, co.status, co.marks_changed
       from public.concerns co
       join public.evaluations e on e.id = co.evaluation_id
       join public.submissions s on s.id = e.submission_id
       join public.assignments a on a.id = s.assignment_id
       join public.assignment_cohorts ac on ac.assignment_id = a.id and ac.cohort_id = s.cohort_id
      where ac.cohort_id = any($1::uuid[])${hideTest('a')}
        and ($2::timestamptz is null or a.published_at >= $2) and ($3::timestamptz is null or a.published_at < $3)`,
    [cohortIds, range?.from ?? null, range?.to ?? null],
  );
  return rows;
}

// ---- KPIs ----------------------------------------------------------------------------------------------

export interface Kpis {
  assignments: number;
  submissions: number;
  /** % of due (deadline passed) student-assignment pairs that were submitted; null before any deadline */
  submission_rate: number | null;
  expected_due: number;
  pending_review: number;
  reviewed_not_released: number;
  /** Released for after the deadline; counted in neither of the two above */
  scheduled_release: number;
  late: number;
  missing: number;
  late_or_missing: number;
  released: number;
  /** Average of released results, % of the assignment total (after any late penalty); null with no released results */
  average: number | null;
  concerns_open: number;
  concerns_total: number;
  concerns_changed: number;
}

function kpisFrom(all: PairRow[], concerns: ConcernRow[], now: Date): Kpis {
  const rows = uniqueWork(all);
  const due = rows.filter((r) => isDue(r, now));
  const released = rows.filter(isReleased);
  const late = rows.filter((r) => r.submission_id && r.is_late).length;
  const missing = rows.filter((r) => isMissing(r, now)).length;
  const avg = mean(released.map(scorePct));
  return {
    assignments: new Set(rows.map((r) => r.assignment_id)).size,
    submissions: rows.filter((r) => r.submission_id).length,
    submission_rate: pct(due.filter((r) => r.submission_id).length, due.length),
    expected_due: due.length,
    pending_review: rows.filter(isPending).length,
    reviewed_not_released: rows.filter(isReviewedOnly).length,
    scheduled_release: rows.filter(isScheduled).length,
    late,
    missing,
    late_or_missing: late + missing,
    released: released.length,
    average: avg === null ? null : round1(avg),
    concerns_open: concerns.filter((c) => c.status !== 'resolved').length,
    concerns_total: concerns.length,
    concerns_changed: concerns.filter((c) => c.marks_changed).length,
  };
}

/**
 * Change vs the previous period of the same length. Only where the previous period has the data the
 * number needs (no assignments then -> no arrows; no released results then -> no average arrow).
 * Pending review has no trend: we keep no history of the queue.
 */
export interface Trends {
  assignments?: number;
  submission_rate?: number;
  late_or_missing?: number;
  average?: number;
  concerns_total?: number;
}
export function trendsFrom(cur: Kpis, prev: Kpis): Trends {
  const t: Trends = {};
  if (prev.assignments === 0) return t;
  t.assignments = cur.assignments - prev.assignments;
  t.late_or_missing = cur.late_or_missing - prev.late_or_missing;
  t.concerns_total = cur.concerns_total - prev.concerns_total;
  if (prev.submission_rate !== null && cur.submission_rate !== null) t.submission_rate = round1(cur.submission_rate - prev.submission_rate);
  if (prev.average !== null && cur.average !== null) t.average = round1(cur.average - prev.average);
  return t;
}

// ---- Accuracy (AI marks vs the faculty's final marks) ---------------------------------------------------

export interface Accuracy {
  enough: boolean;
  criteria: number;
  min_criteria: number;
  kept_pct: number | null;
  avg_change: number | null;
  within_1_pct: number | null;
  /** Round 5 P1-4: the exact count behind the share ("304 of 305 within 1 mark") */
  within_1_count?: number;
  most_changed: { category: Category; label: string; changed_pct: number } | null;
}
export function accuracy(rows: CriterionRow[]): Accuracy {
  const withAi = rows.filter((r) => r.ai_marks !== null && !Number.isNaN(r.ai_marks));
  const base = { criteria: withAi.length, min_criteria: ACCURACY_MIN_CRITERIA };
  if (withAi.length < ACCURACY_MIN_CRITERIA) return { enough: false, ...base, kept_pct: null, avg_change: null, within_1_pct: null, most_changed: null };
  const diff = (r: CriterionRow) => Math.abs(r.marks - r.ai_marks!);
  const changed = (r: CriterionRow) => diff(r) > 1e-6;
  const byCat = new Map<Category, { n: number; changed: number }>();
  for (const r of withAi) {
    const c = byCat.get(r.category) ?? { n: 0, changed: 0 };
    c.n++;
    if (changed(r)) c.changed++;
    byCat.set(r.category, c);
  }
  let most: Accuracy['most_changed'] = null;
  for (const [category, c] of byCat) {
    if (!c.changed) continue;
    const share = (c.changed / c.n) * 100;
    if (!most || share > most.changed_pct) most = { category, label: CATEGORY_LABEL[category], changed_pct: round1(share) };
  }
  return {
    enough: true,
    ...base,
    kept_pct: pct(withAi.filter((r) => !changed(r)).length, withAi.length),
    avg_change: Math.round(mean(withAi.map(diff))! * 100) / 100,
    within_1_pct: pct(withAi.filter((r) => diff(r) <= 1 + 1e-6).length, withAi.length),
    within_1_count: withAi.filter((r) => diff(r) <= 1 + 1e-6).length,
    most_changed: most,
  };
}

// ---- Heatmap and distribution ---------------------------------------------------------------------------

export interface HeatCell {
  cohort_id: string;
  category: Category;
  pct: number;
  criteria: number;
  assignments: { id: string; title: string; criteria: number }[];
}
export function heatmap(rows: CriterionRow[]): { categories: { key: Category; label: string }[]; cells: HeatCell[] } {
  const cells = new Map<string, { cohort_id: string; category: Category; marks: number; max: number; n: number; a: Map<string, { title: string; n: number }> }>();
  for (const r of rows) {
    const k = `${r.cohort_id}|${r.category}`;
    const c = cells.get(k) ?? { cohort_id: r.cohort_id, category: r.category, marks: 0, max: 0, n: 0, a: new Map() };
    c.marks += r.marks;
    c.max += r.max_marks;
    c.n++;
    const a = c.a.get(r.assignment_id) ?? { title: r.title, n: 0 };
    a.n++;
    c.a.set(r.assignment_id, a);
    cells.set(k, c);
  }
  const used = new Set([...cells.values()].map((c) => c.category));
  return {
    categories: CATEGORIES.filter((c) => used.has(c)).map((key) => ({ key, label: CATEGORY_LABEL[key] })),
    cells: [...cells.values()].map((c) => ({
      cohort_id: c.cohort_id,
      category: c.category,
      pct: round1((c.marks / c.max) * 100),
      criteria: c.n,
      assignments: [...c.a.entries()].map(([id, x]) => ({ id, title: x.title, criteria: x.n })),
    })),
  };
}

export const BUCKETS = [
  { label: '0–40', min: 0, max: 40 },
  { label: '40–55', min: 40, max: 55 },
  { label: '55–70', min: 55, max: 70 },
  { label: '70–85', min: 70, max: 85 },
  { label: '85–100', min: 85, max: 100.0001 },
];
export function distribution(rows: PairRow[]) {
  const scores = uniqueWork(rows).filter(isReleased).map(scorePct);
  return { total: scores.length, buckets: BUCKETS.map((b) => ({ label: b.label, count: scores.filter((s) => s >= b.min && s < b.max).length })) };
}

// ---- At-risk students (every published assignment so far, not the date range) --------------------------

export interface AtRiskStudent {
  student_id: string;
  name: string;
  cohort_id: string;
  cohort_name: string;
  missing: number;
  recent_avg: number | null;
  reasons: string[];
}
function studentStats(rows: PairRow[], now: Date) {
  const by = new Map<string, PairRow[]>();
  for (const r of rows) {
    const k = `${r.student_id}|${r.cohort_id}`;
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  return [...by.values()].map((list) => {
    const recent = list
      .filter(isReleased)
      .sort((a, b) => +new Date(b.deadline) - +new Date(a.deadline))
      .map(scorePct);
    const missing = list.filter((r) => isMissing(r, now)).length;
    const last = recent.slice(0, AT_RISK_RULE.recent);
    return {
      student_id: list[0].student_id,
      name: list[0].student_name,
      cohort_id: list[0].cohort_id,
      missing,
      average: recent.length ? round1(mean(recent)!) : null,
      recent_avg: last.length ? round1(mean(last)!) : null,
      reasons: atRiskReasons(missing, recent),
      rows: list,
    };
  });
}

async function cohortNames(ids: string[]) {
  const { rows } = await pool.query<{ id: string; name: string; domain: string; faculty: string | null; students: number }>(
    `select c.id, c.name, c.domain,
            (select string_agg(p.name, ', ' order by p.name) from public.cohort_faculty cf join public.profiles p on p.id = cf.faculty_id where cf.cohort_id = c.id) as faculty,
            (select count(*)::int from public.cohort_students cs where cs.cohort_id = c.id) as students
       from public.cohorts c where c.id = any($1::uuid[]) order by c.name`,
    [ids],
  );
  return rows;
}

export async function atRiskStudents(cohortIds: string[], now = new Date()): Promise<AtRiskStudent[]> {
  const [rows, cohorts] = await Promise.all([pairRows(cohortIds, null), cohortNames(cohortIds)]);
  const name = new Map(cohorts.map((c) => [c.id, c.name]));
  return studentStats(rows, now)
    .filter((s) => s.reasons.length)
    .map(({ rows: _r, average: _a, ...s }) => ({ ...s, cohort_name: name.get(s.cohort_id) ?? '' }))
    .sort((a, b) => b.reasons.length - a.reasons.length || b.missing - a.missing || (a.recent_avg ?? 101) - (b.recent_avg ?? 101) || a.name.localeCompare(b.name));
}

// ---- Head overview --------------------------------------------------------------------------------------

export async function headOverview(cohortIds: string[], days: number, now = new Date()) {
  const { current, previous } = rangeFor(days, now);
  const [rows, prevRows, crit, concerns, prevConcerns, cohorts, risk] = await Promise.all([
    pairRows(cohortIds, current),
    pairRows(cohortIds, previous),
    criterionRows(cohortIds, current),
    concernRows(cohortIds, current),
    concernRows(cohortIds, previous),
    cohortNames(cohortIds),
    atRiskStudents(cohortIds, now),
  ]);
  const kpis = kpisFrom(rows, concerns, now);
  const prev = kpisFrom(prevRows, prevConcerns, now);
  // Round 5 P1-5: a submission reached through two cohorts counts once, in the cohort /head/list puts it in
  // (uniqueWork), so the table's pending / late / missing add up to the KPI cards.
  const unique = uniqueWork(rows);
  const cohortTable = cohorts.map((c) => {
    const mine = unique.filter((r) => r.cohort_id === c.id);
    const k = kpisFrom(
      rows.filter((r) => r.cohort_id === c.id),
      concerns.filter((x) => x.cohort_id === c.id),
      now,
    );
    return {
      id: c.id,
      name: c.name,
      domain: c.domain,
      faculty: c.faculty,
      students: c.students,
      assignments: k.assignments,
      submission_rate: k.submission_rate,
      pending: mine.filter(isPending).length,
      late: mine.filter((r) => r.submission_id && r.is_late).length,
      missing: mine.filter((r) => isMissing(r, now)).length,
      average: k.average,
      concerns_total: k.concerns_total,
      concerns_changed: k.concerns_changed,
      at_risk_students: risk.filter((s) => s.cohort_id === c.id).length,
      status: cohortStatus(k.average, k.submission_rate),
      status_reason: cohortStatusReason(k.average, k.submission_rate),
    };
  });
  return {
    days,
    from: current.from.toISOString(),
    kpis,
    trends: trendsFrom(kpis, prev),
    cohorts: cohortTable,
    status_rule: STATUS_RULE_TEXT,
    heatmap: heatmap(crit),
    distribution: distribution(rows),
    at_risk: { total: risk.length, rule: AT_RISK_RULE_TEXT, top: risk.slice(0, 5) },
    accuracy: accuracy(crit),
  };
}

/** Drill-down lists behind each KPI card (same rows, same definitions as the numbers). */
export const LIST_KINDS = ['assignments', 'submissions', 'pending', 'late_missing', 'released', 'concerns'] as const;
export type ListKind = (typeof LIST_KINDS)[number];

export async function headList(cohortIds: string[], days: number, kind: ListKind, now = new Date()) {
  const { current } = rangeFor(days, now);
  const cohorts = await cohortNames(cohortIds);
  const cname = new Map(cohorts.map((c) => [c.id, c.name]));
  if (kind === 'concerns') {
    const { rows } = await pool.query(
      `select co.id, co.status, co.marks_changed, co.created_at, co.criterion_name, p.name as student_name, a.title as assignment_title, s.cohort_id
         from public.concerns co
         join public.evaluations e on e.id = co.evaluation_id
         join public.submissions s on s.id = e.submission_id
         join public.assignments a on a.id = s.assignment_id
         join public.profiles p on p.id = co.student_id
        where s.cohort_id = any($1::uuid[]) and a.published_at >= $2 and a.published_at < $3${hideTest('a')}
        order by co.created_at desc`,
      [cohortIds, current.from, current.to],
    );
    return rows.map((r) => ({
      key: r.id,
      student: r.student_name,
      cohort: cname.get(r.cohort_id) ?? '',
      assignment: r.assignment_title,
      status: r.status,
      detail: `${r.criterion_name ?? 'Overall'}${r.marks_changed ? ' · marks changed' : ''}`,
      when: r.created_at,
      score: null as number | null,
    }));
  }
  const rows = await pairRows(cohortIds, current);
  if (kind === 'assignments') {
    const by = new Map<string, PairRow[]>();
    for (const r of rows) by.set(`${r.assignment_id}|${r.cohort_id}`, [...(by.get(`${r.assignment_id}|${r.cohort_id}`) ?? []), r]);
    return [...by.values()].map((list) => {
      const r = list[0];
      return {
        key: `${r.assignment_id}|${r.cohort_id}`,
        student: null as string | null,
        cohort: cname.get(r.cohort_id) ?? '',
        assignment: r.title,
        status: isDue(r, now) ? 'closed' : 'open',
        detail: `${list.filter((x) => x.submission_id).length} of ${list.length} submitted`,
        when: r.deadline,
        score: null as number | null,
      };
    });
  }
  const pick: Record<Exclude<ListKind, 'assignments' | 'concerns'>, (r: PairRow) => boolean> = {
    submissions: (r) => !!r.submission_id,
    pending: isPending,
    late_missing: (r) => (!!r.submission_id && !!r.is_late) || isMissing(r, now),
    released: isReleased,
  };
  return uniqueWork(rows).filter(pick[kind]).map((r) => ({
    key: `${r.assignment_id}|${r.student_id}`,
    student: r.student_name,
    cohort: cname.get(r.cohort_id) ?? '',
    assignment: r.title,
    status: r.submission_id ? (r.status as string) : 'missing',
    detail: r.submission_id ? (r.is_late ? 'late' : 'on time') : 'deadline passed',
    when: r.submitted_at ?? r.deadline,
    score: isReleased(r) ? round1(scorePct(r)) : null,
  }));
}

// ---- Cohort progress (faculty, and heads read-only) ------------------------------------------------------

export type CellState = 'released' | 'in_review' | 'submitted' | 'missing' | 'open';
export async function cohortProgress(cohortId: string, now = new Date()) {
  // Every read at once: one round trip of waiting instead of three.
  const [[cohort], rows, crit, { rows: enrolled }] = await Promise.all([
    cohortNames([cohortId]),
    pairRows([cohortId], null),
    criterionRows([cohortId], null),
    // Students enrolled but with no published assignment yet still show up (empty row).
    pool.query<{ id: string; name: string }>(
      `select p.id, p.name from public.cohort_students cs join public.profiles p on p.id = cs.student_id where cs.cohort_id = $1 order by p.name`,
      [cohortId],
    ),
  ]);
  if (!cohort) return null;
  const assignments = [...new Map(rows.map((r) => [r.assignment_id, { id: r.assignment_id, title: r.title, deadline: r.deadline, total_marks: r.total_marks }])).values()].sort(
    (a, b) => +new Date(a.deadline) - +new Date(b.deadline),
  );
  const stats = new Map(studentStats(rows, now).map((s) => [s.student_id, s]));
  const state = (r: PairRow): CellState =>
    isReleased(r) ? 'released' : r.status && IN_REVIEW.includes(r.status) ? 'in_review' : r.submission_id ? 'submitted' : isDue(r, now) ? 'missing' : 'open';
  const students = enrolled.map((p) => {
    const s = stats.get(p.id);
    const cells: Record<string, { state: CellState; score: number | null; late: boolean }> = {};
    for (const r of s?.rows ?? []) cells[r.assignment_id] = { state: state(r), score: isReleased(r) ? r.total_final : null, late: !!r.is_late };
    return { id: p.id, name: p.name, average: s?.average ?? null, missing: s?.missing ?? 0, at_risk: s?.reasons ?? [], cells };
  });
  const released = rows.filter(isReleased);
  const heat = heatmap(crit);
  // A category judged on fewer than 3 criteria is a thin signal ("Edge cases 0%" from one criterion):
  // categories with 3+ criteria come first, and a thin one carries its count so the UI can say so.
  const weakest = heat.cells
    .filter((c) => c.category !== 'other')
    .sort((a, b) => Number(b.criteria >= WEAKEST_MIN_CRITERIA) - Number(a.criteria >= WEAKEST_MIN_CRITERIA) || a.pct - b.pct)
    .slice(0, 2)
    .map((c) => ({ category: c.category, label: CATEGORY_LABEL[c.category], pct: c.pct, criteria: c.criteria }));
  return {
    cohort: { id: cohort.id, name: cohort.name, domain: cohort.domain, faculty: cohort.faculty },
    assignments,
    students,
    average: released.length ? round1(mean(released.map(scorePct))!) : null,
    released: released.length,
    at_risk_count: students.filter((s) => s.at_risk.length).length,
    at_risk_rule: AT_RISK_RULE_TEXT,
    weakest,
  };
}
