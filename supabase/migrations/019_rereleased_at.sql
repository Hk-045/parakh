-- Round 4: a re-release keeps the original release time (the concern window counts from it) and records the update separately.
alter table public.evaluations add column if not exists rereleased_at timestamptz;
alter table public.evaluations add column if not exists rereleased_by uuid references public.profiles(id) on delete set null;
