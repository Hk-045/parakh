-- claim_jobs could claim more jobs than p_limit.
-- `update ... where id in (select ... limit n for update skip locked)` lets the planner run the
-- subquery as the inner side of a nested-loop semi join, re-running it once per row. On each
-- re-run, rows this statement already updated are skipped, so the next n come back. With stale
-- stats (an empty jobs table at the last analyze) one worker asking for 10 jobs took all 30.
-- A MATERIALIZED CTE runs the locked pick exactly once.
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
  with picked as materialized (
    select id from public.jobs
     where status = 'queued' and queue = p_queue and kind = any(p_kinds) and run_after <= now()
     order by run_after, created_at
     limit greatest(p_limit, 0)
     for update skip locked
  )
  update public.jobs j
     set status = 'running', attempts = j.attempts + 1, locked_at = now(), locked_by = p_worker, updated_at = now()
    from picked
   where j.id = picked.id
  returning j.*;
end;
$$;
revoke all on function public.claim_jobs(text[], int, text, int, text) from public, anon, authenticated;
grant execute on function public.claim_jobs(text[], int, text, int, text) to service_role;

notify pgrst, 'reload schema';
