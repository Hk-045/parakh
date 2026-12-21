-- Round 10 phase 2: the persona switcher lists active demo accounts that can sign in with the demo password:
-- the seeded login accounts and accounts a demo admin creates. Additive and backward compatible.
alter table public.profiles add column if not exists demo_login boolean not null default false;
update public.profiles set demo_login = true
 where is_demo and lower(email) in ('admin@parakh.demo', 'faculty.a@parakh.demo', 'faculty.b@parakh.demo',
                                     'student1@parakh.demo', 'student2@parakh.demo', 'student3@parakh.demo');
notify pgrst, 'reload schema';
