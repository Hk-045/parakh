import { Router } from 'express';
import { z } from 'zod';
import { HttpError, requireAuth, requireRole } from '../middleware/auth.js';
import { getVisibleCohortIds } from '../middleware/roles.js';
import { cohortProgress } from '../lib/analytics.js';

/**
 * Cohort progress (faculty for their cohorts; admins read every batch in their scope) and the faculty
 * Today glance. Round 10: the head role and its command center are gone; admin reports live in routes/admin.ts.
 */
export const analyticsRouter = Router();

analyticsRouter.use('/cohorts', requireAuth, requireRole('faculty', 'admin'));

/** Students x assignments for one cohort. 404 when the cohort is not in the user's scope. */
analyticsRouter.get('/cohorts/:id/progress', async (req, res) => {
  const id = String(req.params.id);
  if (!z.string().uuid().safeParse(id).success) throw new HttpError(404, 'Batch not found.');
  const visible = await getVisibleCohortIds(req.user!);
  if (!visible.includes(id)) throw new HttpError(404, 'Batch not found.');
  const p = await cohortProgress(id);
  if (!p) throw new HttpError(404, 'Batch not found.');
  res.json(p);
});

/** Faculty Today: each of my cohorts at a glance (average, at-risk count, two weakest categories). */
analyticsRouter.get('/faculty/cohorts-glance', requireAuth, requireRole('faculty'), async (req, res) => {
  const ids = await getVisibleCohortIds(req.user!);
  const items = [];
  // Cohorts in parallel (one after another cost a round trip per query per cohort).
  for (const p of await Promise.all(ids.map((id) => cohortProgress(id)))) {
    if (!p) continue;
    items.push({
      id: p.cohort.id,
      name: p.cohort.name,
      domain: p.cohort.domain,
      students: p.students.length,
      assignments: p.assignments.length,
      released: p.released,
      average: p.average,
      at_risk_count: p.at_risk_count,
      weakest: p.weakest,
    });
  }
  items.sort((a, b) => a.name.localeCompare(b.name));
  res.json({ items });
});
