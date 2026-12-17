import { pool } from '../lib/db.js';
import { HttpError, type AuthUser } from './auth.js';

/**
 * Cohort ids the user may see:
 * admin and org head -> all; domain head -> cohorts of their domain;
 * faculty -> cohorts they teach; student -> cohorts they are enrolled in.
 */
export async function getVisibleCohortIds(user: AuthUser): Promise<string[]> {
  let sql: string;
  let params: unknown[] = [];
  if (user.role === 'admin' || (user.role === 'head' && user.head_scope === 'org')) {
    sql = `select id from public.cohorts`;
  } else if (user.role === 'head') {
    sql = `select id from public.cohorts where domain = $1`;
    params = [user.head_domain];
  } else if (user.role === 'faculty') {
    sql = `select cohort_id as id from public.cohort_faculty where faculty_id = $1`;
    params = [user.id];
  } else {
    sql = `select cohort_id as id from public.cohort_students where student_id = $1`;
    params = [user.id];
  }
  const { rows } = await pool.query<{ id: string }>(sql, params);
  return rows.map((r) => r.id);
}

/** Throws 403 unless the user may see this cohort. */
export async function assertCohortAccess(user: AuthUser, cohortId: string): Promise<void> {
  const ids = await getVisibleCohortIds(user);
  if (!ids.includes(cohortId)) throw new HttpError(403, 'You do not have access to this cohort.');
}
