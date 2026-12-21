/**
 * Round 12C: the demo seed's numbers WITHOUT touching the database. Runs the real seedDemoStory against a fake
 * client that only collects the rows it would insert, then prints a breakdown per assignment (and the churn
 * notebook in detail). No AI calls, no Storage uploads, no writes.
 *
 *   npx tsx src/scripts/seed-dry-run.ts            (from server/)
 *   npx tsx src/scripts/seed-dry-run.ts --json     (rows as JSON, for tests)
 */
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { ALL_SEED_USERS, COHORTS, POSITIVE_ONLY_NAMES, type CohortKey } from '../seed/data.js';
import { ASSIGNMENT_PLAN } from '../seed/plan.js';

type Row = Record<string, any>;

export async function dryRunSeed(now = new Date()) {
  // Imported here so the module graph (env, storage) loads only when the dry run is asked for.
  const { seedDemoStory } = await import('../seed/replay.js');
  const tables = new Map<string, Row[]>();
  const assignments: { id: string; title: string; created_by: string; total_marks: number; deadline: string; cohorts: string[] }[] = [];
  const db = {
    async query(text: string, params: unknown[] = []) {
      const bulk = /insert into public\.(\w+) \([^)]*\)\s+select \* from jsonb_to_recordset/.exec(text);
      if (bulk) {
        tables.set(bulk[1], [...(tables.get(bulk[1]) ?? []), ...JSON.parse(String(params[0]))]);
        return { rows: [], rowCount: 0 };
      }
      if (/insert into public\.assignments/.test(text)) {
        const id = randomUUID();
        assignments.push({ id, title: String(params[1]), created_by: String(params[0]), total_marks: Number(params[6]), deadline: String(params[7]), cohorts: [] });
        return { rows: [{ id }], rowCount: 1 };
      }
      if (/insert into public\.assignment_cohorts/.test(text)) {
        assignments.find((a) => a.id === params[0])?.cohorts.push(String(params[1]));
        return { rows: [], rowCount: 1 };
      }
      if (/returning id/.test(text)) return { rows: [{ id: randomUUID() }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
  } as unknown as PoolClient;

  const idByEmail = new Map(ALL_SEED_USERS.map((u) => [u.email.toLowerCase(), randomUUID()]));
  const cohortIds = Object.fromEntries(Object.keys(COHORTS).map((k) => [k, randomUUID()])) as Record<CohortKey, string>;
  const summary = await seedDemoStory(db, { now, users: ALL_SEED_USERS, idByEmail, cohortIds });
  const nameById = new Map(ALL_SEED_USERS.map((u) => [idByEmail.get(u.email.toLowerCase())!, u.name]));
  return { summary, tables, assignments, nameById, idByEmail, cohortIds, now };
}

/**
 * The admin view of the dry-run rows, computed by the same pure rules the live reports use (lib/metrics.ts):
 * work pairs as lib/reports.ts workPairs builds them (enrolment from the seed users, as seed.ts inserts it).
 */
export async function adminPreview(run: Awaited<ReturnType<typeof dryRunSeed>>) {
  const M = await import('../lib/metrics.js');
  const { now } = run;
  const subs = new Map((run.tables.get('submissions') ?? []).map((x) => [`${x.assignment_id}|${x.student_id}`, x]));
  const evals = new Map((run.tables.get('evaluations') ?? []).map((e) => [e.submission_id, e]));
  const pairs: import('../lib/metrics.js').WorkPair[] = [];
  for (const a of run.assignments) {
    for (const cohortId of a.cohorts) {
      const key = (Object.entries(run.cohortIds) as [CohortKey, string][]).find(([, id]) => id === cohortId)![0];
      for (const u of ALL_SEED_USERS.filter((x) => x.role === 'student' && x.cohorts.includes(key))) {
        const sid = run.idByEmail.get(u.email.toLowerCase())!;
        const s = subs.get(`${a.id}|${sid}`);
        const e = s ? evals.get(s.id) : undefined;
        const released = s?.status === 'released';
        pairs.push({
          assignment_id: a.id, title: a.title, created_by: a.created_by, total_marks: a.total_marks, deadline: a.deadline, cohort_id: cohortId,
          student_id: sid, student_name: u.name,
          enrolled_at: u.joinedDaysAgo !== undefined ? new Date(now.getTime() - u.joinedDaysAgo * 86_400_000).toISOString() : new Date(`${COHORTS[key].start_date}T00:00:00+05:30`).toISOString(),
          removed_at: null, deactivated_at: null,
          submission_id: s?.id ?? null, sub_cohort_id: s?.cohort_id ?? null, status: s?.status ?? null, is_late: s?.is_late ?? null, submitted_at: s?.submitted_at ?? null,
          ready_at: e?.created_at ?? s?.submitted_at ?? null,
          total_final: released ? Number(e?.total_final) : null, released_at: released ? e?.released_at : null, release_at: null,
          ai_changed: null, failed_reason: s?.manual_review_reason ?? null,
        });
      }
    }
  }
  const concerns = run.tables.get('concerns') ?? [];
  const evalSub = new Map((run.tables.get('evaluations') ?? []).map((e) => [e.id, e.submission_id]));
  const subById = new Map((run.tables.get('submissions') ?? []).map((x) => [x.id, x]));
  const facultyOfConcern = (c: Row) => run.assignments.find((a) => a.id === subById.get(evalSub.get(c.evaluation_id))?.assignment_id)?.created_by;
  const faculty = ALL_SEED_USERS.filter((u) => u.role === 'faculty' && u.canLogin).map((u) => {
    const id = run.idByEmail.get(u.email.toLowerCase())!;
    const mine = pairs.filter((p) => p.created_by === id);
    const s = M.summarize(mine, now);
    const overdue = M.overdueResults(mine, now);
    const requests = M.requestsWaiting(concerns.filter((c) => facultyOfConcern(c) === id) as { created_at: string; status: string }[], now);
    return { name: u.name, waiting: s.waiting, oldest: s.oldest_waiting_days, health: M.facultyHealth(s, { overdue, requests }), overdue, requests };
  });
  const all = M.summarize(pairs, now);
  const batches = (Object.entries(run.cohortIds) as [CohortKey, string][]).map(([k, id]) => {
    const mine = pairs.filter((p) => p.cohort_id === id);
    return { name: COHORTS[k].name, health: M.batchHealth(M.summarize(mine, now), M.perAssignment(mine, now)) };
  });
  const byStudent = new Map<string, typeof pairs>();
  for (const p of pairs) byStudent.set(p.student_name, [...(byStudent.get(p.student_name) ?? []), p]);
  const help = [...byStudent.entries()].map(([name, list]) => ({ name, h: M.studentHelp(list, now) })).filter((x) => x.h.needs_help);
  return { faculty, waiting: all.waiting, waiting_over: all.waiting_over, batches, help };
}

/** One line per submission of an assignment: who, status, AI total, final total, confidence, flags, first reason. */
export function submissionLines(run: Awaited<ReturnType<typeof dryRunSeed>>, assignmentId: string) {
  const evals = new Map((run.tables.get('evaluations') ?? []).map((e) => [e.submission_id, e]));
  return (run.tables.get('submissions') ?? [])
    .filter((s) => s.assignment_id === assignmentId)
    .map((s) => {
      const e = evals.get(s.id);
      return {
        student: run.nameById.get(s.student_id) ?? s.student_id,
        status: s.status as string,
        late: !!s.is_late,
        total_ai: e ? Number(e.total_ai) : null,
        total_final: e?.total_final ?? null,
        max: e?.ai_result?.max_total ?? null,
        confidence: e?.confidence ?? null,
        flags: ((e?.flags ?? []) as { type: string }[]).map((f) => f.type),
        reason: (e?.ai_result?.confidence_reasons?.[0] as string | undefined) ?? s.manual_review_reason ?? '',
        reviewed: !!e?.reviewed_at,
        fixture: (e?.ai_result?.criteria?.[0]?.reason as string | undefined)?.slice(0, 40) ?? '',
      };
    })
    .sort((a, b) => a.student.localeCompare(b.student));
}

async function main() {
  const run = await dryRunSeed();
  const json = process.argv.includes('--json');
  const subs = run.tables.get('submissions') ?? [];
  const evals = run.tables.get('evaluations') ?? [];
  if (json) {
    console.log(JSON.stringify({ summary: run.summary, assignments: run.assignments.map((a) => ({ ...a, lines: submissionLines(run, a.id) })) }, null, 2));
    return;
  }
  console.log('Seed dry run (nothing written).', JSON.stringify(run.summary));
  console.log('');
  for (const [i, a] of run.assignments.entries()) {
    const plan = ASSIGNMENT_PLAN[i];
    const mine = subs.filter((s) => s.assignment_id === a.id);
    const by = (k: string) => mine.filter((s) => s.status === k).length;
    const statuses = [...new Set(mine.map((s) => s.status as string))].map((k) => `${k} ${by(k)}`).join(', ');
    console.log(`${a.title} [${plan.key}, ${plan.phase}, due ${plan.dueInDays}d]: ${mine.length} submissions · ${statuses}`);
  }
  const nb = run.assignments[ASSIGNMENT_PLAN.findIndex((p) => p.key === 'nb')];
  console.log('');
  console.log(`${nb.title} — every submission:`);
  const lines = submissionLines(run, nb.id);
  for (const l of lines) {
    const score = l.total_ai === null ? '—' : `${l.total_ai}/${l.max}${l.total_final !== null && l.total_final !== l.total_ai ? ` (final ${l.total_final})` : ''}`;
    console.log(`  ${l.student.padEnd(22)} ${l.status.padEnd(20)} ${score.padEnd(20)} ${String(l.confidence ?? '—').padEnd(7)} ${l.flags.join(',') || '-'}${l.reviewed ? ' · reviewed' : ''}${l.late ? ' · late' : ''}`);
  }
  // The same score and the same reason for two students = a copy (Round 12C #6).
  const key = (l: (typeof lines)[number]) => `${l.total_final ?? l.total_ai}|${l.status}|${l.reason}|${l.fixture}`;
  const dup = new Map<string, string[]>();
  for (const l of lines.filter((x) => x.total_ai !== null)) dup.set(key(l), [...(dup.get(key(l)) ?? []), l.student]);
  const copies = [...dup.values()].filter((x) => x.length > 1);
  console.log(copies.length ? `  Identical score + reason: ${copies.map((x) => x.join(' = ')).join('; ')}` : '  No two students share a score and reason.');
  const ready = lines.filter((l) => l.status === 'reviewed' || (l.status === 'ai_draft_ready' && l.confidence === 'high' && !l.flags.length)).length;
  const closer = lines.filter((l) => ['ai_draft_ready', 'needs_manual_review'].includes(l.status) && !(l.confidence === 'high' && !l.flags.length)).length;
  console.log(`  Faculty queue: ${ready} ready to release, ${closer} need a closer look, ${lines.filter((l) => l.status === 'released').length} released.`);
  void evals;

  const admin = await adminPreview(run);
  console.log('');
  console.log(`Admin Overview (same rules as the live reports): waiting for review ${admin.waiting} · ${admin.waiting_over ? `${admin.waiting_over} waiting more than 5 days` : 'All within 5 days'}`);
  for (const f of admin.faculty) {
    console.log(`  ${f.name}: ${f.health.status}${f.health.reasons.length ? ` — ${f.health.reasons.join('; ')}` : ''}`);
  }
  for (const b of admin.batches) console.log(`  ${b.name}: ${b.health.status}${b.health.reasons.length ? ` — ${b.health.reasons.join('; ')}` : ''}`);
  console.log(`  Students needing help: ${admin.help.map((x) => `${x.name} (${x.h.reasons.join('; ')})`).join(', ') || 'none'}`);
  const bad = admin.help.filter((x) => POSITIVE_ONLY_NAMES.includes(x.name));
  console.log(bad.length ? `  PROBLEM: real colleague needs help: ${bad.map((x) => x.name).join(', ')}` : '  No real colleague needs help.');
}

if (process.argv[1] && /seed-dry-run/.test(process.argv[1])) {
  main().then(
    () => process.exit(0),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
}
