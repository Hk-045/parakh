import { Router, type Request } from 'express';
import { z } from 'zod';
import { pool } from '../lib/db.js';
import { HttpError, requireAuth, requireRole } from '../middleware/auth.js';
import { getVisibleCohortIds } from '../middleware/roles.js';
import { DAYS, LIST_KINDS, atRiskStudents, cohortProgress, dataSource, headList, headOverview } from '../lib/analytics.js';

/**
 * Head command center (read-only), the at-risk list, and cohort progress (faculty for their cohorts,
 * heads read-only for cohorts in their scope). Scope: org head = every domain (optional domain filter),
 * domain head = their domain only, demo heads = demo cohorts only (getVisibleCohortIds).
 */
export const analyticsRouter = Router();

analyticsRouter.use('/head', requireAuth, requireRole('head'));
analyticsRouter.use('/cohorts', requireAuth, requireRole('faculty', 'head', 'admin'));

const filters = z.object({
  domain: z.string().max(20).optional(),
  days: z.coerce
    .number()
    .refine((d) => (DAYS as readonly number[]).includes(d), 'Pick 7, 30 or 90 days.')
    .default(30),
});

/**
 * Head aggregates are heavy and read-only: each answer is kept for 60 s. The key is the exact set of
 * cohorts in scope (so demo and real scopes never share an entry) plus the filters.
 */
const HEAD_TTL_MS = 60_000;
const headCache = new Map<string, { until: number; value: unknown }>();
export function clearHeadCache() {
  headCache.clear();
}
async function cached<T>(key: string, make: () => Promise<T>): Promise<T> {
  const hit = headCache.get(key);
  if (hit && hit.until > Date.now()) return hit.value as T;
  const value = await make();
  if (headCache.size > 200) headCache.clear();
  headCache.set(key, { until: Date.now() + HEAD_TTL_MS, value });
  return value;
}
const scopeKey = (ids: string[]) => [...ids].sort().join(',');

/** Cohort ids in scope, narrowed by the domain filter (a domain head is already limited to their domain). */
async function headScope(req: Request, domain?: string) {
  const visible = await getVisibleCohortIds(req.user!);
  const { rows } = await pool.query<{ id: string; domain: string; is_demo: boolean }>(
    `select id, domain, is_demo from public.cohorts where id = any($1::uuid[])`,
    [visible],
  );
  const domains = [...new Set(rows.map((r) => r.domain))].sort();
  // A domain head always sees their own domain; the filter is for org heads.
  const filter = req.user!.head_scope === 'org' && domain && domain !== 'all' ? domain : null;
  const inScope = filter ? rows.filter((r) => r.domain === filter) : rows;
  return { ids: inScope.map((r) => r.id), domains, data: dataSource(inScope.map((r) => r.is_demo)) };
}

analyticsRouter.get('/head/overview', async (req, res) => {
  const f = filters.safeParse(req.query);
  if (!f.success) throw new HttpError(400, f.error.issues[0].message);
  const scope = await headScope(req, f.data.domain);
  const u = req.user!;
  res.json({
    scope: { kind: u.head_scope, domain: u.head_domain, domains: scope.domains, is_demo: u.is_demo, data: scope.data },
    ...(await cached(`overview|${scopeKey(scope.ids)}|${f.data.days}`, () => headOverview(scope.ids, f.data.days))),
  });
});

analyticsRouter.get('/head/at-risk', async (req, res) => {
  const f = filters.safeParse(req.query);
  if (!f.success) throw new HttpError(400, f.error.issues[0].message);
  const scope = await headScope(req, f.data.domain);
  const items = await cached(`at-risk|${scopeKey(scope.ids)}`, () => atRiskStudents(scope.ids));
  res.json({ domains: scope.domains, items });
});

analyticsRouter.get('/head/list', async (req, res) => {
  const f = filters.extend({ kind: z.enum(LIST_KINDS) }).safeParse(req.query);
  if (!f.success) throw new HttpError(400, 'Unknown list.');
  const scope = await headScope(req, f.data.domain);
  const items = await cached(`list|${scopeKey(scope.ids)}|${f.data.days}|${f.data.kind}`, () => headList(scope.ids, f.data.days, f.data.kind));
  res.json({ kind: f.data.kind, items });
});

/** Students x assignments for one cohort. 404 when the cohort is not in the user's scope. */
analyticsRouter.get('/cohorts/:id/progress', async (req, res) => {
  const id = String(req.params.id);
  if (!z.string().uuid().safeParse(id).success) throw new HttpError(404, 'Cohort not found.');
  const visible = await getVisibleCohortIds(req.user!);
  if (!visible.includes(id)) throw new HttpError(404, 'Cohort not found.');
  const p = await cohortProgress(id);
  if (!p) throw new HttpError(404, 'Cohort not found.');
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
