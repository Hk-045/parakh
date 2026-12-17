-- Step 14: AI evaluation.

-- Job queues: the live server and local test servers share one database. Each server only claims
-- jobs from its own queue (JOB_QUEUE, default 'main'), so a test server never takes live work.
alter table public.jobs add column if not exists queue text not null default 'main';
drop index if exists jobs_pick_idx;
create index if not exists jobs_pick_idx on public.jobs (queue, kind, status, run_after);

drop function if exists public.claim_jobs(text[], int, text, int);
create or replace function public.claim_jobs(p_kinds text[], p_limit int, p_worker text, p_stale_seconds int default 300, p_queue text default 'main')
returns setof public.jobs
language plpgsql
security invoker
set search_path = public
as $$
begin
  update public.jobs
     set status = 'queued', locked_at = null, locked_by = null, run_after = now(), updated_at = now(),
         last_error = coalesce(last_error, 'Worker stopped while running this job.')
   where status = 'running' and queue = p_queue and kind = any(p_kinds)
     and locked_at < now() - make_interval(secs => p_stale_seconds);

  return query
  update public.jobs j
     set status = 'running', attempts = j.attempts + 1, locked_at = now(), locked_by = p_worker, updated_at = now()
   where j.id in (
     select id from public.jobs
      where status = 'queued' and queue = p_queue and kind = any(p_kinds) and run_after <= now()
      order by run_after, created_at
      limit greatest(p_limit, 0)
      for update skip locked)
  returning j.*;
end;
$$;
revoke all on function public.claim_jobs(text[], int, text, int, text) from public, anon, authenticated;
grant execute on function public.claim_jobs(text[], int, text, int, text) to service_role;

-- Status: evaluation can also fail into manual review (already allowed: needs_manual_review).

-- What each AI call cost (every task, not only evaluation). Powers the daily budget cap.
create table if not exists public.ai_usage (
  id                 bigint generated always as identity primary key,
  task               text not null,
  submission_id      uuid references public.submissions (id) on delete set null,
  model              text,
  input_tokens       int not null default 0,
  output_tokens      int not null default 0,
  cache_read_tokens  int not null default 0,
  cache_write_tokens int not null default 0,
  cost_usd           numeric(10, 4) not null default 0,
  ms                 int not null default 0,
  fallback_used      boolean not null default false,
  mock               boolean not null default false,
  created_at         timestamptz not null default now()
);
create index if not exists ai_usage_created_idx on public.ai_usage (created_at);
alter table public.ai_usage enable row level security;
revoke all on table public.ai_usage from anon, authenticated;

-- Usage on the evaluation itself (shown to faculty, used in the accuracy/cost reports).
alter table public.evaluations add column if not exists input_tokens int;
alter table public.evaluations add column if not exists output_tokens int;
alter table public.evaluations add column if not exists cache_read_tokens int;
alter table public.evaluations add column if not exists cache_write_tokens int;
alter table public.evaluations add column if not exists cost_usd numeric(10, 4);
alter table public.evaluations add column if not exists seconds numeric(8, 2);
alter table public.evaluations add column if not exists fallback_used boolean not null default false;
alter table public.evaluations add column if not exists updated_at timestamptz not null default now();

-- Let the Data API (used for supabase.rpc) see the new function signature right away.
notify pgrst, 'reload schema';
