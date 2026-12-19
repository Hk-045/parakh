import { randomBytes } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { pool } from '../lib/db.js';
import { supabaseAdmin } from '../lib/supabase.js';
import { HttpError, clearProfileCache, requireAuth, requireRole } from '../middleware/auth.js';
import { clearHeadCache } from './analytics.js';
import { resetDemoData } from '../seed/seed.js';

export const adminRouter = Router();
adminRouter.use('/admin', requireAuth, requireRole('admin'));

const DOMAINS = ['DA', 'DS', 'FSD', 'GenAI', 'Other'] as const;

/**
 * Demo admins (the account judges use) see and change only demo data; real admins see everything.
 * Anything a demo admin creates is marked is_demo, so "Reset demo data" cleans it up.
 */
const demoOnly = (req: Request, alias: string) => (req.user!.is_demo ? ` and ${alias}.is_demo = true` : '');

function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const issue = r.error.issues[0];
    throw new HttpError(400, issue.message);
  }
  return r.data;
}

async function loadCohort(req: Request, id: string) {
  if (!z.string().uuid().safeParse(id).success) throw new HttpError(404, 'Cohort not found.');
  const { rows } = await pool.query(`select * from public.cohorts c where c.id = $1${demoOnly(req, 'c')}`, [id]);
  if (rows.length === 0) throw new HttpError(404, 'Cohort not found. It may have been removed by a demo reset.');
  return rows[0];
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------
adminRouter.get('/admin/overview', async (req, res) => {
  const { rows } = await pool.query(
    `select
       (select count(*) from public.cohorts c where true${demoOnly(req, 'c')})::int as cohorts,
       (select count(*) from public.profiles p where role = 'faculty'${demoOnly(req, 'p')})::int as faculty,
       (select count(*) from public.profiles p where role = 'student'${demoOnly(req, 'p')})::int as students,
       (select count(*) from public.profiles p where role = 'head'${demoOnly(req, 'p')})::int as heads,
       (select count(*) from public.profiles p where role = 'student'${demoOnly(req, 'p')}
          and not exists (select 1 from public.cohort_students s where s.student_id = p.id))::int as students_without_cohort`,
  );
  res.json(rows[0]);
});

// ---------------------------------------------------------------------------
// Cohorts
// ---------------------------------------------------------------------------
const cohortInput = z.object({
  name: z.string().trim().min(3, 'Name must be at least 3 characters').max(120),
  domain: z.enum(DOMAINS),
  program: z.enum(['skills', 'ioi']),
  start_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-01-15')
    .nullable()
    .optional(),
});

adminRouter.get('/admin/cohorts', async (req, res) => {
  const { rows } = await pool.query(
    `select c.id, c.name, c.domain, c.program, c.start_date, c.is_demo,
            (select count(*) from public.cohort_students s where s.cohort_id = c.id)::int as student_count,
            (select count(*) from public.cohort_faculty f where f.cohort_id = c.id)::int as faculty_count,
            coalesce((select string_agg(p.name, ', ' order by p.name)
                        from public.cohort_faculty f join public.profiles p on p.id = f.faculty_id
                       where f.cohort_id = c.id), '') as faculty_names
       from public.cohorts c
      where true${demoOnly(req, 'c')}
      order by c.start_date nulls last, c.name`,
  );
  res.json(rows);
});

adminRouter.post('/admin/cohorts', async (req, res) => {
  const body = parse(cohortInput, req.body);
  const { rows } = await pool.query(
    `insert into public.cohorts (name, domain, program, start_date, is_demo) values ($1, $2, $3, $4, $5) returning *`,
    [body.name, body.domain, body.program, body.start_date ?? null, req.user!.is_demo],
  );
  res.status(201).json(rows[0]);
});

adminRouter.patch('/admin/cohorts/:id', async (req, res) => {
  await loadCohort(req, req.params.id);
  const body = parse(cohortInput, req.body);
  const { rows } = await pool.query(
    `update public.cohorts set name = $2, domain = $3, program = $4, start_date = $5 where id = $1 returning *`,
    [req.params.id, body.name, body.domain, body.program, body.start_date ?? null],
  );
  res.json(rows[0]);
});

adminRouter.get('/admin/cohorts/:id', async (req, res) => {
  const cohort = await loadCohort(req, req.params.id);
  const { rows: faculty } = await pool.query(
    `select p.id, p.name, p.email from public.cohort_faculty f join public.profiles p on p.id = f.faculty_id
      where f.cohort_id = $1 order by p.name`,
    [cohort.id],
  );
  const { rows: students } = await pool.query(
    `select p.id, p.name, p.email from public.cohort_students s join public.profiles p on p.id = s.student_id
      where s.cohort_id = $1 order by p.name`,
    [cohort.id],
  );
  res.json({ cohort, faculty, students });
});

const membersInput = z.object({
  role: z.enum(['faculty', 'student']),
  user_ids: z.array(z.string().uuid()).min(1, 'Pick at least one person').max(500),
});

adminRouter.post('/admin/cohorts/:id/members', async (req, res) => {
  const cohort = await loadCohort(req, req.params.id);
  const body = parse(membersInput, req.body);

  // Only users of the right role (and, for demo admins, only demo users) can be added.
  const { rows: valid } = await pool.query<{ id: string }>(
    `select p.id from public.profiles p where p.id = any($1) and p.role = $2${demoOnly(req, 'p')}`,
    [body.user_ids, body.role],
  );
  if (valid.length !== body.user_ids.length) {
    throw new HttpError(400, `Some selected people are not ${body.role === 'faculty' ? 'faculty' : 'students'}. Refresh and try again.`);
  }
  const table = body.role === 'faculty' ? 'cohort_faculty' : 'cohort_students';
  const col = body.role === 'faculty' ? 'faculty_id' : 'student_id';
  const { rowCount } = await pool.query(
    `insert into public.${table} (cohort_id, ${col}) select $1, unnest($2::uuid[]) on conflict do nothing`,
    [cohort.id, body.user_ids],
  );
  res.json({ added: rowCount ?? 0, already: body.user_ids.length - (rowCount ?? 0) });
});

adminRouter.delete('/admin/cohorts/:id/members/:userId', async (req, res) => {
  const cohort = await loadCohort(req, req.params.id);
  const userId = req.params.userId;
  if (!z.string().uuid().safeParse(userId).success) throw new HttpError(404, 'Person not found.');
  const a = await pool.query(`delete from public.cohort_faculty where cohort_id = $1 and faculty_id = $2`, [cohort.id, userId]);
  const b = await pool.query(`delete from public.cohort_students where cohort_id = $1 and student_id = $2`, [cohort.id, userId]);
  if ((a.rowCount ?? 0) + (b.rowCount ?? 0) === 0) throw new HttpError(404, 'This person is not in the cohort.');
  res.json({ removed: true });
});

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------
adminRouter.get('/admin/users', async (req, res) => {
  const { rows } = await pool.query(
    `select p.id, p.name, p.email, p.role, p.head_scope, p.head_domain, p.is_demo, p.created_at,
            coalesce((select json_agg(json_build_object('id', c.id, 'name', c.name, 'domain', c.domain) order by c.name)
                        from public.cohorts c
                       where c.id in (select cohort_id from public.cohort_students where student_id = p.id
                                      union select cohort_id from public.cohort_faculty where faculty_id = p.id)), '[]') as cohorts
       from public.profiles p
      where true${demoOnly(req, 'p')}
      order by p.role, p.name`,
  );
  res.json(rows);
});

const userInput = z
  .object({
    name: z.string().trim().min(2, 'Name must be at least 2 characters').max(120),
    email: z.string().trim().toLowerCase().email('Enter a valid email'),
    role: z.enum(['admin', 'faculty', 'student', 'head']),
    head_scope: z.enum(['domain', 'org']).nullable().optional(),
    head_domain: z.enum(DOMAINS).nullable().optional(),
    cohort_ids: z.array(z.string().uuid()).max(50).optional(),
  })
  .refine((u) => u.role !== 'head' || !!u.head_scope, { message: 'Pick a scope for the head', path: ['head_scope'] })
  .refine((u) => u.role !== 'head' || u.head_scope !== 'domain' || !!u.head_domain, {
    message: 'Pick the domain this head oversees',
    path: ['head_domain'],
  });

adminRouter.post('/admin/users', async (req, res) => {
  const body = parse(userInput, req.body);
  const isDemo = req.user!.is_demo;

  const { rows: existing } = await pool.query(`select 1 from public.profiles where lower(email) = $1`, [body.email]);
  if (existing.length > 0) throw new HttpError(409, 'A user with this email already exists.');

  // Cohorts must be visible to this admin (demo admins: demo cohorts only).
  const cohortIds = body.role === 'faculty' || body.role === 'student' ? (body.cohort_ids ?? []) : [];
  if (cohortIds.length > 0) {
    const { rows } = await pool.query(`select id from public.cohorts c where c.id = any($1)${demoOnly(req, 'c')}`, [cohortIds]);
    if (rows.length !== cohortIds.length) throw new HttpError(400, 'One of the selected cohorts no longer exists. Refresh and try again.');
  }

  // The admin shares this one-time password with the user (no email is sent).
  const tempPassword = randomBytes(9).toString('base64url');
  const { data, error } = await supabaseAdmin.auth.admin.createUser({
    email: body.email,
    password: tempPassword,
    email_confirm: true,
    user_metadata: { name: body.name, is_demo: isDemo },
  });
  if (error || !data.user) {
    const msg = /already/i.test(error?.message ?? '') ? 'A user with this email already exists.' : "Couldn't create the login. Try again.";
    throw new HttpError(error && /already/i.test(error.message) ? 409 : 502, msg);
  }

  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(
      `insert into public.profiles (id, name, email, role, head_scope, head_domain, is_demo)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [
        data.user.id,
        body.name,
        body.email,
        body.role,
        body.role === 'head' ? body.head_scope : null,
        body.role === 'head' && body.head_scope === 'domain' ? body.head_domain : null,
        isDemo,
      ],
    );
    if (cohortIds.length > 0) {
      const table = body.role === 'faculty' ? 'cohort_faculty' : 'cohort_students';
      const col = body.role === 'faculty' ? 'faculty_id' : 'student_id';
      await client.query(`insert into public.${table} (cohort_id, ${col}) select unnest($1::uuid[]), $2`, [cohortIds, data.user.id]);
    }
    await client.query('commit');
  } catch (err) {
    await client.query('rollback');
    await supabaseAdmin.auth.admin.deleteUser(data.user.id); // don't leave a login without a profile
    throw err;
  } finally {
    client.release();
  }

  res.status(201).json({ id: data.user.id, email: body.email, temp_password: tempPassword });
});

// ---------------------------------------------------------------------------
// Reset demo data (only demo data; see seed.ts)
// ---------------------------------------------------------------------------
let resetRunning = false;
adminRouter.post('/admin/reset-demo', async (_req, res) => {
  if (resetRunning) throw new HttpError(409, 'A reset is already running. Wait a few seconds.');
  resetRunning = true;
  try {
    const summary = await resetDemoData();
    clearProfileCache();
    clearHeadCache();
    res.json(summary);
  } finally {
    resetRunning = false;
  }
});
