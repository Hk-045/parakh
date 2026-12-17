import { hostname } from 'node:os';
import { randomBytes } from 'node:crypto';
import { pool } from '../lib/db.js';
import { supabaseAdmin } from '../lib/supabase.js';
import { runIngest } from '../ingest/index.js';
import { IngestError } from '../ingest/util.js';
import { env } from '../env.js';
import { AiError } from '../lib/ai.js';
import { DeferJob, giveUpEvaluate, runEvaluate } from '../engines/evaluate/index.js';

/**
 * Job queue on Postgres (CLAUDE.md §3): jobs are claimed through public.claim_jobs, which uses
 * FOR UPDATE SKIP LOCKED, so two workers never get the same job. Runs inside the web service.
 */
export interface Job {
  id: string;
  submission_id: string;
  kind: string;
  status: string;
  attempts: number;
  last_error: string | null;
}

export interface Handler {
  run(job: Job): Promise<unknown>;
  /** Called once when the job will not be tried again. */
  giveUp(job: Job, reason: string): Promise<void>;
}

export const MAX_ATTEMPTS = 3;
export const STALE_SECONDS = 300;

/**
 * The reason shown to the student (and faculty) when we stop trying. IngestError messages are
 * written for people; anything else is an internal error, so its text stays in jobs.last_error
 * (faculty and server logs only) and the student gets a plain sentence.
 */
export function failureReason(err: unknown, attempts: number): string {
  if (err instanceof IngestError) return err.message;
  return `We couldn't read this submission after ${attempts} ${attempts === 1 ? 'try' : 'tries'} because of a problem on our side.`;
}

export const ingestHandler: Handler = {
  run: (job) => runIngest(job.submission_id),
  async giveUp(job, reason) {
    const db = await pool.connect();
    try {
      await db.query('begin');
      await db.query(
        `insert into public.evaluation_events (submission_id, stage, message, level) values ($1, 'ingest_failed', $2, 'error')`,
        [job.submission_id, `We couldn't read your work. Your faculty will review it. Reason: ${reason}`],
      );
      await db.query(
        `update public.submissions set status = 'needs_manual_review', manual_review_reason = $2
          where id = $1 and status in ('submitted', 'processing')`,
        [job.submission_id, reason],
      );
      await db.query('commit');
    } catch (e) {
      await db.query('rollback');
      throw e;
    } finally {
      db.release();
    }
  },
};

/** Evaluation: one AI call per submission (engines/evaluate). Gives up to manual review. */
export const evaluateHandler: Handler = {
  run: (job) => runEvaluate(job.submission_id),
  giveUp: (job) => giveUpEvaluate(job.submission_id),
};

export async function claimJobs(kinds: string[], limit: number, worker: string, queue = env.JOB_QUEUE): Promise<Job[]> {
  const { data, error } = await supabaseAdmin.rpc('claim_jobs', {
    p_kinds: kinds,
    p_limit: limit,
    p_worker: worker,
    p_stale_seconds: STALE_SECONDS,
    p_queue: queue,
  });
  if (error) throw new Error(`claim_jobs failed: ${error.message}`);
  return (data ?? []) as Job[];
}

/** Runs one claimed job and records the outcome: done, queued again with backoff, or failed. */
export async function processJob(job: Job, handler: Handler, backoffMs: number[] = [10_000, 60_000]): Promise<'done' | 'retry' | 'deferred' | 'failed'> {
  // A job that was requeued after its worker died may already be past the limit.
  if (job.attempts > MAX_ATTEMPTS) {
    const reason = `This step stopped ${MAX_ATTEMPTS} times without finishing because of a problem on our side.`;
    await pool.query(`update public.jobs set status = 'failed', error = $2, finished_at = now(), locked_at = null, updated_at = now() where id = $1`, [job.id, reason]);
    await handler.giveUp(job, reason);
    return 'failed';
  }
  try {
    await handler.run(job);
    await pool.query(`update public.jobs set status = 'done', finished_at = now(), locked_at = null, updated_at = now() where id = $1`, [job.id]);
    return 'done';
  } catch (err) {
    const message = (err as Error)?.message ?? String(err);
    // Waiting (e.g. the daily AI budget) is not a failure: requeue without using up the attempt.
    if (err instanceof DeferJob) {
      await pool.query(
        `update public.jobs set status = 'queued', attempts = greatest(attempts - 1, 0), run_after = now() + make_interval(secs => $2::float / 1000),
                last_error = $3, locked_at = null, locked_by = null, updated_at = now() where id = $1`,
        [job.id, err.delayMs, message],
      );
      return 'deferred';
    }
    const permanent = (err instanceof IngestError || err instanceof AiError) && err.permanent;
    if (!permanent && job.attempts < MAX_ATTEMPTS) {
      const wait = backoffMs[Math.min(job.attempts - 1, backoffMs.length - 1)];
      await pool.query(
        `update public.jobs set status = 'queued', run_after = now() + make_interval(secs => $2::float / 1000), last_error = $3, error = $3,
                locked_at = null, locked_by = null, updated_at = now() where id = $1`,
        [job.id, wait, message],
      );
      console.warn(`[worker] job ${job.id} attempt ${job.attempts} failed, retry in ${wait / 1000}s: ${message}`);
      return 'retry';
    }
    const reason = failureReason(err, job.attempts);
    // last_error keeps the technical message for faculty; error is the plain reason.
    await pool.query(`update public.jobs set status = 'failed', last_error = $3, error = $2, finished_at = now(), locked_at = null, updated_at = now() where id = $1`, [job.id, reason, message.slice(0, 1000)]);
    console.error(`[worker] job ${job.id} failed for good: ${message}`);
    await handler.giveUp(job, reason);
    return 'failed';
  }
}

export interface WorkerOptions {
  handlers: Record<string, Handler>;
  pollMs?: number;
  concurrency?: number;
  backoffMs?: number[];
  id?: string;
  /** Which queue to work on (default env.JOB_QUEUE) */
  queue?: string;
}

export function startWorker(opts: WorkerOptions) {
  const kinds = Object.keys(opts.handlers);
  const concurrency = opts.concurrency ?? 2;
  const id = opts.id ?? `${hostname()}-${process.pid}-${randomBytes(3).toString('hex')}`;
  let running = 0;
  let stopped = false;
  let polling = false;
  let timer: NodeJS.Timeout | undefined;

  const poll = async () => {
    if (stopped || polling || running >= concurrency) return;
    polling = true;
    try {
      const jobs = await claimJobs(kinds, concurrency - running, id, opts.queue ?? env.JOB_QUEUE);
      for (const job of jobs) {
        running++;
        processJob(job, opts.handlers[job.kind], opts.backoffMs)
          .catch((e) => console.error('[worker] bookkeeping failed:', (e as Error).message))
          .finally(() => {
            running--;
            void poll(); // a slot is free: look for more work now
          });
      }
    } catch (e) {
      console.error('[worker]', (e as Error).message);
    } finally {
      polling = false;
    }
  };

  timer = setInterval(() => void poll(), opts.pollMs ?? 2000);
  void poll();
  console.log(`[worker] ${id} started on queue "${opts.queue ?? env.JOB_QUEUE}" (${kinds.join(', ')}; ${concurrency} at a time)`);
  return {
    id,
    get running() {
      return running;
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      while (running > 0) await new Promise((r) => setTimeout(r, 50));
    },
  };
}
