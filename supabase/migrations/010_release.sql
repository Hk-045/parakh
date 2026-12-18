-- Step 21: release.

-- When the concern window closes for this result (released_at + the assignment's concern_window_days).
alter table public.evaluations add column if not exists concerns_close_at timestamptz;

-- Results lists and the cohort average read released evaluations.
create index if not exists evaluations_released_idx on public.evaluations (released_at) where released_at is not null;

notify pgrst, 'reload schema';
