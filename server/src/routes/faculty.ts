import { Router, type Request } from 'express';
import { z } from 'zod';
import { pool } from '../lib/db.js';
import { HttpError, requireAuth, requireRole } from '../middleware/auth.js';
import { getVisibleCohortIds } from '../middleware/roles.js';
import { DOMAINS, SUBMISSION_TYPES, draftDocSchema, draftProblems, rubricTotal, type DraftDoc } from '../assignments/draft.js';
import { TEMPLATES, findTemplate } from '../assignments/templates.js';
import { generateDraft } from '../assignments/generate.js';
import { checkReferenceQueries, type SqlCheck } from '../assignments/sqlcheck.js';

export const facultyRouter = Router();
facultyRouter.use('/faculty', requireAuth, requireRole('faculty'));

/** Validate or throw a readable 400. withPath prefixes the field (useful for the big draft object). */
function parse<T extends z.ZodType>(schema: T, data: unknown, withPath = false): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const issue = r.error.issues[0];
    const where = withPath && issue.path.length ? `${issue.path.join('.')}: ` : '';
    throw new HttpError(400, `${where}${issue.message}`);
  }
  return r.data;
}

const generateInput = z.object({
  prompt: z.string().trim().min(15, 'Describe the assignment in at least 15 characters.').max(3000, 'Keep the description under 3,000 characters.'),
  submission_type: z.enum(SUBMISSION_TYPES),
  total_marks: z.number().int('Total marks must be a whole number.').min(1).max(200, 'Total marks can be at most 200.'),
  domain: z.enum(DOMAINS),
});

const createInput = z.discriminatedUnion('source', [
  generateInput.extend({ source: z.literal('prompt') }),
  z.object({ source: z.literal('template'), template_id: z.string() }),
]);

const LATE_POLICIES = {
  none: { late_policy: 'allow', pct: 0 },
  penalty: { late_policy: 'allow', pct: 10 },
  hard: { late_policy: 'hard', pct: 0 },
} as const;

const publishInput = z.object({
  cohort_ids: z.array(z.string().uuid()).min(1, 'Pick at least one cohort.'),
  deadline: z.string().datetime({ offset: true, message: 'Pick a deadline.' }),
  late_policy: z.enum(['none', 'penalty', 'hard']),
});

const isUuid = (id: string) => z.string().uuid().safeParse(id).success;

/** The caller's own assignment (any status). Co-faculty can read but not change. */
async function loadOwn(req: Request, id: string) {
  if (!isUuid(id)) throw new HttpError(404, 'Assignment not found.');
  const { rows } = await pool.query(`select * from public.assignments where id = $1 and created_by = $2`, [id, req.user!.id]);
  if (rows.length === 0) throw new HttpError(404, 'Assignment not found. It may have been removed by a demo reset.');
  return rows[0];
}

/** Self-check for SQL drafts: run every reference query on the sample database. */
async function sqlCheckFor(draft: DraftDoc): Promise<SqlCheck | undefined> {
  if (draft.submission_type !== 'sql') return undefined;
  const { check } = await checkReferenceQueries(draft.sql_schema, draft.sql_seed, draft.questions.map((q) => q.reference_query));
  return check;
}

async function insertDraft(req: Request, draft: DraftDoc, source: 'prompt' | 'template', aiMeta?: unknown) {
  const sqlCheck = await sqlCheckFor(draft);
  const { rows } = await pool.query(
    `insert into public.assignments
       (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks, type_config, is_demo)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
    [
      req.user!.id,
      draft.title || 'Untitled assignment',
      draft.problem_statement,
      draft.domain,
      draft.submission_type,
      source,
      draft,
      draft.total_marks,
      { ...(aiMeta ? { ai: aiMeta } : {}), ...(sqlCheck ? { sql_check: sqlCheck } : {}) },
      req.user!.is_demo,
    ],
  );
  return rows[0].id as string;
}

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------
facultyRouter.get('/faculty/templates', (_req, res) => {
  res.json(
    TEMPLATES.map((t) => ({
      id: t.id,
      name: t.name,
      summary: t.summary,
      domain: t.draft.domain,
      submission_type: t.draft.submission_type,
      total_marks: t.draft.total_marks,
    })),
  );
});

/** My cohorts with student ids, so the publish button can count distinct students. */
facultyRouter.get('/faculty/cohorts', async (req, res) => {
  const ids = await getVisibleCohortIds(req.user!);
  const { rows } = await pool.query(
    `select c.id, c.name, c.domain,
            coalesce(array_agg(s.student_id) filter (where s.student_id is not null), '{}') as student_ids
       from public.cohorts c left join public.cohort_students s on s.cohort_id = c.id
      where c.id = any($1)
      group by c.id order by c.start_date nulls last, c.name`,
    [ids],
  );
  res.json(rows);
});

// ---------------------------------------------------------------------------
// Assignments
// ---------------------------------------------------------------------------
facultyRouter.get('/faculty/assignments', async (req, res) => {
  const cohortIds = await getVisibleCohortIds(req.user!);
  const { rows } = await pool.query(
    `select a.id, a.title, a.domain, a.submission_type, a.status, a.deadline, a.published_at, a.updated_at,
            a.total_marks::float as total_marks, a.late_policy, a.late_penalty_pct_per_day::float as late_penalty_pct_per_day,
            (a.created_by = $1) as mine,
            coalesce((select json_agg(json_build_object('id', c.id, 'name', c.name) order by c.name)
                        from public.assignment_cohorts ac join public.cohorts c on c.id = ac.cohort_id
                       where ac.assignment_id = a.id), '[]') as cohorts,
            (select count(distinct cs.student_id) from public.assignment_cohorts ac
               join public.cohort_students cs on cs.cohort_id = ac.cohort_id
              where ac.assignment_id = a.id)::int as students,
            (select count(*) from public.submissions s where s.assignment_id = a.id and s.is_latest)::int as submitted
       from public.assignments a
      where a.created_by = $1
         or (a.status = 'published' and exists (select 1 from public.assignment_cohorts ac
                                                where ac.assignment_id = a.id and ac.cohort_id = any($2)))
      order by (a.status = 'draft') desc, a.deadline asc nulls last, a.updated_at desc`,
    [req.user!.id, cohortIds],
  );
  res.json(rows);
});

/** Create a draft from a prompt (AI) or a template. */
facultyRouter.post('/faculty/assignments/drafts', async (req, res) => {
  const body = parse(createInput, req.body);
  if (body.source === 'template') {
    const t = findTemplate(body.template_id);
    if (!t) throw new HttpError(400, 'That template does not exist.');
    const draft: DraftDoc = { ...structuredClone(t.draft), origin: { source: 'template', template_id: t.id } };
    const id = await insertDraft(req, draft, 'template');
    return res.status(201).json({ id });
  }
  const { draft, meta } = await generateDraft(body);
  const id = await insertDraft(req, draft, 'prompt', meta);
  res.status(201).json({ id, ai: meta });
});

facultyRouter.get('/faculty/assignments/:id', async (req, res) => {
  const id = req.params.id;
  if (!isUuid(id)) throw new HttpError(404, 'Assignment not found.');
  const cohortIds = await getVisibleCohortIds(req.user!);
  const { rows } = await pool.query(
    `select a.id, a.status, a.draft, a.updated_at, a.published_at, a.deadline, a.late_policy,
            a.late_penalty_pct_per_day::float as late_penalty_pct_per_day, a.type_config, (a.created_by = $2) as mine,
            coalesce((select array_agg(ac.cohort_id) from public.assignment_cohorts ac where ac.assignment_id = a.id), '{}') as cohort_ids
       from public.assignments a
      where a.id = $1
        and (a.created_by = $2 or (a.status = 'published' and exists (
              select 1 from public.assignment_cohorts ac where ac.assignment_id = a.id and ac.cohort_id = any($3))))`,
    [id, req.user!.id, cohortIds],
  );
  if (rows.length === 0) throw new HttpError(404, 'Assignment not found. It may have been removed by a demo reset.');
  const a = rows[0];
  res.json({
    ...a,
    ai: a.type_config?.ai ?? null,
    sql_check: a.type_config?.sql_check ?? null,
    problems: a.draft ? draftProblems(a.draft) : [],
  });
});

/** Autosave. Lenient: the draft may be mid-edit; publish runs the strict checks. */
facultyRouter.put('/faculty/assignments/:id/draft', async (req, res) => {
  const a = await loadOwn(req, req.params.id);
  if (a.status !== 'draft') throw new HttpError(409, 'This assignment is published, so it can no longer be edited.');
  const draft = parse(draftDocSchema, req.body, true);
  draft.origin = a.draft?.origin; // origin is set by the server only
  const { rows } = await pool.query(
    `update public.assignments
        set draft = $2, title = $3, problem_statement = $4, domain = $5, submission_type = $6, total_marks = $7, updated_at = now()
      where id = $1 and status = 'draft' returning updated_at`,
    [a.id, draft, draft.title.trim() || 'Untitled assignment', draft.problem_statement, draft.domain, draft.submission_type, draft.total_marks],
  );
  if (rows.length === 0) throw new HttpError(409, 'This assignment is published, so it can no longer be edited.');
  res.json({ updated_at: rows[0].updated_at, problems: draftProblems(draft), rubric_total: rubricTotal(draft) });
});

/** Replace the draft with a new AI draft. */
facultyRouter.post('/faculty/assignments/:id/regenerate', async (req, res) => {
  const a = await loadOwn(req, req.params.id);
  if (a.status !== 'draft') throw new HttpError(409, 'This assignment is published, so it can no longer be edited.');
  const body = parse(generateInput, req.body);
  const { draft, meta } = await generateDraft(body);
  const sqlCheck = await sqlCheckFor(draft);
  await pool.query(
    `update public.assignments
        set draft = $2, title = $3, problem_statement = $4, domain = $5, submission_type = $6, total_marks = $7,
            source = 'prompt', type_config = $8, updated_at = now()
      where id = $1 and status = 'draft'`,
    [a.id, draft, draft.title, draft.problem_statement, draft.domain, draft.submission_type, draft.total_marks, { ai: meta, ...(sqlCheck ? { sql_check: sqlCheck } : {}) }],
  );
  res.json({ draft, ai: meta, sql_check: sqlCheck ?? null });
});

/** "Check queries": run every reference query of the saved draft on its sample database. */
facultyRouter.post('/faculty/assignments/:id/check-sql', async (req, res) => {
  const a = await loadOwn(req, req.params.id);
  if (a.status !== 'draft') throw new HttpError(409, 'This assignment is published, so it can no longer be edited.');
  const draft = parse(draftDocSchema, a.draft, true);
  if (draft.submission_type !== 'sql') throw new HttpError(400, 'Only SQL assignments have reference queries to check.');
  const check = (await sqlCheckFor(draft))!;
  await pool.query(
    `update public.assignments set type_config = coalesce(type_config, '{}'::jsonb) || jsonb_build_object('sql_check', $2::jsonb) where id = $1`,
    [a.id, JSON.stringify(check)],
  );
  res.json(check);
});

facultyRouter.delete('/faculty/assignments/:id', async (req, res) => {
  const a = await loadOwn(req, req.params.id);
  if (a.status !== 'draft') throw new HttpError(409, 'Published assignments cannot be deleted.');
  await pool.query(`delete from public.assignments where id = $1 and status = 'draft'`, [a.id]);
  res.status(204).end();
});

/** Strict checks, then write the rubric/questions/cohorts rows and mark it published. */
facultyRouter.post('/faculty/assignments/:id/publish', async (req, res) => {
  const a = await loadOwn(req, req.params.id);
  if (a.status !== 'draft') throw new HttpError(409, 'This assignment is already published.');
  const body = parse(publishInput, req.body);

  const draftParsed = draftDocSchema.safeParse(a.draft);
  if (!draftParsed.success) throw new HttpError(400, 'The draft is incomplete. Open it again and fill in every field.');
  const draft = draftParsed.data;
  const problems = draftProblems(draft);
  if (problems.length) throw new HttpError(400, `Fix these before publishing: ${problems.join(' ')}`);

  // Server-side scope check: only cohorts this faculty member teaches.
  const mine = new Set(await getVisibleCohortIds(req.user!));
  const cohortIds = [...new Set(body.cohort_ids)];
  if (cohortIds.some((c) => !mine.has(c))) throw new HttpError(403, 'You can only publish to cohorts you teach.');

  // SQL: run every reference query again; any failure blocks publishing. Outputs become the expected answers.
  let sqlRun: Awaited<ReturnType<typeof checkReferenceQueries>> | undefined;
  if (draft.submission_type === 'sql') {
    sqlRun = await checkReferenceQueries(draft.sql_schema, draft.sql_seed, draft.questions.map((q) => q.reference_query));
    const failed = sqlRun.check.results.findIndex((r) => r.status === 'error');
    if (failed !== -1) {
      throw new HttpError(400, `Q${failed + 1}'s reference query fails: ${sqlRun.check.results[failed].message} Fix it, then publish.`);
    }
  }

  const deadline = new Date(body.deadline);
  if (deadline.getTime() < Date.now() + 5 * 60_000) throw new HttpError(400, 'Pick a deadline at least a few minutes in the future.');
  const late = LATE_POLICIES[body.late_policy];

  const db = await pool.connect();
  try {
    await db.query('begin');
    const upd = await db.query(
      `update public.assignments
          set title = $2, problem_statement = $3, domain = $4, submission_type = $5, total_marks = $6,
              sql_schema = $7, sql_seed = $8, deadline = $9, late_policy = $10, late_penalty_pct_per_day = $11,
              type_config = coalesce(type_config, '{}'::jsonb) || $12::jsonb,
              status = 'published', published_at = now(), updated_at = now()
        where id = $1 and status = 'draft'`,
      [
        a.id,
        draft.title.trim(),
        draft.problem_statement.trim(),
        draft.domain,
        draft.submission_type,
        draft.total_marks,
        draft.submission_type === 'sql' ? draft.sql_schema : null,
        draft.submission_type === 'sql' ? draft.sql_seed : null,
        deadline.toISOString(),
        late.late_policy,
        late.pct,
        JSON.stringify({
          ...(sqlRun ? { sql_check: sqlRun.check } : {}),
          type_notes: draft.type_notes,
          // Non-SQL tasks live here; SQL questions go to sql_questions.
          questions: draft.submission_type === 'sql' ? [] : draft.questions.map((q, i) => ({ label: `Q${i + 1}`, prompt: q.prompt })),
        }),
      ],
    );
    if (upd.rowCount === 0) throw new HttpError(409, 'This assignment is already published.');

    for (const [i, c] of draft.rubric.entries()) {
      await db.query(
        `insert into public.rubric_criteria (assignment_id, name, description, max_marks, levels, position) values ($1, $2, $3, $4, $5, $6)`,
        [a.id, c.name.trim(), c.description.trim(), c.max_marks, JSON.stringify(c.levels), i],
      );
    }
    if (draft.submission_type === 'sql') {
      for (const [i, q] of draft.questions.entries()) {
        await db.query(
          `insert into public.sql_questions (assignment_id, label, prompt, reference_query, order_matters, position, expected_output)
           values ($1, $2, $3, $4, $5, $6, $7)`,
          [a.id, `Q${i + 1}`, q.prompt.trim(), q.reference_query.trim(), q.order_matters, i, JSON.stringify(expectedOutput(sqlRun!.outputs[i]))],
        );
      }
    }
    await db.query(`insert into public.assignment_cohorts (assignment_id, cohort_id) select $1, unnest($2::uuid[])`, [a.id, cohortIds]);
    const { rows: students } = await db.query(
      `select distinct student_id from public.cohort_students where cohort_id = any($1)`,
      [cohortIds],
    );
    await db.query(
      `insert into public.notifications (user_id, type, title, link)
       select unnest($1::uuid[]), 'assignment_published', $2, $3`,
      [students.map((s) => s.student_id), `New assignment: ${draft.title.trim()}`, `/student/assignments/${a.id}`],
    );
    await db.query('commit');
    res.json({ id: a.id, students: students.length });
  } catch (e) {
    await db.query('rollback');
    throw e;
  } finally {
    db.release();
  }
});

function expectedOutput(r: Awaited<ReturnType<typeof checkReferenceQueries>>['outputs'][number]) {
  if (!r.ok) throw new HttpError(400, 'A reference query failed while publishing. Check the queries again.');
  return { columns: r.columns, rows: r.rows, row_count: r.rowCount };
}
