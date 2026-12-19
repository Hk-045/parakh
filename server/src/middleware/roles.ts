import { pool } from '../lib/db.js';
import { hideTest } from '../lib/testData.js';
import { HttpError, type AuthUser } from './auth.js';

/**
 * Cohort ids the user may see:
 * admin and org head -> all; domain head -> cohorts of their domain;
 * faculty -> cohorts they teach; student -> cohorts they are enrolled in.
 * Demo accounts that see "all" (admin, heads) see only demo cohorts, so judges never see real data.
 */
export async function getVisibleCohortIds(user: AuthUser): Promise<string[]> {
  let sql: string;
  let params: unknown[] = [];
  const demoOnly = user.is_demo ? ' and is_demo = true' : '';
  if (user.role === 'admin' || (user.role === 'head' && user.head_scope === 'org')) {
    sql = `select id from public.cohorts where true${demoOnly}`;
  } else if (user.role === 'head') {
    sql = `select id from public.cohorts where domain = $1${demoOnly}`;
    params = [user.head_domain];
  } else if (user.role === 'faculty') {
    sql = `select cohort_id as id from public.cohort_faculty where faculty_id = $1`;
    params = [user.id];
  } else {
    sql = `select cohort_id as id from public.cohort_students where student_id = $1`;
    params = [user.id];
  }
  // Test cohorts (lib/testData.ts) never reach the live product.
  sql = `select v.id from (${sql}) v join public.cohorts c on c.id = v.id where true${hideTest('c')}`;
  const { rows } = await pool.query<{ id: string }>(sql, params);
  return rows.map((r) => r.id);
}

/** Throws 403 unless the user may see this cohort. */
export async function assertCohortAccess(user: AuthUser, cohortId: string): Promise<void> {
  const ids = await getVisibleCohortIds(user);
  if (!ids.includes(cohortId)) throw new HttpError(403, 'You do not have access to this cohort.');
}
