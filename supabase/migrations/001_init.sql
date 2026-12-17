-- Parakh: initial schema
-- Security model: RLS is enabled on every table with NO policies, so the anon/authenticated
-- keys cannot read or write any table through the Supabase Data API. All data access goes
-- through the Express API using the service-role key (which bypasses RLS).

-- ---------------------------------------------------------------------------
-- People and cohorts
-- ---------------------------------------------------------------------------
create table public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  name        text not null,
  email       text not null unique,
  role        text not null check (role in ('admin', 'faculty', 'student', 'head')),
  head_scope  text check (head_scope in ('domain', 'org')),
  head_domain text check (head_domain in ('DA', 'DS', 'FSD', 'GenAI', 'Other')),
  is_demo     boolean not null default false,
  created_at  timestamptz not null default now(),
  constraint head_scope_only_for_heads check (role = 'head' or head_scope is null),
  constraint head_domain_needs_domain_scope check (head_scope = 'domain' or head_domain is null)
);

create table public.cohorts (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  domain     text not null check (domain in ('DA', 'DS', 'FSD', 'GenAI', 'Other')),
  program    text not null check (program in ('skills', 'ioi')),
  start_date date,
  is_demo    boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.cohort_faculty (
  cohort_id  uuid not null references public.cohorts (id) on delete cascade,
  faculty_id uuid not null references public.profiles (id) on delete cascade,
  primary key (cohort_id, faculty_id)
);
create index cohort_faculty_faculty_idx on public.cohort_faculty (faculty_id);

create table public.cohort_students (
  cohort_id  uuid not null references public.cohorts (id) on delete cascade,
  student_id uuid not null references public.profiles (id) on delete cascade,
  primary key (cohort_id, student_id)
);
create index cohort_students_student_idx on public.cohort_students (student_id);

-- ---------------------------------------------------------------------------
-- Assignments
-- ---------------------------------------------------------------------------
create table public.assignments (
  id                       uuid primary key default gen_random_uuid(),
  created_by               uuid references public.profiles (id) on delete set null,
  title                    text not null,
  problem_statement        text not null default '',
  domain                   text not null check (domain in ('DA', 'DS', 'FSD', 'GenAI', 'Other')),
  submission_type          text not null check (submission_type in ('sql', 'excel', 'notebook', 'github', 'dashboard', 'code')),
  deadline                 timestamptz,
  late_policy              text not null default 'allow' check (late_policy in ('allow', 'hard')),
  late_penalty_pct_per_day numeric(5, 2) not null default 0 check (late_penalty_pct_per_day between 0 and 100),
  concern_window_days      int not null default 7 check (concern_window_days >= 0),
  auto_release             boolean not null default false,
  source                   text not null default 'manual' check (source in ('prompt', 'upload', 'drive', 'template', 'manual')),
  sql_schema               text,
  sql_seed                 text,
  -- Type-specific extras: notebook dataset + expected metrics, github required features, sample answers, etc.
  type_config              jsonb not null default '{}'::jsonb,
  created_at               timestamptz not null default now(),
  published_at             timestamptz,           -- null = draft
  is_demo                  boolean not null default false
);
create index assignments_created_by_idx on public.assignments (created_by);

create table public.assignment_cohorts (
  assignment_id uuid not null references public.assignments (id) on delete cascade,
  cohort_id     uuid not null references public.cohorts (id) on delete cascade,
  primary key (assignment_id, cohort_id)
);
create index assignment_cohorts_cohort_idx on public.assignment_cohorts (cohort_id);

create table public.rubric_criteria (
  id            uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references public.assignments (id) on delete cascade,
  name          text not null,
  description   text not null default '',
  max_marks     numeric(6, 2) not null check (max_marks > 0),
  levels        jsonb not null default '[]'::jsonb,
  position      int not null default 0
);
create index rubric_criteria_assignment_idx on public.rubric_criteria (assignment_id, position);

create table public.sql_questions (
  id              uuid primary key default gen_random_uuid(),
  assignment_id   uuid not null references public.assignments (id) on delete cascade,
  label           text not null,             -- e.g. "Q1"
  prompt          text not null,
  reference_query text not null,
  order_matters   boolean not null default false,
  position        int not null default 0
);
create index sql_questions_assignment_idx on public.sql_questions (assignment_id, position);

-- ---------------------------------------------------------------------------
-- Submissions and evaluations
-- ---------------------------------------------------------------------------
create table public.submissions (
  id             uuid primary key default gen_random_uuid(),
  assignment_id  uuid not null references public.assignments (id) on delete cascade,
  student_id     uuid not null references public.profiles (id) on delete cascade,
  cohort_id      uuid references public.cohorts (id) on delete set null,
  type           text not null check (type in ('sql', 'excel', 'notebook', 'github', 'dashboard', 'code')),
  github_url     text,
  deployed_url   text,
  commit_sha     text,
  file_paths     jsonb not null default '[]'::jsonb,
  text_answer    text,
  sql_answers    jsonb,
  insights_text  text,
  sample_outputs jsonb,
  submitted_at   timestamptz not null default now(),
  is_late        boolean not null default false,
  status         text not null default 'submitted' check (status in
                   ('submitted', 'evaluating', 'ai_draft_ready', 'under_review', 'released', 'manual_review')),
  is_latest      boolean not null default true
);
-- Only one "latest" submission per student per assignment (resubmission flips the old one).
create unique index submissions_one_latest_idx on public.submissions (assignment_id, student_id) where is_latest;
create index submissions_student_idx on public.submissions (student_id);
create index submissions_status_idx on public.submissions (status);

create table public.evaluations (
  id                uuid primary key default gen_random_uuid(),
  submission_id     uuid not null unique references public.submissions (id) on delete cascade,
  ai_result         jsonb,
  final_result      jsonb,
  total_ai          numeric(7, 2),
  total_final       numeric(7, 2),
  penalty_applied   numeric(7, 2) not null default 0,
  confidence        text check (confidence in ('high', 'medium', 'low')),
  badge             text check (badge in ('verified', 'ai_read')),
  flags             jsonb not null default '[]'::jsonb,
  ingestion_report  jsonb,
  model             text,
  created_at        timestamptz not null default now(),
  released_at       timestamptz,
  released_by       uuid references public.profiles (id) on delete set null,
  hinglish_feedback jsonb
);

-- Powers the live pipeline: the client polls GET .../events?after=<id>.
create table public.evaluation_events (
  id            bigint generated always as identity primary key,
  submission_id uuid not null references public.submissions (id) on delete cascade,
  stage         text not null,
  message       text not null default '',
  level         text not null default 'info' check (level in ('info', 'success', 'warning', 'error')),
  created_at    timestamptz not null default clock_timestamp()
);
create index evaluation_events_submission_idx on public.evaluation_events (submission_id, id);

-- Audit log of every faculty change to marks.
create table public.overrides (
  id            uuid primary key default gen_random_uuid(),
  evaluation_id uuid not null references public.evaluations (id) on delete cascade,
  faculty_id    uuid references public.profiles (id) on delete set null,
  criterion_id  uuid references public.rubric_criteria (id) on delete set null,
  ai_marks      numeric(6, 2),
  final_marks   numeric(6, 2),
  ai_reason     text,
  faculty_note  text,
  created_at    timestamptz not null default now()
);
create index overrides_evaluation_idx on public.overrides (evaluation_id);

create table public.concerns (
  id                uuid primary key default gen_random_uuid(),
  evaluation_id     uuid not null references public.evaluations (id) on delete cascade,
  student_id        uuid not null references public.profiles (id) on delete cascade,
  criterion_id      uuid references public.rubric_criteria (id) on delete set null,  -- null = overall
  message           text not null,
  attachment_path   text,
  status            text not null default 'open' check (status in ('open', 'in_review', 'resolved')),
  ai_second_opinion jsonb,
  faculty_reply     text,
  marks_changed     boolean not null default false,
  created_at        timestamptz not null default now(),
  resolved_at       timestamptz
);
create index concerns_evaluation_idx on public.concerns (evaluation_id);
create index concerns_status_idx on public.concerns (status);

create table public.notifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles (id) on delete cascade,
  type       text not null,
  title      text not null,
  link       text,
  read       boolean not null default false,
  created_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications (user_id, read, created_at desc);

-- ---------------------------------------------------------------------------
-- Job queue (worker uses SELECT ... FOR UPDATE SKIP LOCKED)
-- ---------------------------------------------------------------------------
create table public.jobs (
  id            uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.submissions (id) on delete cascade,
  status        text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  attempts      int not null default 0,
  run_after     timestamptz not null default now(),
  locked_at     timestamptz,
  error         text,
  created_at    timestamptz not null default now()
);
create index jobs_pick_idx on public.jobs (status, run_after);

-- ---------------------------------------------------------------------------
-- Lock down: RLS on every table, no policies, and no Data API grants for anon/authenticated.
-- ---------------------------------------------------------------------------
do $$
declare t record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t.tablename);
    execute format('revoke all on table public.%I from anon, authenticated', t.tablename);
  end loop;
end $$;

-- Future tables and sequences in public get no anon/authenticated grants by default.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;
