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
            (select count(*) from public.cohort_students s where s.cohort_id = c.id)::int as student_count,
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
