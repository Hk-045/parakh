-- Round 10: admin as academic head (batch, faculty and student reports) and People management.
-- Backward compatible on purpose: local and live share this database and live runs the old code until the
-- next deploy. Only new nullable columns (or columns with defaults); nothing is dropped, renamed or narrowed.
-- The 'head' role value stays allowed in profiles.role; the code simply stops using it.

-- Enrollment history: a student is eligible for an assignment when they were in the batch at its deadline.
-- New rows (old code included) get now(); removing a student sets removed_at instead of deleting the row.
alter table public.cohort_students add column if not exists enrolled_at timestamptz not null default now();
alter table public.cohort_students add column if not exists removed_at timestamptz;
-- Existing rows (the column default just gave them this transaction's now()): enrolled from the batch's
-- start date, or from when the batch was created if it has none. Never later than now.
update public.cohort_students cs
   set enrolled_at = least(coalesce(c.start_date::timestamptz, c.created_at), now())
  from public.cohorts c
 where c.id = cs.cohort_id
   and cs.enrolled_at = now();

-- Deactivated people keep their history; they cannot sign in and drop out of new work.
alter table public.profiles add column if not exists deactivated_at timestamptz;
-- Faculty domains chosen by the admin (the batches they teach add theirs on top).
alter table public.profiles add column if not exists domains text[] not null default '{}';

-- Archived batches keep their history and leave the active lists.
alter table public.cohorts add column if not exists archived_at timestamptz;

create index if not exists cohort_students_active_idx on public.cohort_students (student_id) where removed_at is null;

notify pgrst, 'reload schema';
