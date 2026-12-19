-- Manual review: a faculty member can ask one student to submit again (the student's own window opens, even
-- after the deadline, with no late penalty). The request sits on the submission it was made on; a new
-- submission replaces it.
alter table public.submissions add column if not exists resubmit_requested_at timestamptz;
alter table public.submissions add column if not exists resubmit_reason text;
alter table public.submissions add column if not exists resubmit_requested_by uuid references public.profiles (id) on delete set null;

notify pgrst, 'reload schema';
