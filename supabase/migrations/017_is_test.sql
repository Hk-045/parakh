-- Test data never shows on the live product (audit P0-1).
-- Test processes (test scripts, the local mock server with TEST_DATA=1) set the session setting
-- app.is_test = 'on' on every connection, so whatever they create is marked is_test by default.
-- The live server never sets it; it hides is_test rows from every list, and Reset demo data deletes them.
alter table public.assignments   add column if not exists is_test boolean not null default (coalesce(current_setting('app.is_test', true), '') = 'on');
alter table public.cohorts       add column if not exists is_test boolean not null default (coalesce(current_setting('app.is_test', true), '') = 'on');
alter table public.notifications add column if not exists is_test boolean not null default (coalesce(current_setting('app.is_test', true), '') = 'on');
create index if not exists assignments_is_test_idx on public.assignments (id) where is_test;
create index if not exists cohorts_is_test_idx on public.cohorts (id) where is_test;

-- Leftovers of earlier test runs, marked so the next reset (and the lists) skip them.
update public.assignments set is_test = true where title like '[test-%';
update public.cohorts set is_test = true where name like '[test-%';
