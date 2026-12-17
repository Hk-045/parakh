-- Step 12: job queue + ingestion.

-- Submission lifecycle gains the ingestion steps:
-- submitted -> processing -> ready_for_evaluation -> (Day 3) evaluating -> ai_draft_ready -> under_review -> released
-- or needs_manual_review when we could not read the work (never a zero for our own failure).
alter table public.submissions drop constraint if exists submissions_status_check;
alter table public.submissions add constraint submissions_status_check check (status in (
  'submitted', 'processing', 'ready_for_evaluation', 'evaluating', 'ai_draft_ready', 'under_review', 'released',
  'manual_review', 'needs_manual_review'));
alter table public.submissions add column if not exists manual_review_reason text;

-- Jobs: kind, who holds it, the last error and when it finished.
alter table public.jobs add column if not exists kind text not null default 'ingest';
alter table public.jobs add column if not exists last_error text;
alter table public.jobs add column if not exists locked_by text;
alter table public.jobs add column if not exists finished_at timestamptz;
alter table public.jobs add column if not exists updated_at timestamptz not null default now();
create index if not exists jobs_submission_idx on public.jobs (submission_id);
drop index if exists jobs_pick_idx;
create index if not exists jobs_pick_idx on public.jobs (kind, status, run_after);

-- The evidence the AI evaluator reads (one bundle per submission, rebuilt on retry).
create table if not exists public.evidence_bundles (
  submission_id uuid primary key references public.submissions (id) on delete cascade,
  type          text not null,
  bundle        jsonb not null,
  size_bytes    int not null,
  ms            int not null,
  created_at    timestamptz not null default now()
);
alter table public.evidence_bundles enable row level security;
revoke all on table public.evidence_bundles from anon, authenticated;

-- Claim up to p_limit runnable jobs of the given kinds. Jobs stuck in "running" for more than
-- p_stale_seconds go back to the queue first (their worker died). SKIP LOCKED means two workers
-- never get the same job.
create or replace function public.claim_jobs(p_kinds text[], p_limit int, p_worker text, p_stale_seconds int default 300)
returns setof public.jobs
language plpgsql
security invoker
set search_path = public
as $$
begin
  update public.jobs
     set status = 'queued', locked_at = null, locked_by = null, run_after = now(), updated_at = now(),
         last_error = coalesce(last_error, 'Worker stopped while running this job.')
   where status = 'running' and kind = any(p_kinds)
     and locked_at < now() - make_interval(secs => p_stale_seconds);

  return query
  update public.jobs j
     set status = 'running', attempts = j.attempts + 1, locked_at = now(), locked_by = p_worker, updated_at = now()
   where j.id in (
     select id from public.jobs
      where status = 'queued' and kind = any(p_kinds) and run_after <= now()
      order by run_after, created_at
      limit greatest(p_limit, 0)
      for update skip locked)
  returning j.*;
end;
$$;

-- Functions are executable by PUBLIC by default in Postgres: lock it to the server's role only.
revoke all on function public.claim_jobs(text[], int, text, int) from public, anon, authenticated;
grant execute on function public.claim_jobs(text[], int, text, int) to service_role;
