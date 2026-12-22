import { randomBytes } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { pool } from '../lib/db.js';
import { supabaseAdmin } from '../lib/supabase.js';
import { HttpError, clearProfileCache, requireAuth, requireRole } from '../middleware/auth.js';
import { getVisibleCohortIds } from '../middleware/roles.js';
import { batchList, batchReport, facultyList, facultyReport, failedList, overview } from '../lib/reports.js';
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
    throw new HttpError(400, issue.message, { field: issue.path.join(".") });
  }
  return r.data;
}

async function loadCohort(req: Request, id: string) {
  if (!z.string().uuid().safeParse(id).success) throw new HttpError(404, 'Batch not found.');
  const { rows } = await pool.query(`select * from public.cohorts c where c.id = $1${demoOnly(req, 'c')}`, [id]);
  if (rows.length === 0) throw new HttpError(404, "This batch isn't available, or you don't have access.");
  return rows[0];
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------
/** Round 10: the admin is the academic head. Reports cover every batch in scope (demo admins: demo batches). */
const scope = (req: Request) => getVisibleCohortIds(req.user!);
const isUuid = (v: string) => z.string().uuid().safeParse(v).success;

adminRouter.get('/admin/overview', async (req, res) => {
  res.json(await overview(await scope(req), req.user!.is_demo));
});

adminRouter.get('/admin/failed', async (req, res) => {
  res.json({ items: await failedList(await scope(req)) });
});

adminRouter.get('/admin/reports/batches', async (req, res) => {
  res.json(await batchList(await scope(req)));
});

adminRouter.get('/admin/reports/batches/:id', async (req, res) => {
  const id = String(req.params.id);
  const ids = await scope(req);
  if (!isUuid(id) || !ids.includes(id)) throw new HttpError(404, "This batch isn't available, or you don't have access.");
  res.json(await batchReport(id));
});

adminRouter.get('/admin/reports/faculty', async (req, res) => {
  res.json(await facultyList(await scope(req), req.user!.is_demo));
});

adminRouter.get('/admin/reports/faculty/:id', async (req, res) => {
  const id = String(req.params.id);
  if (!isUuid(id)) throw new HttpError(404, 'Faculty member not found.');
  const report = await facultyReport(await scope(req), req.user!.is_demo, id);
  if (!report) throw new HttpError(404, 'Faculty member not found.');
  res.json(report);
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

/** Batch names are unique per domain (case and extra spaces ignored), among the batches this admin can see. */
async function nameTaken(req: Request, name: string, domain: string, exceptId?: string) {
  const { rows } = await pool.query(
    `select 1 from public.cohorts c
      where lower(regexp_replace(trim(c.name), '\\s+', ' ', 'g')) = lower(regexp_replace(trim($1), '\\s+', ' ', 'g'))
        and c.domain = $2 and ($3::uuid is null or c.id <> $3)${demoOnly(req, 'c')}`,
    [name, domain, exceptId ?? null],
  );
  if (rows.length) throw new HttpError(409, `A ${domain} batch with this name already exists.`, { field: 'name' });
}

adminRouter.post('/admin/cohorts', async (req, res) => {
  const body = parse(cohortInput, req.body);
  await nameTaken(req, body.name, body.domain);
  const { rows } = await pool.query(
    `insert into public.cohorts (name, domain, program, start_date, is_demo) values ($1, $2, $3, $4, $5) returning *`,
    [body.name, body.domain, body.program, body.start_date ?? null, req.user!.is_demo],
  );
  res.status(201).json(rows[0]);
});

adminRouter.patch('/admin/cohorts/:id', async (req, res) => {
  await loadCohort(req, req.params.id);
  const body = parse(cohortInput, req.body);
  await nameTaken(req, body.name, body.domain, req.params.id);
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
    `select p.id, p.name, p.email, s.enrolled_at, (p.deactivated_at is not null) as inactive
       from public.cohort_students s join public.profiles p on p.id = s.student_id
      where s.cohort_id = $1 and s.removed_at is null order by p.name`,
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
  if (cohort.archived_at) throw new HttpError(400, 'This batch is archived. Restore it before adding people.');
  let added = 0;
  if (body.role === 'faculty') {
    const { rowCount } = await pool.query(
      `insert into public.cohort_faculty (cohort_id, faculty_id) select $1, unnest($2::uuid[]) on conflict do nothing`,
      [cohort.id, body.user_ids],
    );
    added = rowCount ?? 0;
  } else {
    // A student joins from now (enrolled_at); someone who left earlier starts again from now.
    const { rowCount } = await pool.query(
      `insert into public.cohort_students (cohort_id, student_id, enrolled_at) select $1, unnest($2::uuid[]), now()
       on conflict (cohort_id, student_id) do update set enrolled_at = now(), removed_at = null
         where public.cohort_students.removed_at is not null`,
      [cohort.id, body.user_ids],
    );
    added = rowCount ?? 0;
  }
  clearProfileCache();
  res.json({ added, already: body.user_ids.length - added });
});

adminRouter.delete('/admin/cohorts/:id/members/:userId', async (req, res) => {
  const cohort = await loadCohort(req, req.params.id);
  const userId = req.params.userId;
  if (!z.string().uuid().safeParse(userId).success) throw new HttpError(404, 'Person not found.');
  const a = await pool.query(`delete from public.cohort_faculty where cohort_id = $1 and faculty_id = $2`, [cohort.id, userId]);
  // Students are never deleted from a batch: removed_at keeps their history (old results and rates stay the same).
  const b = await pool.query(
    `update public.cohort_students set removed_at = now() where cohort_id = $1 and student_id = $2 and removed_at is null`,
    [cohort.id, userId],
  );
  if ((a.rowCount ?? 0) + (b.rowCount ?? 0) === 0) throw new HttpError(404, 'This person is not in the batch.');
  res.json({ removed: true });
});

/** Archive (never delete): the batch leaves lists and pickers; its history and results stay. */
adminRouter.post('/admin/cohorts/:id/archive', async (req, res) => {
  const cohort = await loadCohort(req, req.params.id);
  await pool.query(`update public.cohorts set archived_at = coalesce(archived_at, now()) where id = $1`, [cohort.id]);
  res.json({ ok: true });
});

adminRouter.post('/admin/cohorts/:id/restore', async (req, res) => {
  const cohort = await loadCohort(req, req.params.id);
  await pool.query(`update public.cohorts set archived_at = null where id = $1`, [cohort.id]);
  res.json({ ok: true });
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
    // Round 10: the head role is retired (admins are the academic head); 'head' is no longer accepted.
    role: z.enum(['admin', 'faculty', 'student']),
    cohort_ids: z.array(z.string().uuid()).max(50).optional(),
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
    if (rows.length !== cohortIds.length) throw new HttpError(400, 'One of the selected batches no longer exists. Refresh and try again.');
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
        null,
        null,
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
/** Round 14.2 #3: the reset runs only with the word typed in the dialog (also checked here, not only in the client). */
export const RESET_WORD = 'RESET';
export const resetConfirmed = (body: unknown) => !!body && typeof body === 'object' && (body as { confirm?: unknown }).confirm === RESET_WORD;

adminRouter.post('/admin/reset-demo', async (req, res) => {
  if (!resetConfirmed(req.body)) throw new HttpError(400, 'Type RESET to confirm the reset.');
  if (resetRunning) throw new HttpError(409, 'A reset is already running. Wait a few seconds.');
  resetRunning = true;
  try {
    const summary = await resetDemoData();
    clearProfileCache();
    res.json(summary);
  } finally {
    resetRunning = false;
  }
});
