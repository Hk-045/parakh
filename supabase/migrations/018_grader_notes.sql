-- Final audit P0: notes for graders (expected approach, required clauses, edge cases in the data).
-- Faculty and the evaluator read them; no student API ever selects this column.
alter table public.assignments add column if not exists grader_notes text not null default '';
