// Demo data reset. Used by `npm run seed -w server` and (step 7) the admin "Reset demo data" button.
//
// Safety rules (CLAUDE.md §16):
// - "Demo" means: a profile with is_demo = true, a cohort/assignment with is_demo = true, or a row
//   created by / belonging to a demo profile. Everything else is real and is never deleted or changed.
// - If a seed email already belongs to a NON-demo profile, the reset stops before changing anything.
// - Auth users are deleted only when their profile has is_demo = true.
import { randomBytes } from 'node:crypto';
import { env } from '../env.js';
import { pool } from '../lib/db.js';
import { supabaseAdmin } from '../lib/supabase.js';
import { SUBMISSION_BUCKET, removeFrom, removeSources } from '../lib/storage.js';
import { seedDemoAssignments } from './assignments.js';
import { ALL_SEED_USERS, COHORTS, type CohortKey, type SeedUser } from './data.js';

export interface ResetSummary {
  usersCreated: number;
  usersReused: number;
  extraDemoUsersRemoved: number;
  cohorts: number;
  memberships: number;
  assignments: number;
  ms: number;
}

type AuthUser = { id: string; email?: string };

async function listAllAuthUsers(): Promise<AuthUser[]> {
  const users: AuthUser[] = [];
  for (let page = 1; ; page++) {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(`Could not list auth users: ${error.message}`);
    users.push(...data.users.map((u) => ({ id: u.id, email: u.email })));
    if (data.users.length < 1000) return users;
  }
}

/** Runs fn over items with at most `limit` running at once. */
async function inBatches<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += limit) {
    await Promise.all(items.slice(i, i + limit).map(fn));
  }
}

export async function resetDemoData(): Promise<ResetSummary> {
  const started = Date.now();
  const seedEmails = new Set(ALL_SEED_USERS.map((u) => u.email.toLowerCase()));

  // 1. Guard: no seed email may belong to a real (non-demo) profile.
  const { rows: clashes } = await pool.query<{ email: string }>(
    `select email from public.profiles where is_demo = false and lower(email) = any($1)`,
    [[...seedEmails]],
  );
  if (clashes.length > 0) {
    throw new Error(`Reset stopped: these demo emails belong to real users: ${clashes.map((c) => c.email).join(', ')}`);
  }

  // Uploaded source files of demo assignments (removed from Storage after the database reset).
  // Collected first, because deleting extra demo users below cascades to their assignments.
  const { rows: demoFiles } = await pool.query<{ path: string }>(
    `select type_config->'source_file'->>'path' as path from public.assignments
      where (is_demo = true or created_by in (select id from public.profiles where is_demo = true))
        and type_config->'source_file'->>'path' is not null`,
  );

  // Submitted files of demo students, or on demo assignments (both are wiped below).
  // Includes the dashboard page pictures made at ingest (evidence_bundles.bundle.page_images).
  const { rows: demoSubmissionFiles } = await pool.query<{ path: string }>(
    `with demo_subs as (
       select s.id, s.file_paths from public.submissions s
        where s.student_id in (select id from public.profiles where is_demo = true)
           or s.assignment_id in (select id from public.assignments
                                   where is_demo = true or created_by in (select id from public.profiles where is_demo = true)))
     select f->>'path' as path from demo_subs d cross join lateral jsonb_array_elements(d.file_paths) f
     union all
     select p->>'path' from demo_subs d join public.evidence_bundles b on b.submission_id = d.id
       cross join lateral jsonb_array_elements(coalesce(b.bundle->'page_images', '[]'::jsonb)) p`,
  );

  // 2. Remove demo auth users that are NOT part of the seed (e.g. created by the demo admin while exploring).
  //    Only profiles with is_demo = true are candidates. Deleting the auth user cascades to the profile.
  const { rows: extraDemo } = await pool.query<{ id: string }>(
    `select id from public.profiles where is_demo = true and not (lower(email) = any($1))`,
    [[...seedEmails]],
  );
  await inBatches(extraDemo, 8, async ({ id }) => {
    const { error } = await supabaseAdmin.auth.admin.deleteUser(id);
    if (error) throw new Error(`Could not delete extra demo user ${id}: ${error.message}`);
  });

  // 3. Make sure every seed user exists in Supabase Auth with the right password.
  const authByEmail = new Map((await listAllAuthUsers()).map((u) => [u.email?.toLowerCase(), u.id]));
  const idByEmail = new Map<string, string>();
  let usersCreated = 0;
  let usersReused = 0;

  await inBatches(ALL_SEED_USERS, 8, async (u: SeedUser) => {
    const email = u.email.toLowerCase();
    // Non-login users get a random password nobody knows.
    const password = u.canLogin ? env.DEMO_PASSWORD : randomBytes(24).toString('base64url');
    const existingId = authByEmail.get(email);
    if (existingId) {
      if (u.canLogin) {
        // Restore the demo password (and display name) in case someone changed it.
        const { error } = await supabaseAdmin.auth.admin.updateUserById(existingId, { password, user_metadata: { name: u.name, is_demo: true } });
        if (error) throw new Error(`Could not reset password for ${email}: ${error.message}`);
      }
      idByEmail.set(email, existingId);
      usersReused++;
    } else {
      const { data, error } = await supabaseAdmin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { name: u.name, is_demo: true },
      });
      if (error || !data.user) throw new Error(`Could not create ${email}: ${error?.message}`);
      idByEmail.set(email, data.user.id);
      usersCreated++;
    }
  });

  // 4. Database: wipe demo-owned data and re-insert profiles, cohorts and memberships in one transaction.
  const client = await pool.connect();
  let memberships = 0;
  let assignments = 0;
  try {
    await client.query('begin');

    // Data created by demo accounts, or marked demo. Cascades remove dependent rows
    // (memberships, assignment links, rubric, submissions -> evaluations -> events/overrides/concerns, jobs).
    await client.query(`
      delete from public.assignments
       where is_demo = true
          or created_by in (select id from public.profiles where is_demo = true)`);
    await client.query(`delete from public.cohorts where is_demo = true`);
    await client.query(`
      delete from public.submissions
       where student_id in (select id from public.profiles where is_demo = true)`);
    await client.query(`
      delete from public.notifications
       where user_id in (select id from public.profiles where is_demo = true)`);

    // Profiles: insert or restore each seed user (only ever touches rows we just confirmed are demo).
    for (const u of ALL_SEED_USERS) {
      const id = idByEmail.get(u.email.toLowerCase())!;
      await client.query(
        `insert into public.profiles (id, name, email, role, head_scope, head_domain, is_demo)
         values ($1, $2, $3, $4, $5, $6, true)
         on conflict (id) do update
           set name = excluded.name, email = excluded.email, role = excluded.role,
               head_scope = excluded.head_scope, head_domain = excluded.head_domain, is_demo = true
         where public.profiles.is_demo = true`,
        [id, u.name, u.email.toLowerCase(), u.role, u.head_scope ?? null, u.head_domain ?? null],
      );
    }

    // Cohorts
    const cohortIds = {} as Record<CohortKey, string>;
    for (const [key, c] of Object.entries(COHORTS) as [CohortKey, (typeof COHORTS)[CohortKey]][]) {
      const { rows } = await client.query<{ id: string }>(
        `insert into public.cohorts (name, domain, program, start_date, is_demo)
         values ($1, $2, $3, $4, true) returning id`,
        [c.name, c.domain, c.program, c.start_date],
      );
      cohortIds[key] = rows[0].id;
    }

    // Memberships
    for (const u of ALL_SEED_USERS) {
      const id = idByEmail.get(u.email.toLowerCase())!;
      for (const key of u.cohorts) {
        const table = u.role === 'faculty' ? 'cohort_faculty' : 'cohort_students';
        const col = u.role === 'faculty' ? 'faculty_id' : 'student_id';
        await client.query(`insert into public.${table} (cohort_id, ${col}) values ($1, $2) on conflict do nothing`, [
          cohortIds[key],
          id,
        ]);
        memberships++;
      }
    }

    // Published demo assignments (from templates), so student pages have work to show.
    assignments = await seedDemoAssignments(client, idByEmail, cohortIds);

    await client.query('commit');
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
  await removeSources(demoFiles.map((f) => f.path));
  await removeFrom(SUBMISSION_BUCKET, demoSubmissionFiles.map((f) => f.path));

  return {
    usersCreated,
    usersReused,
    extraDemoUsersRemoved: extraDemo.length,
    cohorts: Object.keys(COHORTS).length,
    memberships,
    assignments,
    ms: Date.now() - started,
  };
}
