-- Step 20: faculty review workspace.

-- Lifecycle: ... ai_draft_ready -> (faculty saves a review) reviewed -> (Step 21) released.
-- A submission in needs_manual_review can also be reviewed by hand (no AI draft).
alter table public.submissions drop constraint if exists submissions_status_check;
alter table public.submissions add constraint submissions_status_check check (status in (
  'submitted', 'processing', 'ready_for_evaluation', 'evaluating', 'ai_draft_ready', 'under_review', 'reviewed', 'released',
  'manual_review', 'needs_manual_review'));

-- Saved review on the evaluation row. review_version guards against two faculty saving over each other:
-- a save must name the version it started from, and the update bumps it (stale save -> 409).
alter table public.evaluations add column if not exists review_version int not null default 0;
alter table public.evaluations add column if not exists reviewed_at timestamptz;
alter table public.evaluations add column if not exists reviewed_by uuid references public.profiles (id) on delete set null;
-- A submission that went to manual review has no AI result: the review creates the evaluation row.
alter table public.evaluations alter column ai_result drop not null;

-- Unsaved edits (autosave), one per faculty member and submission, so a reload never loses work.
create table if not exists public.review_drafts (
  submission_id uuid not null references public.submissions (id) on delete cascade,
  faculty_id    uuid not null references public.profiles (id) on delete cascade,
  draft         jsonb not null,
  base_version  int not null default 0,
  updated_at    timestamptz not null default now(),
  primary key (submission_id, faculty_id)
);
alter table public.review_drafts enable row level security;
revoke all on table public.review_drafts from anon, authenticated;
grant all on table public.review_drafts to service_role;

notify pgrst, 'reload schema';
