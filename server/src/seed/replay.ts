import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { PoolClient } from 'pg';
import { SUBMISSION_BUCKET, uploadTo } from '../lib/storage.js';
import { latePenalty } from '../submissions/checks.js';
import { findTemplate } from '../assignments/templates.js';
import { POSITIVE_ONLY_NAMES, type CohortKey, type SeedUser } from './data.js';
import { insertTemplateAssignment, dayAt2359Ist, type InsertedAssignment } from './assignments.js';
import { FIXTURES_DIR, fixtureFiles, loadFixtures, seedChecks, type AiResult, type Fixture } from './fixtures.js';
import { ASSIGNMENT_PLAN, CONCERNS, STORIES, rng, type AssignmentPlan, type Level } from './plan.js';

/** Storage folder of the replayed files. Everything under demo/ belongs to the demo and is replaced on reset. */
export const DEMO_FILES_PREFIX = 'demo/fixtures';
const DAY = 86_400_000;
const round2 = (n: number) => Math.round(n * 100) / 100;

const CONTENT_TYPES: Record<string, string> = {
  pdf: 'application/pdf', png: 'image/png', ipynb: 'application/x-ipynb+json', zip: 'application/zip',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/** Uploads every fixture file to demo/fixtures/<variant>/ (overwriting). Returns the paths. */
export async function uploadFixtureFiles(): Promise<string[]> {
  const fixtures = [...(await loadFixtures()).values()];
  const jobs = fixtures.flatMap((f) => fixtureFiles(f).map((rel) => ({ key: f.key, rel })));
  const paths: string[] = [];
  for (let i = 0; i < jobs.length; i += 8) {
    await Promise.all(
      jobs.slice(i, i + 8).map(async ({ key, rel }) => {
        const body = await readFile(new URL(`files/${key}/${rel}`, FIXTURES_DIR));
        const path = `${DEMO_FILES_PREFIX}/${key}/${rel}`;
        await uploadTo(SUBMISSION_BUCKET, path, body, CONTENT_TYPES[rel.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream', true);
        paths.push(path);
      }),
    );
  }
  return paths;
}

function receiptCode(): string {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return 'PK-' + Array.from(randomBytes(5), (b) => abc[b % abc.length]).join('');
}

/** Replaces the fixture placeholders with this submission's ids. */
function fill<T>(value: T, ids: { submission: string; assignment: InsertedAssignment; student: string; cohort: string; receipt: string }): T {
  const text = JSON.stringify(value).replace(/\{\{([A-Z]+)(?::(\d+))?\}\}/g, (m, name: string, n?: string) => {
    switch (name) {
      case 'SUBMISSION': return ids.submission;
      case 'ASSIGNMENT': return ids.assignment.id;
      case 'STUDENT': return ids.student;
      case 'COHORT': return ids.cohort;
      case 'RECEIPT': return ids.receipt;
      case 'FILES': return DEMO_FILES_PREFIX;
      case 'CRITERION': return ids.assignment.criteria[Number(n)];
      case 'QUESTION': return ids.assignment.questions[Number(n)];
      default: throw new Error(`Unknown fixture placeholder ${m}`);
    }
  });
  return JSON.parse(text) as T;
}

// Faculty notes on the ~15% of criteria they changed while reviewing (direction decides the note).
// Round 14.2 #4b: each note names the place the AI cited (Q3, Sales!E2, app.py line 12, page 2) and no note repeats
// within one result. The random draw that picked a note still happens (same seeded sequence for everything else);
// it only chooses where to start in the list.
const NOTES_UP = [
  'Gave {amount} back: the slip in {where} is small and the method around it is right.',
  'Raised {amount}: {where} gets the main idea right, so this meets most of the level.',
  '{Amount} back: the rest of the work shows {where} was a slip, not a gap in understanding.',
];
const NOTES_DOWN = [
  'Lowered {amount}: the problem in {where} changes the result, so it weighs more than the AI gave it.',
  'Took off {amount} more: {where} is the core of this skill and it is not fully right.',
  '{Amount} less: {where} misses a step this skill asks for.',
];

/** The place a criterion's first evidence points at, in words ("Q3", "Sales!E2", "app.py line 12", "page 2"). */
function evidencePlace(evidence: unknown[] | undefined): string {
  const e = (evidence ?? [])[0] as Record<string, unknown> | undefined;
  if (!e) return 'the part the AI noted';
  if (e.question) return String(e.question);
  if (e.sheet) return `${e.sheet}${e.cell ? `!${e.cell}` : ''}`;
  if (e.cell !== undefined && e.cell !== null && !e.file) return `cell ${e.cell}`;
  if (e.file) return `${e.file}${e.line_start ? ` line ${e.line_start}` : ''}`;
  if (e.page) return `page ${e.page}`;
  if (e.sample) return `sample ${e.sample}`;
  return 'the part the AI noted';
}

/** A specific note, never one already used in this result (`used` holds the templates taken). */
export function facultyNote(up: boolean, step: number, evidence: unknown[] | undefined, picked: string, used: Set<string>): string {
  const list = up ? NOTES_UP : NOTES_DOWN;
  const start = Math.max(0, list.indexOf(picked));
  let template = list[start];
  for (let i = 0; i < list.length; i++) {
    const t = list[(start + i) % list.length];
    if (!used.has(t)) {
      template = t;
      break;
    }
  }
  used.add(template);
  const amount = step === 0.5 ? 'half a mark' : 'a mark';
  return template.replace('{where}', evidencePlace(evidence)).replace('{amount}', amount).replace('{Amount}', amount.charAt(0).toUpperCase() + amount.slice(1));
}

/**
 * Round 14.2 #4a: a light review keeps the AI's marks except one skill, moved by half a mark in the direction the
 * full review chose, with its own note. Runs after the seeded draw, so no random number is used or skipped.
 */
export function lightenReview<C extends { marks: number; ai_marks: number; max_marks: number; edited: boolean; faculty_note: string; evidence: unknown[] }>(
  review: { criteria: C[]; edits: number; total: number },
): { criteria: C[]; edits: number; total: number } {
  const first = review.criteria.findIndex((c) => c.edited);
  if (first === -1) return review;
  const criteria = review.criteria.map((c, i) => {
    if (i !== first) return c.edited ? { ...c, marks: c.ai_marks, edited: false, faculty_note: '' } : c;
    const up = c.marks > c.ai_marks;
    const marks = Math.min(c.max_marks, Math.max(0, c.ai_marks + (up ? 0.5 : -0.5)));
    return { ...c, marks, edited: marks !== c.ai_marks, faculty_note: marks !== c.ai_marks ? facultyNote(up, 0.5, c.evidence, '', new Set()) : '' };
  });
  return { criteria, edits: criteria.filter((c) => c.edited).length, total: round2(criteria.reduce((t, c) => t + c.marks, 0)) };
}

interface Ctx {
  now: Date;
  users: SeedUser[];
  idByEmail: Map<string, string>;
  cohortIds: Record<CohortKey, string>;
}

export interface StorySummary {
  assignments: number;
  submissions: number;
  released: number;
  waiting: number;
  missing: number;
  overrides: number;
  concerns: number;
  notifications: number;
}

/**
 * Assignments, submissions (replayed from fixtures), reviews, releases, overrides, concerns and
 * notifications. Runs inside the reset transaction; makes no AI calls.
 */
export async function seedDemoStory(db: PoolClient, ctx: Ctx): Promise<StorySummary> {
  // Per run: a second reset in the same server process must build the same demo.
  missedSoFar.clear();
  const turn = new Map<string, number>();
  resetStoryState();
  const fixtures = await loadFixtures();
  const fx = (key: string): Fixture => {
    const f = fixtures.get(key);
    if (!f) throw new Error(`Missing demo fixture "${key}". Run npm run record:fixtures -w server.`);
    return f;
  };
  const { now } = ctx;
  const idOf = (email: string) => ctx.idByEmail.get(email.toLowerCase())!;
  const students = ctx.users.filter((u) => u.role === 'student');
  const nameById = new Map(ctx.users.map((u) => [idOf(u.email), u.name]));

  // Student levels: fixed in the story, otherwise a seeded draw (weaker mix in the FSD batch).
  const level = new Map<string, Level>();
  for (const s of students) {
    const story = STORIES[s.name];
    if (story?.positive) level.set(s.name, 'strong');
    else if (story?.level) level.set(s.name, story.level);
    else {
      const r = rng(hash(s.name))();
      level.set(s.name, r < 0.32 ? 'strong' : r < 0.75 ? 'mid' : 'weak');
    }
  }

  const subs: Record<string, unknown>[] = [];
  const bundles: Record<string, unknown>[] = [];
  const evals: Record<string, unknown>[] = [];
  const events: Record<string, unknown>[] = [];
  const overrides: Record<string, unknown>[] = [];
  const notifications: { user_id: string; type: string; title: string; link: string | null; created_at: string }[] = [];
  const bySubKey = new Map<string, { evalId: string; final: FinalResult | null; subId: string; releasedAt: Date | null; faculty: string; title: string; studentId: string }>();
  let released = 0;
  let waiting = 0;
  let missing = 0;

  for (const plan of ASSIGNMENT_PLAN) {
    const faculty = idOf(plan.faculty);
    const published = new Date(now.getTime() - plan.publishedDaysAgo * DAY);
    const deadline = dayAt2359Ist(plan.dueInDays, now);
    const a = await insertTemplateAssignment(db, {
      template: plan.template, title: plan.title, createdBy: faculty, cohortIds: plan.cohorts.map((k) => ctx.cohortIds[k]),
      publishedAt: published, deadline, graderNotes: plan.graderNotes,
    });
    const title = plan.title ?? findTemplate(plan.template)!.draft.title;
    const rand = rng(hash(plan.key));

    // Everyone enrolled in a cohort the assignment was given to (once, with the first matching cohort).
    // Round 10: not someone who joined after the deadline (that assignment was never theirs).
    const roster = students
      .filter((s) => s.joinedDaysAgo === undefined || now.getTime() - s.joinedDaysAgo * DAY <= deadline.getTime())
      .map((s) => ({ s, cohort: plan.cohorts.find((k) => s.cohorts.includes(k)) }))
      .filter((x): x is { s: SeedUser; cohort: CohortKey } => !!x.cohort);

    // Who did not submit: the story first; then, per cohort, a seeded pick so that nobody else misses more than one
    // piece of work (deadline passed), or a seeded share of early submitters (deadline ahead).
    const answers = new Map<string, string>();
    for (const { s } of roster) {
      const fixed = STORIES[s.name]?.answers?.[plan.key];
      if (fixed) answers.set(s.name, fixed);
    }
    const free = roster.filter(({ s }) => !answers.has(s.name) && !STORIES[s.name]?.positive);
    if (plan.phase === 'open') {
      for (const { s } of free) if (rand() >= plan.submitRate) answers.set(s.name, 'none');
    } else {
      for (const key of plan.cohorts) {
        const inCohort = roster.filter((r) => r.cohort === key);
        const target = Math.round(inCohort.length * (1 - submitRate(plan, key)));
        const already = inCohort.filter(({ s }) => answers.get(s.name) === 'missing').length;
        // Only students in exactly one of this assignment's cohorts, so one batch's misses don't show up in the other.
        const pool = shuffle(
          free.filter((r) => r.cohort === key && plan.cohorts.filter((k) => r.s.cohorts.includes(k)).length === 1 && (missedSoFar.get(r.s.name) ?? 0) === 0),
          rand,
        );
        for (const { s } of pool.slice(0, Math.max(0, target - already))) answers.set(s.name, 'missing');
      }
    }

    // Round 12C: a plan with a sequence hands one recorded answer to each submitter without a story answer,
    // strongest student first (best answer first), so the batch is a mix and never one answer under many names.
    const LEVEL_RANK: Record<Level, number> = { strong: 0, mid: 1, weak: 2 };
    const fromSequence = new Map<string, NonNullable<AssignmentPlan['sequence']>[number]>();
    if (plan.sequence) {
      const takers = roster
        .filter(({ s }) => !answers.has(s.name))
        .map(({ s }, i) => ({ name: s.name, i }))
        .sort((x, y) => LEVEL_RANK[level.get(x.name)!] - LEVEL_RANK[level.get(y.name)!] || x.i - y.i);
      takers.forEach((t, i) => plan.sequence![i] && fromSequence.set(t.name, plan.sequence![i]));
    }
    // (answer, total) pairs already given in this assignment: a reviewed copy never lands on a total another student has.
    const seenTotals = new Set<string>();

    for (const { s, cohort } of roster) {
      const studentId = idOf(s.email);
      let answer = answers.get(s.name);
      if (answer === 'none') continue;
      if (answer === 'missing') {
        missedSoFar.set(s.name, (missedSoFar.get(s.name) ?? 0) + 1);
        missing++;
        continue;
      }
      const lvl = level.get(s.name)!;
      // Round-robin through the level's variants (not a random pick): the mix, and so each cohort's
      // average, follows the plan's proportions even in a small batch.
      // Plans with releasedVariants decide "released after a faculty review" before picking the variant, from a
      // stable hash, so the shared random sequence (and every other assignment's data) stays as it was.
      const preRelease =
        plan.phase === 'reviewing' && plan.releasedVariants?.[lvl]
          ? !STORIES[s.name]?.answers?.[plan.key] && lvl !== 'weak' && hashUnit(`${plan.key}:${s.name}`) < 0.75
          : null;
      const releasedList = preRelease ? plan.releasedVariants?.[lvl] : undefined;
      const seq = fromSequence.get(s.name);
      if (!answer && seq) answer = seq.variant;
      if (!answer) {
        const list = releasedList ?? plan.variants[lvl];
        const k = `${plan.key}:${cohort}:${lvl}${releasedList ? ':released' : ''}`; // per cohort, so each cohort gets the mix
        const n = turn.get(k) ?? 0;
        turn.set(k, n + 1);
        answer = list[n % list.length];
      }
      const f = fx(answer);

      // Submit time: on time somewhere in the window, or late by the story's days (a few random late ones too).
      const storyLate = STORIES[s.name]?.late?.[plan.key];
      const lateDays = storyLate ?? (plan.phase !== 'open' && !STORIES[s.name]?.positive && rand() < 0.12 ? 1 + Math.floor(rand() * 2) : 0);
      const early = STORIES[s.name]?.early?.[plan.key];
      const window = Math.max(0, Math.min(deadline.getTime(), now.getTime() - 3_600_000) - published.getTime() - 1.5 * DAY);
      const submittedAt = lateDays
        ? new Date(deadline.getTime() + (lateDays - 1) * DAY + (2 + rand() * 18) * 3_600_000)
        : early !== undefined
          ? new Date(published.getTime() + early * DAY)
          : new Date(published.getTime() + 1.5 * DAY + rand() * window);
      const late = latePenalty(submittedAt, deadline, 10);

      const subId = randomUUID();
      const receipt = receiptCode();
      const ids = { submission: subId, assignment: a, student: studentId, cohort: ctx.cohortIds[cohort], receipt };
      const sub = fill(f.submission, ids);
      const at = (ms: number) => new Date(submittedAt.getTime() + ms).toISOString();

      // Released? All of a "released" assignment. In "reviewing": the clean drafts of strong students (bulk release of
      // high-confidence results) and about half of the others after a faculty review; story submissions keep waiting.
      const ai = f.evaluation ? fill(f.evaluation, ids) : null;
      const clean = !!ai && ai.ai_result.flags.length === 0 && ai.confidence !== 'low';
      const story = STORIES[s.name];
      // In "reviewing": the clean drafts of strong students, and about 3 in 4 of the others after a faculty review.
      const randomRelease = !story?.answers?.[plan.key] && lvl !== 'weak' && rand() < 0.75;
      const reviewedRelease = preRelease ?? randomRelease;
      const isReleased = seq
        ? !!ai && seq.as === 'released'
        : !!ai &&
          !story?.hold?.includes(plan.key) &&
          (plan.phase === 'released' ||
            (plan.phase === 'reviewing' && (((lvl === 'strong' || story?.positive === true) && clean) || reviewedRelease)));
      // Round 12C: reviewed by the faculty (marks saved, with notes) but not released yet.
      const reviewedOnly = !!ai && seq?.as === 'reviewed';
      const releasedAt = isReleased ? releaseTime(plan, now, submittedAt, rand) : null;
      const status = isReleased ? 'released' : reviewedOnly ? 'reviewed' : sub.status;
      if (isReleased) released++;
      else waiting++;

      subs.push({
        id: subId, assignment_id: a.id, student_id: studentId, cohort_id: ctx.cohortIds[cohort], type: sub.type,
        github_url: sub.github_url, deployed_url: sub.deployed_url, commit_sha: sub.commit_sha, file_paths: sub.file_paths ?? [],
        text_answer: sub.text_answer, sql_answers: sub.sql_answers, insights_text: sub.insights_text, sample_outputs: sub.sample_outputs,
        submitted_at: submittedAt.toISOString(), is_late: late.isLate, status, receipt_code: receipt, checks: seedChecks(sub.checks),
        late_penalty_pct: late.pct, manual_review_reason: story?.manualReason?.[plan.key] ?? sub.manual_review_reason,
      });
      if (f.bundle) {
        const b = fill(f.bundle, ids);
        bundles.push({ submission_id: subId, type: b.type, bundle: b.bundle, size_bytes: b.size_bytes, ms: b.ms, checks: seedChecks(b.checks), created_at: at(f.events.find((e) => e.stage === 'ingest_done')?.offset_ms ?? 2000) });
      }
      // Round 14.2 #4c: a story's own manual-review reason replaces the recorded one in the pipeline too.
      const ownReason = story?.manualReason?.[plan.key];
      for (const e of f.events) {
        const recorded =
          e.stage === 'submitted' && late.isLate ? `Submitted ${late.daysLate} ${late.daysLate === 1 ? 'day' : 'days'} late (−${late.pct}% at release)` : e.message;
        const message = ownReason && sub.manual_review_reason
          ? recorded.replace(sub.manual_review_reason, ownReason).replace(/Notebook opens fine: /, '')
          : recorded;
        events.push({ submission_id: subId, stage: e.stage, message, level: e.stage === 'submitted' && late.isLate ? 'warning' : e.level, created_at: at(e.offset_ms) });
      }

      let final: FinalResult | null = null;
      let evalId: string | null = null;
      if (ai) {
        evalId = randomUUID();
        // The AI draft with this submission's late penalty (as the evaluator computes it).
        const r: AiResult = { ...ai.ai_result };
        r.penalty_pct = late.pct;
        r.penalty_applied = round2((r.total * late.pct) / 100);
        r.total_after_penalty = round2(r.total - (r.penalty_applied as number));
        const evalAt = new Date(submittedAt.getTime() + ai.offset_ms);
        let reviewedAt: Date | null = null;
        if (isReleased || reviewedOnly) {
          // Faculty review: about 15% of criteria changed by 0.5-1 mark, each with a note (written to overrides).
          // Round 12C: a sequence entry is always reviewed (at least one change) and never lands on a total another
          // student already has for the same answer; the draw repeats (same seeded sequence) until it does not.
          const reviewedBy = faculty;
          const edit = () => {
            let edits = 0;
            const usedNotes = new Set<string>();
            const criteria = r.criteria.map((c) => {
              let marks = c.marks;
              let note = '';
              // Only where the AI already took marks off (so the note never contradicts a full-marks reason), at most 2 per result.
              if (!story?.positive && c.marks < c.max_marks && edits < 2 && rand() < 0.4) {
                const step = c.max_marks - c.marks >= 1 && rand() < 0.4 ? 1 : 0.5;
                const up = c.marks < step || rand() < 0.5;
                const next = up ? c.marks + step : c.marks - step;
                if (next >= 0 && next <= c.max_marks) {
                  marks = next;
                  // The note names the amount actually changed (audit P1-18: never "half a mark" on a 3 → 4 change).
                  note = facultyNote(up, step, c.evidence, pick(up ? NOTES_UP : NOTES_DOWN, rand), usedNotes);
                  edits++;
                }
              }
              return { criterion_id: c.criterion_id, name: c.name, marks, max_marks: c.max_marks, ai_marks: c.marks, edited: marks !== c.marks, reason: c.reason, evidence: c.evidence, faculty_note: note };
            });
            return { criteria, edits, total: round2(criteria.reduce((t, c) => t + c.marks, 0)) };
          };
          let review = edit();
          for (let tries = 0; seq && tries < 40 && (review.edits === 0 || review.total === r.total || seenTotals.has(`${answer}|${review.total}`)); tries++) review = edit();
          if (story?.lightReview?.includes(plan.key)) review = lightenReview(review);
          const { criteria, edits } = review;
          seenTotals.add(`${answer}|${review.total}`);
          if (reviewedOnly) {
            // Saved a day or few ago, after the draft was ready (the queue shows "Reviewed · ready to release").
            reviewedAt = new Date(Math.max(evalAt.getTime() + 3_600_000, now.getTime() - (1 + rand() * 3) * DAY));
          } else {
            reviewedAt = edits || !clean ? new Date(releasedAt!.getTime() - (1 + rand() * 20) * 3_600_000) : null;
            if (reviewedAt && reviewedAt < evalAt) reviewedAt = new Date(evalAt.getTime() + 3_600_000);
          }
          final = finalize({
            source: 'ai_draft', criteria, penalty_pct: late.pct, note_to_student: '', strengths: r.strengths, improvements: r.improvements,
            reviewed_by: reviewedAt ? reviewedBy : null, reviewed_at: reviewedAt?.toISOString() ?? null,
          });
          for (const c of criteria.filter((x) => x.edited)) {
            overrides.push({
              evaluation_id: evalId, faculty_id: faculty, criterion_id: c.criterion_id, ai_marks: c.ai_marks, final_marks: c.marks,
              ai_reason: c.reason, faculty_note: c.faculty_note, source: 'review', concern_id: null, created_at: reviewedAt!.toISOString(),
            });
          }
        } else {
          seenTotals.add(`${answer}|${r.total}`);
        }
        if (isReleased) {
          events.push({ submission_id: subId, stage: 'released', message: 'Result released. Open it to see your marks and feedback.', level: 'success', created_at: releasedAt!.toISOString() });
          notifications.push({ user_id: studentId, type: 'result_released', title: `Result released: ${title}`, link: `/student/submissions/${subId}`, created_at: releasedAt!.toISOString() });
        }
        if (r.flags.length) {
          for (const fid of facultyOf(ctx, cohort)) {
            notifications.push({ user_id: fid, type: 'submission_flagged', title: `Flagged for review: ${s.name} · ${title}`, link: `/faculty/review/${a.id}?s=${subId}`, created_at: evalAt.toISOString() });
          }
        }
        evals.push({
          id: evalId, submission_id: subId, ai_result: r, final_result: final, total_ai: r.total, total_final: final?.total_after_penalty ?? null,
          penalty_applied: final ? final.penalty_applied : r.penalty_applied, confidence: ai.confidence, badge: ai.badge, flags: ai.flags,
          ingestion_report: ai.ingestion_report, model: ai.model, input_tokens: ai.input_tokens, output_tokens: ai.output_tokens,
          cache_read_tokens: ai.cache_read_tokens, cache_write_tokens: ai.cache_write_tokens, cost_usd: ai.cost_usd, seconds: ai.seconds,
          fallback_used: ai.fallback_used, created_at: evalAt.toISOString(), updated_at: (releasedAt ?? reviewedAt ?? evalAt).toISOString(),
          released_at: releasedAt?.toISOString() ?? null, released_by: releasedAt ? faculty : null,
          review_version: reviewedAt ? 1 : 0, reviewed_at: reviewedAt?.toISOString() ?? null, reviewed_by: reviewedAt ? faculty : null,
          concerns_close_at: releasedAt ? new Date(releasedAt.getTime() + 7 * DAY).toISOString() : null,
        });
      }
      bySubKey.set(`${plan.key}:${s.name}`, { evalId: evalId ?? '', final, subId, releasedAt, faculty, title, studentId });
    }

    // "New assignment" for every enrolled student.
    for (const { s } of roster) {
      notifications.push({ user_id: idOf(s.email), type: 'assignment_published', title: `New assignment: ${title}`, link: `/student/assignments/${a.id}`, created_at: published.toISOString() });
    }
  }

  // Concerns: one resolved with a change, one resolved with marks kept, one open (all fictional students).
  const concerns: Record<string, unknown>[] = [];
  for (const c of CONCERNS) {
    const target = bySubKey.get(`${c.assignment}:${c.student}`);
    if (!target?.final || !target.releasedAt) throw new Error(`Concern story needs a released result: ${c.student} / ${c.assignment}`);
    const crit = target.final.criteria.find((x) => x.name === c.criterion);
    if (!crit) throw new Error(`Concern story: no criterion "${c.criterion}" for ${c.student}`);
    const id = randomUUID();
    const raised = new Date(Math.max(target.releasedAt.getTime() + 3_600_000, now.getTime() - c.raisedDaysAgo * DAY));
    const resolved = c.outcome === 'open' ? null : new Date(Math.max(raised.getTime() + 3 * 3_600_000, now.getTime() - (c.resolvedDaysAgo ?? 0) * DAY));
    let before: number | null = null;
    let after: number | null = null;
    if (c.outcome === 'changed') {
      before = crit.marks;
      after = Math.min(crit.max_marks, crit.marks + (c.change ?? 0.5));
      crit.marks = after;
      crit.edited = after !== crit.ai_marks;
      crit.concern_note = c.reply;
      Object.assign(target.final, finalize({ ...target.final, criteria: target.final.criteria }));
      const ev = evals.find((e) => e.id === target.evalId)!;
      ev.final_result = target.final;
      ev.total_final = target.final.total_after_penalty;
      ev.penalty_applied = target.final.penalty_applied;
      ev.updated_at = resolved!.toISOString();
      // Round 7: a concern that changed marks re-releases the result, with its own dated event (as review.ts does).
      ev.rereleased_at = resolved!.toISOString();
      ev.rereleased_by = target.faculty;
      events.push({
        submission_id: target.subId, stage: 'rereleased', message: 'Marks updated by faculty. Open your result to see the new marks and feedback.',
        level: 'success', created_at: resolved!.toISOString(),
      });
      overrides.push({
        evaluation_id: target.evalId, faculty_id: target.faculty, criterion_id: crit.criterion_id, ai_marks: crit.ai_marks, final_marks: after,
        ai_reason: crit.reason, faculty_note: c.reply, source: 'concern', concern_id: id, created_at: resolved!.toISOString(),
      });
    }
    concerns.push({
      id, evaluation_id: target.evalId, student_id: target.studentId, criterion_id: crit.criterion_id, criterion_name: crit.name, message: c.message,
      status: c.outcome === 'open' ? 'open' : 'resolved', faculty_reply: c.reply ?? null, marks_changed: c.outcome === 'changed',
      marks_before: before, marks_after: after, changed_criterion_id: c.outcome === 'changed' ? crit.criterion_id : null,
      created_at: raised.toISOString(), resolved_at: resolved?.toISOString() ?? null, resolved_by: resolved ? target.faculty : null,
      updated_at: (resolved ?? raised).toISOString(),
    });
    notifications.push({ user_id: target.faculty, type: 'concern_raised', title: `Concern from ${c.student}: ${target.title} · ${crit.name}`, link: `/faculty/concerns/${id}`, created_at: raised.toISOString() });
    if (resolved) {
      notifications.push({
        user_id: target.studentId, type: 'concern_resolved',
        title: `Concern answered: ${target.title} · ${c.outcome === 'changed' ? `marks changed ${before} → ${after}` : 'marks kept'}`,
        link: `/student/submissions/${target.subId}`, created_at: resolved.toISOString(),
      });
    }
  }

  // Bulk inserts (a few statements, so the reset stays fast).
  const insert = async (table: string, rows: Record<string, unknown>[], columns: string) => {
    if (!rows.length) return;
    await db.query(
      `insert into public.${table} (${columns.split(',').map((c) => c.trim().split(' ')[0]).join(', ')})
       select * from jsonb_to_recordset($1::jsonb) as x(${columns})`,
      [JSON.stringify(rows)],
    );
  };
  await insert('submissions', subs.map((s) => ({ ...s, is_latest: true })),
    `id uuid, assignment_id uuid, student_id uuid, cohort_id uuid, type text, github_url text, deployed_url text, commit_sha text, file_paths jsonb,
     text_answer text, sql_answers jsonb, insights_text text, sample_outputs jsonb, submitted_at timestamptz, is_late boolean, status text,
     receipt_code text, checks jsonb, late_penalty_pct numeric, manual_review_reason text, is_latest boolean`);
  await insert('evidence_bundles', bundles, `submission_id uuid, type text, bundle jsonb, size_bytes int, ms int, checks jsonb, created_at timestamptz`);
  await insert('evaluations', evals,
    `id uuid, submission_id uuid, ai_result jsonb, final_result jsonb, total_ai numeric, total_final numeric, penalty_applied numeric, confidence text,
     badge text, flags jsonb, ingestion_report jsonb, model text, input_tokens int, output_tokens int, cache_read_tokens int, cache_write_tokens int,
     cost_usd numeric, seconds numeric, fallback_used boolean, created_at timestamptz, updated_at timestamptz, released_at timestamptz, released_by uuid,
     review_version int, reviewed_at timestamptz, reviewed_by uuid, concerns_close_at timestamptz, rereleased_at timestamptz, rereleased_by uuid`);
  await insert('evaluation_events', events.sort((x, y) => String(x.created_at).localeCompare(String(y.created_at))),
    `submission_id uuid, stage text, message text, level text, created_at timestamptz`);
  await insert('concerns', concerns,
    `id uuid, evaluation_id uuid, student_id uuid, criterion_id uuid, criterion_name text, message text, status text, faculty_reply text,
     marks_changed boolean, marks_before numeric, marks_after numeric, changed_criterion_id uuid, created_at timestamptz, resolved_at timestamptz,
     resolved_by uuid, updated_at timestamptz`);
  await insert('overrides', overrides,
    `evaluation_id uuid, faculty_id uuid, criterion_id uuid, ai_marks numeric, final_marks numeric, ai_reason text, faculty_note text, source text,
     concern_id uuid, created_at timestamptz`);

  // Notifications as the real flows made them; only each person's few newest stay unread.
  const byUser = new Map<string, typeof notifications>();
  for (const n of notifications) byUser.set(n.user_id, [...(byUser.get(n.user_id) ?? []), n]);
  const rows: Record<string, unknown>[] = [];
  for (const list of byUser.values()) {
    list.sort((x, y) => y.created_at.localeCompare(x.created_at));
    list.forEach((n, i) => rows.push({ ...n, read: i >= 3 }));
  }
  await insert('notifications', rows, `user_id uuid, type text, title text, link text, created_at timestamptz, read boolean`);

  void nameById;
  return {
    assignments: ASSIGNMENT_PLAN.length, submissions: subs.length, released, waiting, missing,
    overrides: overrides.length, concerns: concerns.length, notifications: rows.length,
  };
}

// ---- helpers ----------------------------------------------------------------------------------------------

const missedSoFar = new Map<string, number>();

interface FinalCriterion {
  criterion_id: string;
  name: string;
  marks: number;
  max_marks: number;
  ai_marks: number | null;
  edited: boolean;
  reason: string;
  evidence: unknown[];
  faculty_note: string;
  concern_note?: string;
}
interface FinalResult {
  source: string;
  criteria: FinalCriterion[];
  total: number;
  max_total: number;
  penalty_pct: number;
  penalty_applied: number;
  total_after_penalty: number;
  note_to_student: string;
  strengths: string[];
  improvements: string[];
  reviewed_by: string | null;
  reviewed_at: string | null;
}

/** Totals exactly as the review route computes them (routes/review.ts buildFinal). */
function finalize(o: Omit<FinalResult, 'total' | 'max_total' | 'penalty_applied' | 'total_after_penalty'> & Partial<FinalResult>): FinalResult {
  const total = round2(o.criteria.reduce((t, c) => t + c.marks, 0));
  const maxTotal = round2(o.criteria.reduce((t, c) => t + c.max_marks, 0));
  const penalty = round2((total * o.penalty_pct) / 100);
  return {
    source: o.source, criteria: o.criteria, total, max_total: maxTotal, penalty_pct: o.penalty_pct, penalty_applied: penalty,
    total_after_penalty: round2(total - penalty), note_to_student: o.note_to_student, strengths: o.strengths, improvements: o.improvements,
    reviewed_by: o.reviewed_by, reviewed_at: o.reviewed_at,
  };
}

function facultyOf(ctx: Ctx, cohort: CohortKey): string[] {
  return ctx.users.filter((u) => u.role === 'faculty' && u.canLogin && u.cohorts.includes(cohort)).map((u) => ctx.idByEmail.get(u.email.toLowerCase())!);
}

function releaseTime(plan: AssignmentPlan, now: Date, submittedAt: Date, rand: () => number): Date {
  const day = new Date(now.getTime() - (plan.releaseDaysAgo ?? 0) * DAY);
  day.setUTCHours(5, 30, 0, 0); // 11:00 IST
  let t = new Date(day.getTime() + rand() * 6 * 3_600_000);
  if (t > now) t = new Date(now.getTime() - (1 + rand() * 3) * 3_600_000);
  if (t <= submittedAt) t = new Date(submittedAt.getTime() + 6 * 3_600_000);
  return t;
}

function submitRate(plan: AssignmentPlan, cohort: CohortKey): number {
  // The FSD batch is behind: fewer submissions there (the head dashboard shows it as at risk).
  return cohort === 'skills_fsd' ? Math.min(plan.submitRate, 0.7) : plan.submitRate;
}

function hash(s: string): number {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

function pick<T>(xs: T[], rand: () => number): T {
  return xs[Math.floor(rand() * xs.length)];
}

function shuffle<T>(xs: T[], rand: () => number): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Resets per-run state (the reset can run many times in one process). */
export function resetStoryState() {
  missedSoFar.clear();
}

// ---- POSITIVE_ONLY_NAMES guard (CLAUDE.md §11) ---------------------------------------------------------------

/**
 * Problems with real colleagues' names in the demo data: flagged, late, missing, at risk, lowest score,
 * a rejected concern, or a released result outside 65-90% (about 6.5-9 out of 10). The seed throws (and rolls back) if any is found.
 */
export async function positiveOnlyProblems(db: Pick<PoolClient, 'query'>, now = new Date()): Promise<string[]> {
  const { rows } = await db.query<{ problem: string }>(
    `with p as (select id, name from public.profiles where is_demo and name = any($1)),
     mine as (
       select p.name, s.*, e.flags, e.total_final, a.total_marks, a.title, a.id as aid
         from p join public.submissions s on s.student_id = p.id and s.is_latest
         join public.assignments a on a.id = s.assignment_id
         left join public.evaluations e on e.submission_id = s.id)
     select name || ': flagged on ' || title as problem from mine where jsonb_array_length(coalesce(flags, '[]'::jsonb)) > 0
     union all select name || ': late on ' || title from mine where is_late
     union all select name || ': released result below 65% on ' || title from mine
       where status = 'released' and total_final is not null and total_final < 0.65 * total_marks
     union all select name || ': released result above 90% on ' || title from mine
       where status = 'released' and total_final is not null and total_final > 0.9 * total_marks
     union all select m.name || ': lowest score on ' || m.title from mine m
       where m.status = 'released' and m.total_final <= (
         select min(e2.total_final) from public.submissions s2 join public.evaluations e2 on e2.submission_id = s2.id
          where s2.assignment_id = m.aid and s2.is_latest and s2.status = 'released')
     union all select p.name || ': missing ' || a.title from p
       join public.cohort_students cs on cs.student_id = p.id
       join public.assignment_cohorts ac on ac.cohort_id = cs.cohort_id
       join public.assignments a on a.id = ac.assignment_id and a.status = 'published' and a.deadline < $2
      where not exists (select 1 from public.submissions s where s.assignment_id = a.id and s.student_id = p.id)
     union all select p.name || ': concern answered with marks kept' from p
       join public.concerns c on c.student_id = p.id where c.status = 'resolved' and not c.marks_changed`,
    [POSITIVE_ONLY_NAMES, now.toISOString()],
  );
  return [...new Set(rows.map((r) => r.problem))];
}

/** A stable number in [0, 1) from a string (FNV-1a), for seed decisions that must not use the shared random sequence. */
function hashUnit(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h / 0x100000000;
}
