-- Step 24: a category per rubric criterion, so the head's weak-areas heatmap can compare across assignments.
-- Null on older rows: the server falls back to a keyword match on the name (server/src/lib/categories.ts).
alter table public.rubric_criteria add column if not exists category text
  check (category is null or category in ('correctness', 'code_quality', 'documentation', 'edge_cases', 'visuals', 'insights', 'other'));

-- Head and cohort-progress aggregates read these often.
create index if not exists assignments_published_at_idx on public.assignments (published_at);
create index if not exists submissions_assignment_student_idx on public.submissions (assignment_id, student_id) where is_latest;

notify pgrst, 'reload schema';
