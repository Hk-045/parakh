-- A concern on a criterion goes with that criterion. With "set null", deleting an assignment
-- turned criterion concerns into "overall" ones and broke concerns_one_open_idx (Reset demo data too).
alter table public.concerns drop constraint if exists concerns_criterion_id_fkey;
alter table public.concerns add constraint concerns_criterion_id_fkey
  foreign key (criterion_id) references public.rubric_criteria (id) on delete cascade;

notify pgrst, 'reload schema';
