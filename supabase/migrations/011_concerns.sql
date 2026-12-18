-- Step 23: student concerns + notifications.

alter table public.concerns add column if not exists link_url text;
alter table public.concerns add column if not exists attachment_name text;
alter table public.concerns add column if not exists criterion_name text;     -- snapshot (null = overall)
alter table public.concerns add column if not exists marks_before numeric(6, 2);
alter table public.concerns add column if not exists marks_after numeric(6, 2);
alter table public.concerns add column if not exists changed_criterion_id uuid references public.rubric_criteria (id) on delete set null;
alter table public.concerns add column if not exists resolved_by uuid references public.profiles (id) on delete set null;
alter table public.concerns add column if not exists updated_at timestamptz not null default now();

-- One open (or in review) concern per criterion per result; "overall" counts as one criterion.
create unique index if not exists concerns_one_open_idx on public.concerns
  (evaluation_id, coalesce(criterion_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status <> 'resolved';
create index if not exists concerns_student_idx on public.concerns (student_id);

-- Where a mark change came from: the review workspace or a concern.
alter table public.overrides add column if not exists source text not null default 'review' check (source in ('review', 'concern'));
alter table public.overrides add column if not exists concern_id uuid references public.concerns (id) on delete set null;

notify pgrst, 'reload schema';
