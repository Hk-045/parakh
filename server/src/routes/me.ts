import { Router } from 'express';
import { pool } from '../lib/db.js';
import { requireAuth } from '../middleware/auth.js';
import { getVisibleCohortIds } from '../middleware/roles.js';

export const meRouter = Router();

/** The signed-in user's profile and the cohorts they can see. */
meRouter.get('/me', requireAuth, async (req, res) => {
  const user = req.user!;
  const ids = await getVisibleCohortIds(user);
  const { rows: cohorts } = await pool.query(
    `select c.id, c.name, c.domain, c.program, c.start_date,
            (select count(*) from public.cohort_students s where s.cohort_id = c.id and s.removed_at is null)::int as student_count,
            (select count(*) from public.cohort_faculty f where f.cohort_id = c.id)::int as faculty_count,
            coalesce((select string_agg(p.name, ', ' order by p.name)
                        from public.cohort_faculty f join public.profiles p on p.id = f.faculty_id
                       where f.cohort_id = c.id), '') as faculty_names
       from public.cohorts c
      where c.id = any($1)
      order by c.start_date nulls last, c.name`,
    [ids],
  );
  res.json({ profile: user, cohorts });
});

/**
 * Round 10: the persona switcher's list. Demo accounts only, and only active demo logins (seed accounts and the
 * ones a demo admin created): deactivated accounts and the retired head accounts never show.
 */
meRouter.get('/demo/personas', requireAuth, async (req, res) => {
  if (!req.user!.is_demo) {
    res.json({ items: [] });
    return;
  }
  const { rows } = await pool.query(
    `select p.id, p.name, p.email, p.role,
            coalesce((select string_agg(c.name, ' + ' order by c.name) from public.cohorts c
                       where c.archived_at is null and c.id in (
                         select cohort_id from public.cohort_students where student_id = p.id and removed_at is null
                         union select cohort_id from public.cohort_faculty where faculty_id = p.id)), '') as batches
       from public.profiles p
      where p.is_demo and p.demo_login and p.deactivated_at is null and p.role in ('admin', 'faculty', 'student')
      order by case p.role when 'admin' then 0 when 'faculty' then 1 else 2 end, p.created_at, p.name`,
  );
  res.json({ items: rows });
});
