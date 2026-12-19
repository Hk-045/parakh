-- Release after the deadline (audit P0-3b): a faculty member who releases before the deadline can schedule the
-- release for the deadline instead, so feedback never hints at answers for students who have not submitted yet.
-- The worker releases it when the time comes (same path as a release by hand).
alter table public.evaluations add column if not exists release_at timestamptz;
alter table public.evaluations add column if not exists release_scheduled_by uuid references public.profiles (id) on delete set null;
create index if not exists evaluations_release_at_idx on public.evaluations (release_at) where release_at is not null and released_at is null;

notify pgrst, 'reload schema';
