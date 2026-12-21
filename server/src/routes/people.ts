/**
 * Round 10 phase 2: People (students, faculty), CSV import and the student profile. Admin only, checked here on
 * every route (not only hidden in the UI). Demo admins see and change only demo people, and everything they create
 * is a demo account (is_demo, demo password, listed in the persona switcher). Nobody is deleted: people are
 * deactivated, students leave a batch with removed_at set, so history and old results stay.
 */
import { randomBytes } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { PoolClient } from 'pg';
import { env } from '../env.js';
import { pool } from '../lib/db.js';
import { supabaseAdmin } from '../lib/supabase.js';
import { HttpError, clearProfileCache, requireAuth, requireRole } from '../middleware/auth.js';
import { getVisibleCohortIds } from '../middleware/roles.js';
import { MAX_IMPORT_ROWS, checkRows, readRows, skippedCsv, type Known } from '../lib/csvImport.js';
import { studentProfile } from '../lib/reports.js';

export const peopleRouter = Router();
peopleRouter.use('/admin', requireAuth, requireRole('admin'));

const DOMAINS = ['DA', 'DS', 'FSD', 'GenAI', 'Other'] as const;
const isUuid = (v: string) => z.string().uuid().safeParse(v).success;
const demoOnly = (req: Request, alias: string) => (req.user!.is_demo ? ` and ${alias}.is_demo = true` : '');

function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const issue = r.error.issues[0];
    throw new HttpError(400, issue.message, { field: issue.path.join('.') });
  }
  return r.data;
}

/** Batches this admin may put people in: visible and not archived. */
async function activeBatchIds(req: Request): Promise<Set<string>> {
  const ids = await getVisibleCohortIds(req.user!);
  const { rows } = await pool.query<{ id: string }>(`select id from public.cohorts where id = any($1::uuid[]) and archived_at is null`, [ids]);
  return new Set(rows.map((r) => r.id));
}

async function emailTaken(email: string, exceptId?: string) {
  const { rows } = await pool.query(`select 1 from public.profiles where lower(email) = lower($1) and ($2::uuid is null or id <> $2)`, [email, exceptId ?? null]);
  return rows.length > 0;
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------
peopleRouter.get('/admin/people/students', async (req, res) => {
  const { rows } = await pool.query(
    `select p.id, p.name, p.email, (p.deactivated_at is not null) as inactive, p.created_at,
            coalesce((select json_agg(json_build_object('id', c.id, 'name', c.name, 'domain', c.domain) order by c.name)
                        from public.cohort_students cs join public.cohorts c on c.id = cs.cohort_id
                       where cs.student_id = p.id and cs.removed_at is null and c.archived_at is null), '[]') as batches
       from public.profiles p where p.role = 'student'${demoOnly(req, 'p')}
      order by p.name`,
  );
  res.json({ items: rows });
});

peopleRouter.get('/admin/people/faculty', async (req, res) => {
  const { rows } = await pool.query(
    `select p.id, p.name, p.email, p.domains, (p.deactivated_at is not null) as inactive,
            coalesce((select json_agg(json_build_object('id', c.id, 'name', c.name, 'domain', c.domain) order by c.name)
                        from public.cohort_faculty cf join public.cohorts c on c.id = cf.cohort_id
                       where cf.faculty_id = p.id and c.archived_at is null), '[]') as batches
       from public.profiles p where p.role = 'faculty'${demoOnly(req, 'p')}
      order by p.name`,
  );
  res.json({ items: rows });
});

peopleRouter.get('/admin/people/batches', async (req, res) => {
  const ids = await getVisibleCohortIds(req.user!);
  const { rows } = await pool.query(
    `select c.id, c.name, c.domain, c.program, c.start_date, (c.archived_at is not null) as archived,
            (select count(*)::int from public.cohort_students cs join public.profiles p on p.id = cs.student_id
              where cs.cohort_id = c.id and cs.removed_at is null and p.deactivated_at is null) as students,
            coalesce((select json_agg(json_build_object('id', p.id, 'name', p.name) order by p.name)
                        from public.cohort_faculty cf join public.profiles p on p.id = cf.faculty_id
                       where cf.cohort_id = c.id), '[]') as faculty
       from public.cohorts c where c.id = any($1::uuid[])
      order by (c.archived_at is not null), c.start_date desc nulls last, c.name`,
    [ids],
  );
  res.json({ items: rows });
});

// ---------------------------------------------------------------------------
// Create and edit a person
// ---------------------------------------------------------------------------
const name = z.string().trim().min(2, 'Name must be at least 2 characters').max(120, 'Name is too long');
const email = z.string().trim().toLowerCase().email('Enter a valid email, like name@example.com');
const personInput = z.object({
  role: z.enum(['student', 'faculty']),
  name,
  email,
  cohort_ids: z.array(z.string().uuid()).max(50).default([]),
  domains: z.array(z.enum(DOMAINS)).max(5).default([]),
});

/**
 * Creates the login and the profile (with batches) together: if the database part fails, the login is removed,
 * so there is never half a person. Demo admins create demo accounts that sign in with the demo password.
 */
export async function createPerson(
  input: { role: 'student' | 'faculty'; name: string; email: string; cohort_ids: string[]; domains: string[] },
  isDemo: boolean,
  db?: PoolClient,
): Promise<{ id: string; temp_password: string | null }> {
  const password = isDemo ? env.DEMO_PASSWORD : randomBytes(9).toString('base64url');
  const { data, error } = await supabaseAdmin.auth.admin.createUser({ email: input.email, password, email_confirm: true, user_metadata: { name: input.name, is_demo: isDemo } });
  if (error || !data.user) {
    if (/already/i.test(error?.message ?? '')) throw new HttpError(409, 'A user with this email already exists.', { field: 'email' });
    throw new HttpError(502, "Couldn't create the login. Try again.");
  }
  const client = db ?? (await pool.connect());
  try {
    if (!db) await client.query('begin');
    await client.query(
      `insert into public.profiles (id, name, email, role, is_demo, demo_login, domains) values ($1, $2, $3, $4, $5, $5, $6)`,
      [data.user.id, input.name, input.email, input.role, isDemo, input.role === 'faculty' ? input.domains : []],
    );
    if (input.cohort_ids.length) {
      if (input.role === 'student') {
        await client.query(`insert into public.cohort_students (cohort_id, student_id, enrolled_at) select unnest($1::uuid[]), $2, now()`, [input.cohort_ids, data.user.id]);
      } else {
        await client.query(`insert into public.cohort_faculty (cohort_id, faculty_id) select unnest($1::uuid[]), $2`, [input.cohort_ids, data.user.id]);
      }
    }
    if (!db) await client.query('commit');
  } catch (err) {
    if (!db) await client.query('rollback');
    await supabaseAdmin.auth.admin.deleteUser(data.user.id);
    throw err;
  } finally {
    if (!db) client.release();
  }
  return { id: data.user.id, temp_password: isDemo ? null : password };
}

peopleRouter.post('/admin/people', async (req, res) => {
  const body = parse(personInput, req.body);
  if (await emailTaken(body.email)) throw new HttpError(409, 'A user with this email already exists.', { field: 'email' });
  const allowed = await activeBatchIds(req);
  if (body.cohort_ids.some((c) => !allowed.has(c))) throw new HttpError(400, 'One of the selected batches is archived or no longer exists. Refresh and try again.', { field: 'cohort_ids' });
  const made = await createPerson(body, req.user!.is_demo);
  res.status(201).json({ ...made, email: body.email, demo: req.user!.is_demo });
});

async function loadPerson(req: Request, id: string) {
  if (!isUuid(id)) throw new HttpError(404, 'Person not found.');
  const { rows } = await pool.query<{ id: string; role: string; email: string; deactivated_at: string | null }>(
    `select p.id, p.role, p.email, p.deactivated_at from public.profiles p where p.id = $1 and p.role in ('student', 'faculty', 'admin')${demoOnly(req, 'p')}`,
    [id],
  );
  if (!rows.length) throw new HttpError(404, "This person isn't available, or you don't have access.");
  return rows[0];
}

const editInput = z.object({ name, email, domains: z.array(z.enum(DOMAINS)).max(5).optional(), cohort_ids: z.array(z.string().uuid()).max(50).optional() });

peopleRouter.patch('/admin/people/:id', async (req, res) => {
  const p = await loadPerson(req, String(req.params.id));
  if (p.role === 'admin') throw new HttpError(403, 'Admins are edited elsewhere.');
  const body = parse(editInput, req.body);
  if (await emailTaken(body.email, p.id)) throw new HttpError(409, 'A user with this email already exists.', { field: 'email' });
  const allowed = await activeBatchIds(req);
  if (body.cohort_ids?.some((c) => !allowed.has(c))) throw new HttpError(400, 'One of the selected batches is archived or no longer exists. Refresh and try again.', { field: 'cohort_ids' });
  if (body.email !== p.email.toLowerCase()) {
    const { error } = await supabaseAdmin.auth.admin.updateUserById(p.id, { email: body.email, email_confirm: true });
    if (error) throw new HttpError(/already/i.test(error.message) ? 409 : 502, /already/i.test(error.message) ? 'A user with this email already exists.' : "Couldn't change the email. Try again.", { field: 'email' });
  }
  const db = await pool.connect();
  try {
    await db.query('begin');
    await db.query(`update public.profiles set name = $2, email = $3, domains = coalesce($4, domains) where id = $1`, [p.id, body.name, body.email, p.role === 'faculty' ? (body.domains ?? null) : null]);
    if (body.cohort_ids) await setBatches(db, p.id, p.role as 'student' | 'faculty', body.cohort_ids, allowed);
    await db.query('commit');
  } catch (e) {
    await db.query('rollback');
    throw e;
  } finally {
    db.release();
  }
  clearProfileCache();
  res.json({ ok: true });
});

/**
 * Sets a person's batches among the ones this admin manages (other batches are left alone).
 * Students: new batches start now; a batch they leave keeps the row with removed_at (history stays).
 */
async function setBatches(db: PoolClient, personId: string, role: 'student' | 'faculty', want: string[], allowed: Set<string>) {
  const scope = [...allowed];
  if (role === 'faculty') {
    await db.query(`delete from public.cohort_faculty where faculty_id = $1 and cohort_id = any($2::uuid[]) and not (cohort_id = any($3::uuid[]))`, [personId, scope, want]);
    await db.query(`insert into public.cohort_faculty (cohort_id, faculty_id) select unnest($2::uuid[]), $1 on conflict do nothing`, [personId, want]);
    return;
  }
  await db.query(
    `update public.cohort_students set removed_at = now() where student_id = $1 and removed_at is null and cohort_id = any($2::uuid[]) and not (cohort_id = any($3::uuid[]))`,
    [personId, scope, want],
  );
  await enrol(db, personId, want);
}

/** Enrols a student in batches: a new row, or a re-enrolment (a removed row starts again now). */
export async function enrol(db: Pick<PoolClient, 'query'>, studentId: string, cohortIds: string[]) {
  if (!cohortIds.length) return 0;
  const { rowCount } = await db.query(
    `insert into public.cohort_students (cohort_id, student_id, enrolled_at) select unnest($2::uuid[]), $1, now()
     on conflict (cohort_id, student_id) do update set enrolled_at = now(), removed_at = null
       where public.cohort_students.removed_at is not null`,
    [studentId, cohortIds],
  );
  return rowCount ?? 0;
}

// ---------------------------------------------------------------------------
// Deactivate / reactivate (never delete)
// ---------------------------------------------------------------------------
peopleRouter.post('/admin/people/:id/deactivate', async (req, res) => {
  const p = await loadPerson(req, String(req.params.id));
  if (p.id === req.user!.id) throw new HttpError(400, "You can't deactivate your own account.");
  if (p.role === 'admin') throw new HttpError(403, 'Admins are managed elsewhere.');
  await pool.query(`update public.profiles set deactivated_at = coalesce(deactivated_at, now()) where id = $1`, [p.id]);
  // The API refuses the account from its next request (profile cache cleared); the ban stops new sign-ins.
  clearProfileCache();
  await supabaseAdmin.auth.admin.updateUserById(p.id, { ban_duration: '876000h' }).catch(() => undefined);
  res.json({ ok: true });
});

peopleRouter.post('/admin/people/:id/reactivate', async (req, res) => {
  const p = await loadPerson(req, String(req.params.id));
  await pool.query(`update public.profiles set deactivated_at = null where id = $1`, [p.id]);
  clearProfileCache();
  await supabaseAdmin.auth.admin.updateUserById(p.id, { ban_duration: 'none' }).catch(() => undefined);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// CSV import: preview (saves nothing), then import (one transaction per row)
// ---------------------------------------------------------------------------
const csvInput = z.object({ csv: z.string().max(2_000_000, 'The file is too large. Split it into smaller files.') });

async function known(req: Request, emails: string[]): Promise<Known> {
  const allowed = await activeBatchIds(req);
  const { rows: batches } = await pool.query<{ id: string; name: string; domain: string }>(`select id, name, domain from public.cohorts where id = any($1::uuid[])`, [[...allowed]]);
  const { rows: people } = await pool.query<{ id: string; email: string; role: string; deactivated: boolean; is_demo: boolean; batch_ids: string[] }>(
    `select p.id, lower(p.email) as email, p.role, (p.deactivated_at is not null) as deactivated, p.is_demo,
            coalesce((select array_agg(cs.cohort_id) from public.cohort_students cs where cs.student_id = p.id and cs.removed_at is null), '{}') as batch_ids
       from public.profiles p where lower(p.email) = any($1)`,
    [emails],
  );
  return {
    batches,
    people: new Map(people.map((p) => [p.email, { id: p.id, role: p.role, deactivated: p.deactivated, visible: !req.user!.is_demo || p.is_demo, batch_ids: p.batch_ids }])),
  };
}

async function checked(req: Request) {
  const { csv } = parse(csvInput, req.body);
  const { rows, error } = readRows(csv);
  if (error) throw new HttpError(400, error, { max_rows: MAX_IMPORT_ROWS });
  return checkRows(rows, await known(req, [...new Set(rows.map((r) => r.email))]));
}

peopleRouter.post('/admin/people/import/preview', async (req, res) => {
  const rows = await checked(req);
  const count = (s: string) => rows.filter((r) => r.status === s).length;
  res.json({ rows, counts: { new: count('new'), add_to_batch: count('add_to_batch'), already_enrolled: count('already_enrolled'), error: count('error') } });
});

peopleRouter.post('/admin/people/import', async (req, res) => {
  const rows = await checked(req);
  const isDemo = req.user!.is_demo;
  const created = new Map<string, string>(); // email -> id (a later row for another batch reuses it)
  const skipped: { line: number; name: string; email: string; batch: string; domain: string; reason: string }[] = [];
  let added = 0;
  let unchanged = 0;
  for (const r of rows) {
    if (r.status === 'error') {
      skipped.push({ ...r, reason: r.label.replace(/^Error: /, '') });
      continue;
    }
    if (r.status === 'already_enrolled') {
      unchanged++;
      continue;
    }
    try {
      const existing = r.person_id ?? created.get(r.email);
      if (existing) {
        await enrol(pool, existing, [r.batch_id!]);
      } else {
        const made = await createPerson({ role: 'student', name: r.name, email: r.email, cohort_ids: [r.batch_id!], domains: [] }, isDemo);
        created.set(r.email, made.id);
      }
      added++;
    } catch (e) {
      // This row is not saved (createPerson removes a half-made login); the rows before it stay saved.
      skipped.push({ ...r, reason: e instanceof HttpError ? e.message : "Couldn't save this row. Try it again." });
    }
  }
  clearProfileCache();
  res.json({ added, unchanged, skipped: skipped.length, skipped_rows: skipped, skipped_csv: skipped.length ? skippedCsv(skipped) : null });
});

// ---------------------------------------------------------------------------
// Student profile (read-only)
// ---------------------------------------------------------------------------
peopleRouter.get('/admin/students/:id', async (req, res) => {
  const p = await loadPerson(req, String(req.params.id));
  if (p.role !== 'student') throw new HttpError(404, 'Student not found.');
  const profile = await studentProfile(p.id, await getVisibleCohortIds(req.user!));
  if (!profile) throw new HttpError(404, 'Student not found.');
  res.json(profile);
});
