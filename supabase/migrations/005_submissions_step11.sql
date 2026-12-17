-- Step 11: student submissions (receipt, quick checks, late penalty at submit time).
alter table public.submissions add column if not exists receipt_code text;
alter table public.submissions add column if not exists checks jsonb not null default '[]'::jsonb;
alter table public.submissions add column if not exists late_penalty_pct numeric not null default 0;

create unique index if not exists submissions_receipt_code_key on public.submissions (receipt_code);
-- Only the latest submission per student and assignment is evaluated; older ones stay as history.
create unique index if not exists submissions_one_latest on public.submissions (assignment_id, student_id) where is_latest;
create index if not exists submissions_student_idx on public.submissions (student_id, assignment_id, submitted_at desc);
