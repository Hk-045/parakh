import { Router, type Request } from 'express';
import { typedInMatches } from '../lib/typedIn.js';
import { answerSecrets, hideAnswers } from '../lib/answer-guard.js';
import { z } from 'zod';
import { pool } from '../lib/db.js';
import { HttpError, requireAuth, requireRole } from '../middleware/auth.js';
import { bundleFacts } from '../ingest/facts.js';
import { presentCheck } from '../lib/checkLabels.js';
import { applicableStaticReport } from '../engines/static/applicable.js';
import { assignmentTask } from './student.js';
import { SUBMISSION_BUCKET, signedUrl } from '../lib/storage.js';

/**
 * Live pipeline data (CLAUDE.md §5: the student watches each step). Polled, no Realtime.
 * Access: the student who submitted, or a faculty member who teaches a cohort the assignment
 * was given to. Anyone else gets the same 404 as a missing submission.
 */
export const submissionLiveRouter = Router();

const isUuid = (v: string) => z.string().uuid().safeParse(v).success;

async function loadAccessible(req: Request, id: string) {
  if (!isUuid(id)) throw new HttpError(404, "This submission isn't available, or you don't have access.");
  const user = req.user!;
  const { rows } = await pool.query(
    `select s.id, s.student_id, s.status, s.is_latest, s.manual_review_reason,
            (select a.deadline from public.assignments a where a.id = s.assignment_id) as deadline,
            exists (select 1 from public.assignment_cohorts ac
                      join public.cohort_faculty cf on cf.cohort_id = ac.cohort_id
                     where ac.assignment_id = s.assignment_id and cf.faculty_id = $2) as teaches
       from public.submissions s where s.id = $1`,
    [id, user.id],
  );
  const s = rows[0];
  const allowed = s && ((user.role === 'student' && s.student_id === user.id) || (user.role === 'faculty' && s.teaches));
  if (!allowed) throw new HttpError(404, "This submission isn't available, or you don't have access.");
  return s as { id: string; status: string; is_latest: boolean; manual_review_reason: string | null; deadline: string };
}

/** Looks like an internal error (stack frame, errno, SQL/driver text): never shown to students. */
const INTERNAL = /(\n\s+at\s|\bat .+:\d+:\d+\)|\bE[A-Z]{3,}\b|\bstack\b|\bTypeError\b|\bReferenceError\b|\bSyntaxError\b|\brelation "|\bduplicate key\b|\bpermission denied\b)/;
export const studentSafe = (msg: string) => (INTERNAL.test(msg) ? 'Something went wrong on our side. Your faculty can see the details.' : msg);

/** Budget and queue details are for faculty; the student only sees that the work is waiting. */
export const QUEUED_FOR_STUDENT = 'Your work is queued for evaluation.';
const forStudent = (e: { stage: string; message: string }) => (e.stage === 'eval_paused' ? QUEUED_FOR_STUDENT : studentSafe(e.message));

/** Round 13 #9a: labels of stored static checks that do not apply to this task, and the count that does. */
async function notApplicableLabels(submissionId: string, rows: { stage: string }[]): Promise<{ labels: string[]; total: number } | null> {
  if (!rows.some((e) => e.stage === 'static_detail' || e.stage === 'static_done')) return null;
  const { rows: g } = await pool.query(`select b.checks->'static' as st, s.assignment_id from public.submissions s left join public.evidence_bundles b on b.submission_id = s.id where s.id = $1`, [submissionId]);
  const st = g[0]?.st as { checks?: { label: string }[] } | null;
  if (!st?.checks?.length) return null;
  const shown = applicableStaticReport(st, await assignmentTask(g[0].assignment_id)) as { checks: { label: string }[]; total: number };
  const kept = new Set(shown.checks.map((c) => c.label));
  const labels = st.checks.map((c) => c.label).filter((l) => !kept.has(l));
  return labels.length ? { labels, total: shown.total } : null;
}

/** New events since `after` (an event id), plus the current status so the page knows when to stop polling. */
submissionLiveRouter.get('/submissions/:id/events', requireAuth, async (req, res) => {
  const s = await loadAccessible(req, String(req.params.id));
  const afterRaw = String(req.query.after ?? '0');
  if (!/^\d{1,18}$/.test(afterRaw)) throw new HttpError(400, 'after must be an event id.');
  const { rows } = await pool.query(
    `select id::int as id, stage, message, level, created_at from public.evaluation_events
      where submission_id = $1 and id > $2 order by id limit 200`,
    [s.id, afterRaw],
  );
  const student = req.user!.role === 'student';
  // Round 13 #9a: stored lines of checks that do not apply (modelling checks on a non-modelling notebook) are not
  // shown, for faculty or students; the audit rows stay as they are.
  const dropped = await notApplicableLabels(s.id, rows);
  if (dropped) {
    for (let i = rows.length - 1; i >= 0; i--) {
      const e = rows[i];
      if (e.stage === 'static_detail' && dropped.labels.some((l) => e.message.startsWith(`${l} `) || e.message.startsWith(`${l}:`))) rows.splice(i, 1);
      else if (e.stage === 'static_done') e.message = e.message.replace(/· \d+ (?:check|checks)/, `· ${dropped.total} ${dropped.total === 1 ? 'check' : 'checks'}`);
    }
  }
  // Per-question check results (Q1 ✓ / Q4 ×) stay with faculty until release: resubmitting is
  // allowed, and the ticks would let a student guess the expected answer.
  // After release: still no prompt-injection details (security findings are on the result page), and KPI
  // cross-check lines name the expected value, so those wait for the deadline.
  const HIDDEN = ['verify_detail', 'crosscheck_detail', 'static_detail', 'safety_detail'];
  const hiddenNow =
    s.status !== 'released' ? HIDDEN : Date.now() > new Date(s.deadline).getTime() ? ['safety_detail'] : ['safety_detail', 'crosscheck_detail'];
  const visible = student ? rows.filter((e) => !hiddenNow.includes(e.stage)) : rows;
  // Released before the deadline: no event line may quote an expected value either (audit P0-3).
  let guardText = (t: string) => t;
  if (student && s.status === 'released' && Date.now() <= new Date(s.deadline).getTime() && visible.length) {
    const { rows: g } = await pool.query(
      `select b.checks, e.ai_result->'cross_check' as cross_check, s.type, s.assignment_id, s.sql_answers
         from public.submissions s left join public.evidence_bundles b on b.submission_id = s.id
         left join public.evaluations e on e.submission_id = s.id where s.id = $1`,
      [s.id],
    );
    // Round 12D #4: the same protected answers as the result page (value checks, reference conditions).
    const { protectSource } = await import('./student.js');
    const secrets = answerSecrets(g[0]?.checks ?? {}, g[0]?.cross_check, await protectSource(g[0].assignment_id, g[0].sql_answers));
    guardText = (t: string) => hideAnswers(t, secrets, g[0]?.type === 'sql');
  }
  // Round 5 P1-3: a release scheduled for the deadline: the student sees "Reviewed · results open on <date>".
  const sched = s.status !== 'released'
    ? (await pool.query(`select release_at from public.evaluations where submission_id = $1 and released_at is null and release_at is not null`, [s.id])).rows[0]?.release_at ?? null
    : null;
  res.json({
    status: s.status,
    is_latest: s.is_latest,
    release_at: sched,
    manual_review_reason: s.manual_review_reason && (student ? studentSafe(s.manual_review_reason) : s.manual_review_reason),
    events: student ? visible.map((e) => ({ ...e, level: e.stage === 'eval_paused' ? 'info' : e.level, message: guardText(forStudent(e)) })) : rows,
  });
});

/** Faculty side panel: who, when, status, the ingestion summary and (faculty only) the technical error. */
submissionLiveRouter.get('/faculty/submissions/:id', requireAuth, requireRole('faculty'), async (req, res) => {
  const s = await loadAccessible(req, String(req.params.id));
  const { rows } = await pool.query(
    `select s.id, s.receipt_code, s.submitted_at, s.is_late, s.late_penalty_pct::float as late_penalty_pct, s.status, s.is_latest,
            s.manual_review_reason, s.type, s.github_url, s.deployed_url, s.commit_sha, s.file_paths,
            p.name as student_name, p.email as student_email, c.name as cohort_name,
            a.id as assignment_id, a.title as assignment_title, a.deadline,
            (select json_build_object('status', j.status, 'attempts', j.attempts, 'last_error', j.last_error, 'updated_at', j.updated_at)
               from public.jobs j where j.submission_id = s.id order by j.created_at desc limit 1) as job,
            b.type as bundle_type, b.bundle, b.size_bytes, b.ms, b.checks,
            (select json_build_object('ai_result', e.ai_result, 'total_ai', e.total_ai, 'penalty_applied', e.penalty_applied, 'confidence', e.confidence,
                                      'badge', e.badge, 'flags', e.flags, 'ingestion_report', e.ingestion_report - 'ai_raw' - 'ai_key', 'model', e.model,
                                      'input_tokens', e.input_tokens, 'output_tokens', e.output_tokens, 'cache_read_tokens', e.cache_read_tokens,
                                      'cache_write_tokens', e.cache_write_tokens, 'cost_usd', e.cost_usd, 'seconds', e.seconds,
                                      'fallback_used', e.fallback_used, 'created_at', e.created_at, 'updated_at', e.updated_at,
                                      -- Round 12B #5: the released result leads the drawer (final marks, who and when).
                                      'total_final', e.total_final, 'released_at', e.released_at, 'rereleased_at', e.rereleased_at,
                                      'max_total', e.final_result->'max_total', 'final_penalty', e.final_result->'penalty_applied',
                                      'released_by_name', (select rp.name from public.profiles rp where rp.id = e.released_by))
               from public.evaluations e where e.submission_id = s.id) as evaluation
       from public.submissions s
       join public.profiles p on p.id = s.student_id
       join public.assignments a on a.id = s.assignment_id
       left join public.cohorts c on c.id = s.cohort_id
       left join public.evidence_bundles b on b.submission_id = s.id
      where s.id = $1`,
    [s.id],
  );
  const r = rows[0];
  const { bundle, bundle_type, size_bytes, ms, file_paths, checks, ...rest } = r;
  const task = checks?.static ? await assignmentTask(r.assignment_id) : '';
  res.json({
    ...rest,
    files: ((file_paths ?? []) as { name: string; size: number; mime: string }[]).map((f, index) => ({ index, name: f.name, size: f.size, mime: f.mime })),
    evidence: bundle ? { size_bytes, ms, ...bundleFacts(bundle_type, bundle) } : null,
    // Dashboards: page pictures (5-minute links), so evidence chips can open the cited page.
    pages: await Promise.all(
      ((bundle?.page_images ?? []) as { page: number; path: string; width: number; height: number }[]).map(async (p) => ({
        page: p.page,
        width: p.width,
        height: p.height,
        url: (await signedUrl(SUBMISSION_BUCKET, p.path).catch(() => null))?.url ?? null,
      })),
    ),
    // Round 14.2 #1: matching outputs whose answers the AI found typed in (no credit), named for the summary and tabs.
    sql_check: checks?.sql ? { ...checks.sql, typed_in: typedInMatches((r.evaluation?.final_result ?? r.evaluation?.ai_result)?.criteria, checks.sql.results) } : null,
    // Round 12D #6: each check's name agrees with its result ("No .env file committed", not ".env committed ✓").
    excel_check: checks?.excel ? { ...checks.excel, checks: (checks.excel.checks ?? []).map(presentCheck) } : null,
    // Round 13 #9a: only the checks that apply to this task (no modelling checks on a non-modelling notebook).
    static_check: checks?.static ? (() => { const st = applicableStaticReport(checks.static, task); return { ...st, checks: (st.checks ?? []).map(presentCheck) }; })() : null,
    // Safety stage: possible prompt injection (file:line + snippet) and secrets (masked values only).
    safety_check: checks?.safety ?? null,
    // Notebooks: the cell list for the faculty panel (first lines only; cells flagged by static checks are highlighted there).
    notebook_cells:
      bundle_type === 'notebook'
        ? ((bundle?.cells ?? []) as { index: number; type: string; execution_count: number | null; source: string; outputs: unknown[]; error: unknown }[])
            .filter((c) => c.type === 'code' || c.type === 'markdown')
            .map((c) => ({
              cell: c.index,
              type: c.type,
              execution_count: c.execution_count,
              preview: (c.type === 'code' ? c.source.split('\n').map((l) => l.replace(/^\s*\d+\| ?/, '')) : c.source.split('\n'))
                .filter((l) => l.trim())
                .slice(0, 2)
                .join('\n')
                .slice(0, 200),
              outputs: (c.outputs ?? []).length,
              error: !!c.error,
            }))
        : null,
  });
});
