import { pool } from './db.js';
import { hideTest } from './testData.js';
import { WAITING_STATUSES } from './status.js';
import { isEligible } from './metrics.js';
import { CATEGORIES, CATEGORY_LABEL, categoryFor, type Category } from './categories.js';

/**
 * Numbers for the faculty cohort progress page and Today's cohort glance (admin reports: lib/reports.ts).
 * Every number comes from the database (rows read here, counted below). Each rule lives in one place:
 * atRiskReasons(), and eligibility in lib/metrics.ts. Nothing is estimated: a number with no data is null.
 */

const round1 = (n: number) => Math.round(n * 10) / 10;
const pct = (num: number, den: number) => (den > 0 ? round1((num / den) * 100) : null);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Waiting for a faculty member (not "reviewed": that one is saved and only waits for release). */
export const PENDING_REVIEW: readonly string[] = WAITING_STATUSES;
const IN_REVIEW = [...PENDING_REVIEW, 'reviewed'];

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


/** Where the numbers in scope come from (one flag per cohort): the seeded demo, real cohorts, or both. Shown on the accuracy card. */
export function dataSource(isDemo: boolean[]): 'demo' | 'real' | 'mixed' | 'none' {
  if (!isDemo.length) return 'none';
  if (isDemo.every(Boolean)) return 'demo';
  return isDemo.some(Boolean) ? 'mixed' : 'real';
}

interface Range {
  from: Date;
  to: Date;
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
  enrolled_at: string;
  removed_at: string | null;
  deactivated_at: string | null;
}

async function pairRows(cohortIds: string[], range: Range | null): Promise<PairRow[]> {
  if (!cohortIds.length) return [];
  const { rows } = await pool.query<PairRow>(
    `select a.id as assignment_id, a.title, a.total_marks::float as total_marks, a.deadline, a.published_at, ac.cohort_id,
            cs.student_id, p.name as student_name, cs.enrolled_at, cs.removed_at, p.deactivated_at,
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
  // Round 10: only work the student was eligible for (in the batch at the deadline; lib/metrics.ts). Before this,
  // a student who joined late counted as missing every assignment that closed before they joined.
  const now = new Date();
  return rows.filter((r) => isEligible(r, now));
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
const isMissing = (r: PairRow, now: Date) => !r.submission_id && isDue(r, now);
const isReleased = (r: PairRow) => r.status === 'released' && r.total_final !== null && r.total_marks > 0;
const scorePct = (r: PairRow) => (r.total_final! / r.total_marks) * 100;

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

// ---- At-risk students (every published assignment so far, not the date range) --------------------------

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

// ---- Cohort progress (faculty, and heads read-only) ------------------------------------------------------

/** Round 12B #17: 'scheduled' = reviewed and set to release later. A pair the student wasn't eligible for has no cell (Not assigned). */
export type CellState = 'released' | 'scheduled' | 'in_review' | 'submitted' | 'missing' | 'open';
export async function cohortProgress(cohortId: string, now = new Date()) {
  // Every read at once: one round trip of waiting instead of three.
  const [[cohort], rows, crit, { rows: enrolled }] = await Promise.all([
    cohortNames([cohortId]),
    pairRows([cohortId], null),
    criterionRows([cohortId], null),
    // Students enrolled but with no published assignment yet still show up (empty row).
    pool.query<{ id: string; name: string }>(
      `select p.id, p.name from public.cohort_students cs join public.profiles p on p.id = cs.student_id where cs.cohort_id = $1 and cs.removed_at is null and p.deactivated_at is null order by p.name`, // Round 14.2 #5: active students only, the admin batch report's rule
      [cohortId],
    ),
  ]);
  if (!cohort) return null;
  const assignments = [...new Map(rows.map((r) => [r.assignment_id, { id: r.assignment_id, title: r.title, deadline: r.deadline, total_marks: r.total_marks }])).values()].sort(
    (a, b) => +new Date(a.deadline) - +new Date(b.deadline),
  );
  const stats = new Map(studentStats(rows, now).map((s) => [s.student_id, s]));
  const state = (r: PairRow): CellState =>
    isReleased(r)
      ? 'released'
      : r.submission_id && r.release_at
        ? 'scheduled'
        : r.status && IN_REVIEW.includes(r.status)
          ? 'in_review'
          : r.submission_id
            ? 'submitted'
            : isDue(r, now)
              ? 'missing'
              : 'open';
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
