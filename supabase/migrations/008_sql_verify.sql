-- Step 15: SQL verification results (code checks run before the AI), kept with the evidence.
-- Faculty-only data: per-question match/mismatch, student output vs expected (first rows).
alter table public.evidence_bundles add column if not exists checks jsonb;

notify pgrst, 'reload schema';
