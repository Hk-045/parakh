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
import { SUBMISSION_BUCKET, listUnder, removeFrom, removeSources } from '../lib/storage.js';
import { DEMO_FILES_PREFIX, positiveOnlyProblems, seedDemoStory, uploadFixtureFiles, type StorySummary } from './replay.js';
import { demoHeadNotifications } from './notices.js';
import { ALL_SEED_USERS, COHORTS, type CohortKey, type SeedUser } from './data.js';

export interface ResetSummary {
  usersCreated: number;
  usersReused: number;
  extraDemoUsersRemoved: number;
  cohorts: number;
  /** Demo students (login and non-login) after the reset. */
  students: number;
  memberships: number;
  assignments: number;
  story: StorySummary;
  files: number;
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

  // Uploaded source files and dataset files of demo assignments (removed from Storage after the database reset).
  // Collected first, because deleting extra demo users below cascades to their assignments.
  const { rows: demoFiles } = await pool.query<{ path: string }>(
    `select p as path from public.assignments a
       cross join lateral (values (a.type_config->'source_file'->>'path'), (a.draft->'dataset'->>'path')) v(p)
      where (a.is_demo = true or a.created_by in (select id from public.profiles where is_demo = true))
        and p is not null`,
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

  // Files the replayed submissions point to (demo/fixtures/...), uploaded before the database changes.
  const fixturePaths = await uploadFixtureFiles();

  // 4. Database: wipe demo-owned data and re-insert profiles, cohorts and memberships in one transaction.
  const client = await pool.connect();
  let memberships = 0;
  let assignments = 0;
  let story: StorySummary | undefined;
  try {
    await client.query('begin');
    // Demo data is never test data, even when a test run triggers the reset (see lib/testData.ts).
    await client.query(`select set_config('app.is_test', 'off', true)`);

    // Test leftovers (rows a test run made and could not clean up) go too; cascades take their submissions.
    await client.query(`delete from public.assignments where is_test`);
    await client.query(`delete from public.cohorts where is_test`);
    await client.query(`delete from public.notifications where is_test`);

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
    await client.query(
      `insert into public.profiles (id, name, email, role, head_scope, head_domain, is_demo, demo_login, domains, deactivated_at)
       select x.id, x.name, x.email, x.role, x.head_scope, x.head_domain, true, x.demo_login, x.domains, null
         from jsonb_to_recordset($1::jsonb) as x(id uuid, name text, email text, role text, head_scope text, head_domain text, demo_login boolean, domains text[])
       on conflict (id) do update
         set name = excluded.name, email = excluded.email, role = excluded.role,
             head_scope = excluded.head_scope, head_domain = excluded.head_domain, is_demo = true,
             demo_login = excluded.demo_login, domains = excluded.domains, deactivated_at = null
       where public.profiles.is_demo = true`,
      [JSON.stringify(ALL_SEED_USERS.map((u) => ({
        id: idByEmail.get(u.email.toLowerCase()), name: u.name, email: u.email.toLowerCase(), role: u.role,
        head_scope: u.head_scope ?? null, head_domain: u.head_domain ?? null, demo_login: u.canLogin,
        // Round 10: faculty domains (People → Faculty) from the batches they teach.
        domains: u.role === 'faculty' ? [...new Set(u.cohorts.map((k) => COHORTS[k].domain))] : [],
      })))],
    );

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

    // Memberships (many-to-many)
    const pairs = (role: 'faculty' | 'student') =>
      ALL_SEED_USERS.filter((u) => (role === 'faculty' ? u.role === 'faculty' : u.role === 'student')).flatMap((u) =>
        u.cohorts.map((k) => ({
          cohort_id: cohortIds[k],
          person_id: idByEmail.get(u.email.toLowerCase()),
          // Round 10: when they joined (eligibility = enrolled at the deadline): the batch start, or joinedDaysAgo.
          enrolled_at: u.joinedDaysAgo !== undefined
            ? new Date(started - u.joinedDaysAgo * 86_400_000).toISOString()
            : new Date(`${COHORTS[k].start_date}T00:00:00+05:30`).toISOString(),
        })),
      );
    const fac = pairs('faculty');
    const stu = pairs('student');
    await client.query(
      `insert into public.cohort_faculty (cohort_id, faculty_id) select x.cohort_id, x.person_id from jsonb_to_recordset($1::jsonb) as x(cohort_id uuid, person_id uuid) on conflict do nothing`,
      [JSON.stringify(fac)],
    );
    await client.query(
      `insert into public.cohort_students (cohort_id, student_id, enrolled_at)
       select x.cohort_id, x.person_id, least(x.enrolled_at, now()) from jsonb_to_recordset($1::jsonb) as x(cohort_id uuid, person_id uuid, enrolled_at timestamptz)
       on conflict do nothing`,
      [JSON.stringify(stu)],
    );
    memberships = fac.length + stu.length;

    // Assignments, submissions (replayed from recorded pipeline runs), reviews, releases, concerns, notifications.
    story = await seedDemoStory(client, { now: new Date(started), users: ALL_SEED_USERS, idByEmail, cohortIds });
    assignments = story.assignments;

    // Real colleagues' names only in positive roles (CLAUDE.md §11). Any problem rolls the whole reset back.
    const problems = await positiveOnlyProblems(client, new Date(started));
    if (problems.length) throw new Error(`Seed stopped: POSITIVE_ONLY_NAMES rule broken: ${problems.join('; ')}`);

    await client.query('commit');
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
  await removeSources(demoFiles.map((f) => f.path));
  // Files of demo submissions made while exploring (the replayed ones live under demo/ and were just refreshed),
  // plus anything under demo/ that the current fixtures no longer use.
  const keep = new Set(fixturePaths);
  const stale = (await listUnder(SUBMISSION_BUCKET, DEMO_FILES_PREFIX)).filter((p) => !keep.has(p));
  await removeFrom(SUBMISSION_BUCKET, [...demoSubmissionFiles.map((f) => f.path).filter((p) => !p.startsWith('demo/')), ...stale]);

  // Head and admin notices, computed by the same analytics the dashboards use (after commit, so they see the data).
  await demoHeadNotifications(idByEmail);

  return {
    usersCreated,
    usersReused,
    extraDemoUsersRemoved: extraDemo.length,
    cohorts: Object.keys(COHORTS).length,
    students: ALL_SEED_USERS.filter((u) => u.role === 'student').length,
    memberships,
    assignments,
    story: story!,
    files: fixturePaths.length,
    ms: Date.now() - started,
  };
}
