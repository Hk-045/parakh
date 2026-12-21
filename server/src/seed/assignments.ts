import { categoryFor } from '../lib/categories.js';
import type { PoolClient } from 'pg';
import { findTemplate } from '../assignments/templates.js';
import { checkReferenceQueries } from '../assignments/sqlcheck.js';

type Db = Pick<PoolClient, 'query'>;

export interface InsertedAssignment {
  id: string;
  /** rubric_criteria ids in rubric order */
  criteria: string[];
  /** sql_questions ids in question order (SQL only) */
  questions: string[];
  total_marks: number;
}

export interface AssignmentSpec {
  template: string;
  createdBy: string;
  cohortIds: string[];
  publishedAt: Date;
  deadline: Date;
  title?: string;
  latePolicy?: 'allow' | 'hard';
  latePenaltyPctPerDay?: number;
  concernWindowDays?: number;
  /** Round 12C: answer key & marking guide (grader notes) for this seeded assignment; the template's own by default */
  graderNotes?: string;
}

/** 23:59 IST on the day `days` from `from` (negative = in the past). */
export function dayAt2359Ist(days: number, from = new Date()): Date {
  const d = new Date(from.getTime() + days * 86_400_000);
  d.setUTCHours(18, 29, 0, 0);
  return d;
}

/**
 * A published assignment made from a template, exactly as the faculty "Publish" button stores it
 * (rubric with categories, SQL questions with their verified expected output, value checks).
 */
export async function insertTemplateAssignment(db: Db, spec: AssignmentSpec): Promise<InsertedAssignment> {
  const t = findTemplate(spec.template)?.draft;
  if (!t) throw new Error(`Unknown template ${spec.template}`);
  const sql = t.submission_type === 'sql';
  const run = sql ? await checkReferenceQueries(t.sql_schema, t.sql_seed, t.questions.map((q) => q.reference_query)) : undefined;
  const { rows } = await db.query<{ id: string }>(
    `insert into public.assignments (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks,
        status, deadline, late_policy, late_penalty_pct_per_day, concern_window_days, sql_schema, sql_seed, type_config, created_at, published_at, is_demo, grader_notes)
     values ($1, $2, $3, $4, $5, 'template', $6, $7, 'published', $8, $9, $10, $11, $12, $13, $14, $15, $15, true, $16)
     returning id`,
    [
      spec.createdBy, spec.title ?? t.title, t.problem_statement, t.domain, t.submission_type,
      { ...t, title: spec.title ?? t.title, grader_notes: spec.graderNotes ?? t.grader_notes, origin: { source: 'template', template_id: spec.template } }, t.total_marks,
      spec.deadline.toISOString(), spec.latePolicy ?? 'allow', spec.latePenaltyPctPerDay ?? 10, spec.concernWindowDays ?? 7,
      sql ? t.sql_schema : null, sql ? t.sql_seed : null,
      {
        type_notes: t.type_notes,
        questions: sql ? [] : t.questions.map((q, i) => ({ label: `Q${i + 1}`, prompt: q.prompt })),
        ...(run ? { sql_check: run.check } : {}),
        ...(t.submission_type === 'excel' || t.submission_type === 'dashboard' ? { value_checks: t.value_checks ?? [] } : {}),
      },
      spec.publishedAt.toISOString(),
      spec.graderNotes ?? t.grader_notes ?? '',
    ],
  );
  const id = rows[0].id;
  const criteria: string[] = [];
  for (const [i, c] of t.rubric.entries()) {
    const r = await db.query<{ id: string }>(
      `insert into public.rubric_criteria (assignment_id, name, description, max_marks, levels, position, category) values ($1, $2, $3, $4, $5, $6, $7) returning id`,
      [id, c.name, c.description, c.max_marks, JSON.stringify(c.levels), i, categoryFor(c.name, c.description, c.category)],
    );
    criteria.push(r.rows[0].id);
  }
  const questions: string[] = [];
  if (sql) {
    for (const [i, q] of t.questions.entries()) {
      const out = run!.outputs[i];
      if (!out.ok) throw new Error(`Template ${spec.template} Q${i + 1} reference query fails: ${out.error}`);
      const r = await db.query<{ id: string }>(
        `insert into public.sql_questions (assignment_id, label, prompt, reference_query, order_matters, position, expected_output)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [id, `Q${i + 1}`, q.prompt, q.reference_query, q.order_matters, i, JSON.stringify({ columns: out.columns, rows: out.rows, row_count: out.rowCount })],
      );
      questions.push(r.rows[0].id);
    }
  }
  for (const cohortId of spec.cohortIds) {
    await db.query(`insert into public.assignment_cohorts (assignment_id, cohort_id) values ($1, $2)`, [id, cohortId]);
  }
  return { id, criteria, questions, total_marks: t.total_marks };
}
