-- Step 9: the reference query's output, saved at publish time.
-- Shape: { "columns": [...], "rows": [[...], ...], "row_count": n }. Student answers are compared to it.
alter table public.sql_questions
  add column if not exists expected_output jsonb;
