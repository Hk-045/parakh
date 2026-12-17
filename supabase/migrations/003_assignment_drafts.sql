-- Step 8: assignment drafts.
-- An assignment starts as a draft (the editable AI/template draft lives in `draft`),
-- and on publish its rows are written to rubric_criteria, sql_questions and assignment_cohorts.
alter table public.assignments
  add column status      text not null default 'draft' check (status in ('draft', 'published')),
  add column total_marks numeric(6, 2) check (total_marks > 0),
  add column draft       jsonb,
  add column updated_at  timestamptz not null default now();

create index if not exists assignments_created_by_idx on public.assignments (created_by);
create index if not exists assignment_cohorts_cohort_idx on public.assignment_cohorts (cohort_id);
