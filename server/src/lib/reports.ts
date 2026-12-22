/**
 * Round 10: admin reports (Overview, Batches, Faculty, student profile). Reads rows for the batches in scope,
 * then every number comes from lib/metrics.ts, so each definition lives in one place.
 */
import { pool } from './db.js';
import { hideTest } from './testData.js';
import { CATEGORY_LABEL, categoryFor } from './categories.js';
import {
  RULE_TEXT,
  batchHealth,
  batchLine,
  domainRows,
  scoreBandsByDomain,
  facultyHealth,
  facultyLine,
  isClosed,
  isEligible,
  overdueResults,
  overdueText,
  perAssignment,
  requestsText,
  requestsWaiting,
  reviewReasons,
  scorePct,
  strongestWeakest,
  studentHelp,
  summarize,
  uniquePairs,
  waitingDays,
  weakSkills,
  type OverdueResult,
  type RequestRow,
  type SkillRow,
  type WorkPair,
} from './metrics.js';
import { isFailedEvaluation, reviewState } from './status.js';

export interface BatchInfo {
  id: string;
  name: string;
  domain: string;
  program: string;
  start_date: string | null;
  archived_at: string | null;
  is_demo: boolean;
  /** Active students now (not removed, not deactivated) */
  students: number;
  faculty: { id: string; name: string }[];
}

export async function batchesIn(ids: string[]): Promise<BatchInfo[]> {
  if (!ids.length) return [];
  const { rows } = await pool.query<BatchInfo>(
    `select c.id, c.name, c.domain, c.program, c.start_date, c.archived_at, c.is_demo,
            (select count(*)::int from public.cohort_students cs join public.profiles p on p.id = cs.student_id
              where cs.cohort_id = c.id and cs.removed_at is null and p.deactivated_at is null) as students,
            coalesce((select json_agg(json_build_object('id', p.id, 'name', p.name) order by p.name)
                        from public.cohort_faculty cf join public.profiles p on p.id = cf.faculty_id
                       where cf.cohort_id = c.id), '[]') as faculty
       from public.cohorts c where c.id = any($1::uuid[]) order by c.start_date nulls last, c.name`,
    [ids],
  );
  return rows;
}

/**
 * Round 13 #2: admin totals (Overview tiles, its attention list, Faculty reports) count only batches that are not
 * archived, as the archive dialog promises ("archived batches leave lists and reports"). An assignment shared with an
 * active and an archived batch still counts once, through the active one. Students' own history keeps everything.
 */
export async function activeBatchIds(ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const { rows } = await pool.query<{ id: string }>(`select id from public.cohorts where id = any($1::uuid[]) and archived_at is null`, [ids]);
  return rows.map((r) => r.id);
}

/** Every (assignment given to a batch) × (student ever enrolled there), with the latest submission and its evaluation. */
export async function workPairs(cohortIds: string[]): Promise<WorkPair[]> {
  if (!cohortIds.length) return [];
  const { rows } = await pool.query<WorkPair>(
    `select a.id as assignment_id, a.title, a.created_by, a.total_marks::float as total_marks, a.deadline,
            ac.cohort_id, cs.student_id, p.name as student_name,
            cs.enrolled_at, cs.removed_at, p.deactivated_at,
            s.id as submission_id, s.cohort_id as sub_cohort_id, s.status, s.is_late, s.submitted_at, s.manual_review_reason as failed_reason,
            coalesce(e.created_at, s.submitted_at) as ready_at,
            case when s.status = 'released' then e.total_final::float end as total_final,
            case when s.status = 'released' then e.released_at end as released_at,
            case when s.status <> 'released' then e.release_at end as release_at,
            case when s.status = 'released' then (
              select case when count(*) filter (where c ? 'ai_marks' and c->>'ai_marks' is not null) = 0 then null
                          else bool_or(c->>'ai_marks' is not null and abs((c->>'marks')::float - (c->>'ai_marks')::float) > 1e-6) end
                from jsonb_array_elements(coalesce(e.final_result->'criteria', '[]'::jsonb)) c) end as ai_changed
       from public.assignments a
       join public.assignment_cohorts ac on ac.assignment_id = a.id
       join public.cohort_students cs on cs.cohort_id = ac.cohort_id
       join public.profiles p on p.id = cs.student_id
       left join public.submissions s on s.assignment_id = a.id and s.student_id = cs.student_id and s.is_latest
       left join public.evaluations e on e.submission_id = s.id
      where a.status = 'published' and ac.cohort_id = any($1::uuid[])${hideTest('a')}`,
    [cohortIds],
  );
  return rows;
}

/**
 * Round 12C: students' review requests (concerns) on assignments in these batches, with the faculty member who made the
 * assignment (the one who answers them). Resolved ones too: the rule leaves them out (lib/metrics requestsWaiting).
 */
async function requestRows(cohortIds: string[]): Promise<(RequestRow & { faculty_id: string | null })[]> {
  if (!cohortIds.length) return [];
  const { rows } = await pool.query(
    `select a.created_by as faculty_id, co.created_at, co.status
       from public.concerns co
       join public.evaluations e on e.id = co.evaluation_id
       join public.submissions s on s.id = e.submission_id
       join public.assignments a on a.id = s.assignment_id
      where s.cohort_id = any($1::uuid[])${hideTest('a')}`,
    [cohortIds],
  );
  return rows;
}

/** Released skill marks (final), one row per criterion, with the batch it was given in. */
async function skillRows(cohortIds: string[], studentId?: string): Promise<(SkillRow & { cohort_id: string; key: string })[]> {
  if (!cohortIds.length) return [];
  const { rows } = await pool.query(
    `select distinct on (s.id, c->>'criterion_id', ac.cohort_id) ac.cohort_id, s.student_id, s.id || ':' || coalesce(c->>'criterion_id', c->>'name') as key,
            (c->>'marks')::float as marks, (c->>'max_marks')::float as max_marks,
            coalesce(rc.name, c->>'name') as name, coalesce(rc.description, '') as description, rc.category
       from public.assignments a
       join public.assignment_cohorts ac on ac.assignment_id = a.id
       join public.cohort_students cs on cs.cohort_id = ac.cohort_id
       join public.submissions s on s.assignment_id = a.id and s.student_id = cs.student_id and s.is_latest and s.status = 'released'
       join public.evaluations e on e.submission_id = s.id
       cross join lateral jsonb_array_elements(coalesce(e.final_result->'criteria', '[]'::jsonb)) c
       left join public.rubric_criteria rc on rc.id::text = c->>'criterion_id'
      where a.status = 'published' and ac.cohort_id = any($1::uuid[])${hideTest('a')}
        and ($2::uuid is null or s.student_id = $2)`,
    [cohortIds, studentId ?? null],
  );
  return rows
    .filter((r) => r.max_marks > 0 && r.marks !== null)
    .map((r) => {
      const category = categoryFor(r.name ?? '', r.description, r.category);
      return { cohort_id: r.cohort_id, key: r.key, student_id: r.student_id, category, label: CATEGORY_LABEL[category], marks: r.marks, max_marks: r.max_marks };
    });
}

// ---- Batches -------------------------------------------------------------------------------------------------------

function batchRow(b: BatchInfo, pairs: WorkPair[], now: Date) {
  const mine = pairs.filter((p) => p.cohort_id === b.id);
  const s = summarize(mine, now);
  const per = perAssignment(mine, now);
  const health = batchHealth(s, per);
  return {
    id: b.id,
    name: b.name,
    domain: b.domain,
    archived: !!b.archived_at,
    students: b.students,
    faculty: b.faculty,
    closed_assignments: s.closed_assignments,
    open_assignments: s.open_assignments,
    expected: s.expected,
    submitted: s.submitted,
    submission_rate: s.submission_rate,
    average: s.average,
    released: s.released,
    status: health.status,
    reasons: health.reasons,
  };
}

export async function batchList(ids: string[], now = new Date()) {
  const [batches, pairs] = await Promise.all([batchesIn(ids), workPairs(ids)]);
  return { rule: RULE_TEXT.batch, items: batches.filter((b) => !b.archived_at).map((b) => batchRow(b, pairs, now)) };
}

export async function batchReport(id: string, now = new Date()) {
  const [[b], pairs, skills] = await Promise.all([batchesIn([id]), workPairs([id]), skillRows([id])]);
  if (!b) return null;
  const s = summarize(pairs, now);
  const per = perAssignment(pairs, now);
  const health = batchHealth(s, per);
  const weak = weakSkills(skills);
  // Round 12C: a "Results overdue" chip on the assignment row (same rule as the faculty status).
  const overdue = new Map(overdueResults(pairs, now).map((o) => [o.assignment_id, o]));
  const { rows: meta } = await pool.query<{ id: string; submission_type: string }>(
    `select id, submission_type from public.assignments where id = any($1::uuid[])`,
    [per.map((a) => a.assignment_id)],
  );
  const type = new Map(meta.map((m) => [m.id, m.submission_type]));

  // Students: everyone enrolled now, plus anyone with history here (removed later, or deactivated).
  const byStudent = new Map<string, WorkPair[]>();
  for (const p of pairs) byStudent.set(p.student_id, [...(byStudent.get(p.student_id) ?? []), p]);
  const { rows: roster } = await pool.query<{ id: string; name: string; removed_at: string | null; deactivated_at: string | null }>(
    `select p.id, p.name, cs.removed_at, p.deactivated_at from public.cohort_students cs join public.profiles p on p.id = cs.student_id
      where cs.cohort_id = $1 order by p.name`,
    [id],
  );
  const students = roster
    .map((r) => {
      const h = studentHelp(byStudent.get(r.id) ?? [], now);
      return {
        id: r.id,
        name: r.name,
        active: !r.removed_at && !r.deactivated_at,
        needs_help: h.needs_help,
        reasons: h.reasons,
        eligible: h.eligible,
        submitted: h.submitted,
        average: h.average,
        last_submitted_at: h.last_submitted_at,
      };
    })
    .filter((x) => x.active || x.eligible > 0);

  // Per assignment, the students' states (read-only summary when a row is opened).
  const unique = uniquePairs(pairs, now);
  const assignments = per.map((a) => ({
    ...a,
    type: type.get(a.assignment_id) ?? null,
    overdue_days: overdue.get(a.assignment_id)?.days ?? null,
    students: unique
      .filter((p) => p.assignment_id === a.assignment_id && isEligible(p, now))
      .map((p) => ({
        id: p.student_id,
        name: p.student_name,
        state: p.submission_id ? reviewState(p.status, p.release_at) : isClosed(p, now) ? 'missed' : 'not_submitted',
        failed: isFailedEvaluation(p.status, p.release_at),
        failed_reason: isFailedEvaluation(p.status, p.release_at) ? p.failed_reason ?? null : null,
        late: !!p.is_late,
        submitted_at: p.submitted_at,
        score: p.status === 'released' && p.total_final !== null && p.total_marks > 0 ? scorePct(p) : null,
      }))
      .sort((x, y) => x.name.localeCompare(y.name)),
  }));

  return {
    batch: { id: b.id, name: b.name, domain: b.domain, program: b.program, start_date: b.start_date, archived: !!b.archived_at, faculty: b.faculty },
    line: batchLine(health, s, weak[0] ?? null),
    status: health.status,
    rule: RULE_TEXT.batch,
    student_rule: RULE_TEXT.student,
    // Round 12 #5: the counts go with the rates, so the page rounds once from them (26/34 → 76%).
    tiles: { students: b.students, submission_rate: s.submission_rate, on_time_rate: s.on_time_rate, average: s.average, expected: s.expected, submitted: s.submitted, on_time: s.on_time, released: s.released },
    assignments,
    weak_skills: weak,
    students,
  };
}

// ---- Faculty -------------------------------------------------------------------------------------------------------

interface FacultyInfo {
  id: string;
  name: string;
  email: string;
  domains: string[];
  deactivated_at: string | null;
  batches: { id: string; name: string; domain: string }[];
}

async function facultyIn(ids: string[], demoOnly: boolean, facultyId?: string): Promise<FacultyInfo[]> {
  const { rows } = await pool.query<FacultyInfo>(
    `select p.id, p.name, p.email, p.domains, p.deactivated_at,
            coalesce((select json_agg(json_build_object('id', c.id, 'name', c.name, 'domain', c.domain) order by c.name)
                        from public.cohort_faculty cf join public.cohorts c on c.id = cf.cohort_id
                       where cf.faculty_id = p.id and c.id = any($1::uuid[]) and c.archived_at is null), '[]') as batches
       from public.profiles p
      where p.role = 'faculty' and ($2::boolean = false or p.is_demo) and ($3::uuid is null or p.id = $3)
      order by p.name`,
    [ids, demoOnly, facultyId ?? null],
  );
  return rows;
}

const domainsOf = (f: FacultyInfo) => [...new Set([...(f.domains ?? []), ...f.batches.map((b) => b.domain)])].sort();

function facultySummary(f: FacultyInfo, pairs: WorkPair[], requests: (RequestRow & { faculty_id: string | null })[], now: Date) {
  const mine = pairs.filter((p) => p.created_by === f.id);
  const s = summarize(mine, now);
  // Round 12C: one rule for the faculty status: reviews waiting, results overdue, review requests waiting.
  const overdue: OverdueResult[] = overdueResults(mine, now);
  const waitingRequests = requestsWaiting(requests.filter((r) => r.faculty_id === f.id), now);
  return { s, health: facultyHealth(s, { overdue, requests: waitingRequests }), mine, overdue, requests: waitingRequests };
}

export async function facultyList(allIds: string[], demoOnly: boolean, now = new Date()) {
  const ids = await activeBatchIds(allIds);
  const [faculty, pairs, requests] = await Promise.all([facultyIn(ids, demoOnly), workPairs(ids), requestRows(ids)]);
  return {
    rule: RULE_TEXT.faculty,
    items: faculty
      .filter((f) => !f.deactivated_at)
      .map((f) => {
        const { s, health } = facultySummary(f, pairs, requests, now);
        return {
          id: f.id,
          name: f.name,
          domains: domainsOf(f),
          batches: f.batches,
          assignments: s.assignments,
          open_assignments: s.open_assignments,
          expected: s.expected,
          submitted: s.submitted,
          submission_rate: s.submission_rate,
          waiting: s.waiting,
          oldest_waiting_days: s.oldest_waiting_days,
          status: health.status,
          reasons: health.reasons,
        };
      }),
  };
}

export async function facultyReport(allIds: string[], demoOnly: boolean, facultyId: string, now = new Date()) {
  const ids = await activeBatchIds(allIds);
  const [[f], pairs, requests] = await Promise.all([facultyIn(ids, demoOnly, facultyId), workPairs(ids), requestRows(ids)]);
  if (!f) return null;
  const { s, health, mine, overdue, requests: waitingRequests } = facultySummary(f, pairs, requests, now);
  const overdueBy = new Map(overdue.map((o) => [o.assignment_id, o]));
  const unique = uniquePairs(mine, now);

  // Batches they teach: active students, and this faculty member's assignments in each.
  const studentCount = new Map((await batchesIn(f.batches.map((b) => b.id))).map((b) => [b.id, b.students]));
  const batches = f.batches.map((b) => {
    const bs = summarize(mine.filter((p) => p.cohort_id === b.id), now);
    return { id: b.id, name: b.name, domain: b.domain, students: studentCount.get(b.id) ?? 0, assignments: bs.assignments, submission_rate: bs.submission_rate, average: bs.average };
  });

  // Their assignments: once each (a two-batch assignment is one row), with every batch it went to.
  const batchNames = new Map<string, Map<string, string>>();
  const { rows: links } = await pool.query<{ assignment_id: string; cohort_id: string; name: string }>(
    `select ac.assignment_id, c.id as cohort_id, c.name from public.assignment_cohorts ac join public.cohorts c on c.id = ac.cohort_id
      where ac.assignment_id = any($1::uuid[]) and c.id = any($2::uuid[]) order by c.name`,
    [[...new Set(mine.map((p) => p.assignment_id))], ids],
  );
  for (const l of links) batchNames.set(l.assignment_id, (batchNames.get(l.assignment_id) ?? new Map()).set(l.cohort_id, l.name));
  const assignments = perAssignment(mine, now).map((a) => ({
    id: a.assignment_id,
    title: a.title,
    deadline: a.deadline,
    closed: a.closed,
    batches: [...(batchNames.get(a.assignment_id)?.values() ?? [])],
    // Round 12 #15: the read-only assignment summary opens in a batch report (the first batch it went to).
    batch_ids: [...(batchNames.get(a.assignment_id)?.keys() ?? [])],
    eligible: a.eligible,
    submitted: a.submitted,
    reviewed: a.reviewed,
    released: a.released,
    waiting: a.waiting,
    overdue_days: overdueBy.get(a.assignment_id)?.days ?? null,
  }));

  // Oldest waiting review: a link to it (the assignment it belongs to).
  const waiting = unique.filter((p) => p.submission_id && reviewState(p.status, p.release_at) === 'waiting');
  const oldest = waiting.sort((a, b) => waitingDays(b, now) - waitingDays(a, now))[0];

  const { rows: concerns } = await pool.query<{ raised: number; resolved: number; open: number }>(
    `select count(*)::int as raised, count(*) filter (where co.status = 'resolved')::int as resolved,
            count(*) filter (where co.status <> 'resolved')::int as open
       from public.concerns co
       join public.evaluations e on e.id = co.evaluation_id
       join public.submissions s on s.id = e.submission_id
       join public.assignments a on a.id = s.assignment_id
      where a.created_by = $1 and s.cohort_id = any($2::uuid[])${hideTest('a')}`,
    [f.id, ids],
  );

  return {
    faculty: { id: f.id, name: f.name, email: f.email, domains: domainsOf(f) },
    line: facultyLine(health, s, f.batches.length, { overdue, requests: waitingRequests }),
    status: health.status,
    rule: RULE_TEXT.faculty,
    tiles: {
      assignments: s.assignments,
      open_assignments: s.open_assignments,
      submission_rate: s.submission_rate,
      expected: s.expected,
      submitted: s.submitted,
      result_days: s.result_days,
      released: s.released,
      waiting: s.waiting,
      oldest_waiting_days: s.oldest_waiting_days,
    },
    batches,
    assignments,
    habits: {
      changed_ai_pct: s.changed_ai_pct,
      changed_ai: s.changed_ai,
      changed_ai_base: s.changed_ai_base,
      concerns: concerns[0],
      // Round 12 #6: the student too, so the link opens that assignment's read-only summary with them highlighted.
      oldest_waiting: oldest
        ? { assignment_id: oldest.assignment_id, batch_id: oldest.sub_cohort_id ?? oldest.cohort_id, title: oldest.title, student: oldest.student_name, student_id: oldest.student_id, days: waitingDays(oldest, now) }
        : null,
    },
  };
}

// ---- Overview --------------------------------------------------------------------------------------------------------

export async function overview(allIds: string[], demoOnly: boolean, now = new Date()) {
  // Round 13 #2: one scope for every number here: batches that are not archived (see activeBatchIds).
  const ids = await activeBatchIds(allIds);
  const [batches, pairs, faculty, requests, skills] = await Promise.all([batchesIn(ids), workPairs(ids), facultyIn(ids, demoOnly), requestRows(ids), skillRows(ids)]);
  const active = batches.filter((b) => !b.archived_at);
  const activeIds = new Set(active.map((b) => b.id));
  const activePairs = pairs.filter((p) => activeIds.has(p.cohort_id));
  const s = summarize(activePairs, now);

  const { rows: studentCount } = await pool.query<{ n: number }>(
    `select count(distinct cs.student_id)::int as n from public.cohort_students cs join public.profiles p on p.id = cs.student_id
      where cs.cohort_id = any($1::uuid[]) and cs.removed_at is null and p.deactivated_at is null`,
    [[...activeIds]],
  );

  // Needs your attention: batches first (most reasons first), then faculty, then students who need help.
  const batchItems = active
    .map((b) => batchRow(b, pairs, now))
    .filter((b) => b.status === 'needs_attention')
    .sort((a, b) => b.reasons.length - a.reasons.length || (a.submission_rate ?? 101) - (b.submission_rate ?? 101))
    .map((b) => ({ kind: 'batch' as const, id: b.id, title: b.name, reason: b.reasons.join('; '), to: `/admin/batches/${b.id}` }));
  // Round 12C: per faculty member, one item per kind of problem (reviews waiting, results overdue, review requests),
  // each opening their report. Failed evaluations are not an item: they wait in the faculty queue ("Evaluation
  // failed"), and one left there too long shows here through the reviews-waiting rule.
  const people = faculty.filter((f) => !f.deactivated_at).map((f) => ({ f, ...facultySummary(f, pairs, requests, now) }));
  const item = (kind: 'faculty' | 'results_overdue' | 'review_requests', f: FacultyInfo, reason: string) => ({ kind, id: f.id, title: f.name, reason, to: `/admin/faculty/${f.id}` });
  const rawFacultyItems = [
    ...people
      .filter((x) => reviewReasons(x.s).length)
      .sort((a, b) => (b.s.oldest_waiting_days ?? 0) - (a.s.oldest_waiting_days ?? 0))
      .map((x) => item('faculty', x.f, reviewReasons(x.s).join('; '))),
    ...people
      .filter((x) => x.overdue.length)
      .sort((a, b) => b.overdue[0].days - a.overdue[0].days)
      .map((x) => item('results_overdue', x.f, overdueText(x.overdue)!)),
    ...people
      .filter((x) => x.requests)
      .sort((a, b) => b.requests!.oldest_days - a.requests!.oldest_days)
      .map((x) => item('review_requests', x.f, requestsText(x.requests)!)),
  ];
  const facultyItems = groupByFaculty(rawFacultyItems);

  const byStudent = new Map<string, WorkPair[]>();
  for (const p of activePairs) byStudent.set(p.student_id, [...(byStudent.get(p.student_id) ?? []), p]);
  const help = [...byStudent.values()]
    .filter((list) => list.some((p) => !p.removed_at && !p.deactivated_at))
    .map((list) => {
      const h = studentHelp(list, now);
      const where = issueBatch(list, now);
      return { id: where.student_id, name: where.student_name, batch_id: where.cohort_id, batch: active.find((b) => b.id === where.cohort_id)?.name ?? '', reasons: h.reasons, needs_help: h.needs_help };
    })
    .filter((x) => x.needs_help)
    .sort((a, b) => b.reasons.length - a.reasons.length || a.name.localeCompare(b.name));

  const attention = [...batchItems, ...facultyItems].slice(0, help.length ? 5 : 6);
  return {
    tiles: {
      batches: active.length,
      students: studentCount[0]?.n ?? 0,
      assignments: s.assignments,
      open_assignments: s.open_assignments,
      waiting: s.waiting,
      // Round 12C: under the "Waiting for review" tile ("12 waiting more than 5 days" / "All within 5 days").
      waiting_over: s.waiting_over,
    },
    attention,
    attention_more: batchItems.length + facultyItems.length - attention.length,
    students_needing_help: { count: help.length, rule: RULE_TEXT.student, items: help.map(({ needs_help: _n, ...x }) => x) },
    // Round 14.3: per domain (an assignment shared by two domains counts in each) and released results in five bands.
    domains: domainRows(active, activePairs, skills.filter((r) => activeIds.has(r.cohort_id)), now),
    score_bands: scoreBandsByDomain(active, activePairs, now),
  };
}

/**
 * Round 12 #9: for a student in several batches, the batch the problem is in: the one with the most missed closed
 * assignments and low (under 50%) recent released results; ties go to a batch they are still in. Their "home" batch
 * was used before, so a student who missed work in IOI DS could link to IOI DA.
 */
export function issueBatch(list: WorkPair[], now: Date): WorkPair {
  const help = studentHelp(list, now);
  const recent = uniquePairs(list, now)
    .filter((p) => p.status === 'released' && p.total_final !== null && p.total_marks > 0)
    .sort((a, b) => (b.released_at ? new Date(b.released_at).getTime() : 0) - (a.released_at ? new Date(a.released_at).getTime() : 0))
    .slice(0, 3);
  const weight = new Map<string, number>();
  const add = (c: string, n: number) => weight.set(c, (weight.get(c) ?? 0) + n);
  for (const p of uniquePairs(list, now)) {
    if (help.missed >= 2 && isClosed(p, now) && isEligible(p, now) && !p.submission_id) add(p.cohort_id, 1);
  }
  if (help.recent_average !== null && help.recent_average < 50) for (const p of recent) if (scorePct(p) < 50) add(p.sub_cohort_id ?? p.cohort_id, 1);
  const current = new Set(list.filter((p) => !p.removed_at).map((p) => p.cohort_id));
  const best = [...weight.entries()].sort((a, b) => b[1] - a[1] || Number(current.has(b[0])) - Number(current.has(a[0])))[0]?.[0];
  return list.find((p) => p.cohort_id === best) ?? list.find((p) => !p.removed_at) ?? list[0];
}

/** Failed evaluations in scope (the "View" behind "2 evaluations failed"). */
export async function failedList(ids: string[], now = new Date()) {
  const pairs = uniquePairs(await workPairs(ids), now).filter((p) => isFailedEvaluation(p.status, p.release_at));
  const names = new Map((await batchesIn(ids)).map((b) => [b.id, b.name]));
  const authors = pairs.map((p) => p.created_by).filter((x): x is string => !!x);
  const { rows: faculty } = await pool.query<{ id: string; name: string }>(`select id, name from public.profiles where id = any($1::uuid[]) and role = 'faculty'`, [[...new Set(authors)]]);
  const facultyName = new Map(faculty.map((f) => [f.id, f.name]));
  // Round 12 #3: ids for the read-only links (the assignment's summary in its batch report, and its faculty report).
  return pairs
    .map((p) => {
      const batchId = p.sub_cohort_id ?? p.cohort_id;
      return {
        submission_id: p.submission_id,
        student: p.student_name,
        student_id: p.student_id,
        assignment: p.title,
        assignment_id: p.assignment_id,
        batch: names.get(batchId) ?? '',
        batch_id: batchId,
        faculty: p.created_by && facultyName.has(p.created_by) ? { id: p.created_by, name: facultyName.get(p.created_by)! } : null,
        submitted_at: p.submitted_at,
        reason: p.failed_reason ?? null,
      };
    })
    .sort((a, b) => String(a.submitted_at).localeCompare(String(b.submitted_at)));
}

// ---- Student profile (read-only) -----------------------------------------------------------------------------------

export async function studentProfile(studentId: string, visibleIds: string[], now = new Date()) {
  const { rows: [person] } = await pool.query<{ id: string; name: string; email: string; deactivated_at: string | null }>(
    `select id, name, email, deactivated_at from public.profiles where id = $1 and role = 'student'`,
    [studentId],
  );
  if (!person) return null;
  const { rows: memberships } = await pool.query<{ id: string; name: string; domain: string; enrolled_at: string; removed_at: string | null; archived: boolean }>(
    `select c.id, c.name, c.domain, cs.enrolled_at, cs.removed_at, (c.archived_at is not null) as archived
       from public.cohort_students cs join public.cohorts c on c.id = cs.cohort_id
      where cs.student_id = $1 and c.id = any($2::uuid[]) order by cs.removed_at nulls first, c.name`,
    [studentId, visibleIds],
  );
  const ids = memberships.map((m) => m.id);
  const [allPairs, skills] = await Promise.all([workPairs(ids), skillRows(ids, studentId)]);
  const mine = allPairs.filter((p) => p.student_id === studentId);
  const help = studentHelp(mine, now);
  const history = uniquePairs(mine, now)
    .filter((p) => p.submission_id || isEligible(p, now))
    .map((p) => ({
      assignment_id: p.assignment_id,
      title: p.title,
      batch: memberships.find((m) => m.id === (p.sub_cohort_id ?? p.cohort_id))?.name ?? '',
      state: p.submission_id ? reviewState(p.status, p.release_at) : isClosed(p, now) ? 'missed' : 'not_submitted',
      failed: isFailedEvaluation(p.status, p.release_at),
      failed_reason: isFailedEvaluation(p.status, p.release_at) ? p.failed_reason ?? null : null,
      late: !!p.is_late,
      marks: p.status === 'released' && p.total_final !== null ? { total: p.total_final, max: p.total_marks, pct: scorePct(p) } : null,
      date: p.submitted_at ?? p.deadline,
      deadline: p.deadline,
    }))
    .sort((a, b) => String(b.deadline ?? '').localeCompare(String(a.deadline ?? '')));
  // One row per (submission, skill), whichever batch it came through.
  const uniqueSkills = [...new Map(skills.map((k) => [k.key, k])).values()];
  const { strongest, weakest } = strongestWeakest(uniqueSkills);
  const { rows: concerns } = await pool.query(
    `select co.id, co.status, co.created_at, co.marks_changed, a.title as assignment, co.criterion_name as skill
       from public.concerns co
       join public.evaluations e on e.id = co.evaluation_id
       join public.submissions s on s.id = e.submission_id
       join public.assignments a on a.id = s.assignment_id
      where co.student_id = $1${hideTest('a')} order by co.created_at desc`,
    [studentId],
  );
  return {
    student: { id: person.id, name: person.name, email: person.email, active: !person.deactivated_at },
    batches: memberships.map((m) => ({ id: m.id, name: m.name, domain: m.domain, enrolled_at: m.enrolled_at, removed_at: m.removed_at, archived: m.archived })),
    needs_help: help.needs_help,
    reasons: help.reasons,
    counts: { eligible: help.eligible, submitted: help.submitted, missed: help.missed, released: help.released },
    average: help.average,
    history,
    strongest,
    weakest,
    concerns,
  };
}

/**
 * Round 13 #19: one attention row per faculty member (every item opens the same report), at the place of their most
 * severe item, listing every reason in order. `kinds` names them all; `kind` stays the first, for older clients.
 */
export function groupByFaculty<K extends string, T extends { kind: K; id: string; reason: string; to: string }>(items: T[]): (T & { kinds: K[] })[] {
  const grouped = new Map<string, T & { kinds: K[] }>();
  for (const x of items) {
    const g = grouped.get(`${x.id}|${x.to}`);
    if (g) {
      g.kinds.push(x.kind);
      g.reason = `${g.reason}; ${x.reason}`;
    } else grouped.set(`${x.id}|${x.to}`, { ...x, kinds: [x.kind] });
  }
  return [...grouped.values()];
}
