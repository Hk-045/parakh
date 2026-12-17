import { hostname } from 'node:os';
import { randomBytes } from 'node:crypto';
import { pool } from '../lib/db.js';
import { supabaseAdmin } from '../lib/supabase.js';
import { runIngest } from '../ingest/index.js';
import { addEvent, IngestError } from '../ingest/util.js';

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

/** The reason shown to faculty and the student when we stop trying. */
export function failureReason(err: unknown, attempts: number): string {
  if (err instanceof IngestError) return err.message;
  const msg = (err as Error)?.message ?? String(err);
  return `We couldn't read this submission after ${attempts} ${attempts === 1 ? 'try' : 'tries'} (${msg.slice(0, 300)}).`;
}

export const ingestHandler: Handler = {
  run: (job) => runIngest(job.submission_id),
  async giveUp(job, reason) {
    await pool.query(
      `update public.submissions set status = 'needs_manual_review', manual_review_reason = $2
        where id = $1 and status in ('submitted', 'processing')`,
      [job.submission_id, reason],
    );
    await addEvent(job.submission_id, 'ingest_failed', `We couldn't read your work. Your faculty will review it. Reason: ${reason}`, 'error');
  },
};

export async function claimJobs(kinds: string[], limit: number, worker: string): Promise<Job[]> {
  const { data, error } = await supabaseAdmin.rpc('claim_jobs', { p_kinds: kinds, p_limit: limit, p_worker: worker, p_stale_seconds: STALE_SECONDS });
  if (error) throw new Error(`claim_jobs failed: ${error.message}`);
  return (data ?? []) as Job[];
}

/** Runs one claimed job and records the outcome: done, queued again with backoff, or failed. */
export async function processJob(job: Job, handler: Handler, backoffMs: number[] = [10_000, 60_000]): Promise<'done' | 'retry' | 'failed'> {
  // A job that was requeued after its worker died may already be past the limit.
  if (job.attempts > MAX_ATTEMPTS) {
    const reason = `Reading stopped ${MAX_ATTEMPTS} times without finishing. ${job.last_error ?? ''}`.trim();
    await pool.query(`update public.jobs set status = 'failed', last_error = $2, error = $2, finished_at = now(), locked_at = null, updated_at = now() where id = $1`, [job.id, reason]);
    await handler.giveUp(job, reason);
    return 'failed';
  }
  try {
    await handler.run(job);
    await pool.query(`update public.jobs set status = 'done', finished_at = now(), locked_at = null, updated_at = now() where id = $1`, [job.id]);
    return 'done';
  } catch (err) {
    const message = (err as Error)?.message ?? String(err);
    const permanent = err instanceof IngestError && err.permanent;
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
    await pool.query(`update public.jobs set status = 'failed', last_error = $2, error = $2, finished_at = now(), locked_at = null, updated_at = now() where id = $1`, [job.id, reason]);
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
      const jobs = await claimJobs(kinds, concurrency - running, id);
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
  console.log(`[worker] ${id} started (${kinds.join(', ')}; ${concurrency} at a time)`);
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
