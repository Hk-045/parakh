import { categoryFor } from '../lib/categories.js';
import type { PoolClient } from 'pg';
import { findTemplate } from '../assignments/templates.js';
import { checkReferenceQueries } from '../assignments/sqlcheck.js';
import type { CohortKey } from './data.js';

/**
 * Published demo assignments made from the templates, so the student pages are never empty and the
 * "Try a sample answer" buttons work. No submissions yet (those come with the full Day 4 seed).
 * Deadlines are relative to the reset time, so they are always in the future.
 */
const DEMO_ASSIGNMENTS: { template: string; faculty: string; cohorts: CohortKey[]; dueInDays: number }[] = [
  { template: 'sql-joins-groupby', faculty: 'faculty.a@parakh.demo', cohorts: ['ioi_da'], dueInDays: 3 },
  { template: 'excel-sales-dashboard', faculty: 'faculty.a@parakh.demo', cohorts: ['ioi_da'], dueInDays: 1 },
  { template: 'dashboard-sales-powerbi', faculty: 'faculty.a@parakh.demo', cohorts: ['ioi_da'], dueInDays: 4 },
  { template: 'notebook-churn', faculty: 'faculty.a@parakh.demo', cohorts: ['ioi_ds'], dueInDays: 5 },
  { template: 'github-fsd-crud', faculty: 'faculty.b@parakh.demo', cohorts: ['skills_fsd'], dueInDays: 6 },
  { template: 'code-llm-summariser', faculty: 'faculty.b@parakh.demo', cohorts: ['skills_genai'], dueInDays: 7 },
];

export async function seedDemoAssignments(db: PoolClient, idByEmail: Map<string, string>, cohortIds: Record<CohortKey, string>) {
  let count = 0;
  for (const d of DEMO_ASSIGNMENTS) {
    const t = findTemplate(d.template)!.draft;
    const sql = t.submission_type === 'sql';
    const deadline = new Date(Date.now() + d.dueInDays * 86_400_000);
    deadline.setUTCHours(18, 29, 0, 0); // 23:59 IST
    const run = sql ? await checkReferenceQueries(t.sql_schema, t.sql_seed, t.questions.map((q) => q.reference_query)) : undefined;
    const { rows } = await db.query<{ id: string }>(
      `insert into public.assignments (created_by, title, problem_statement, domain, submission_type, source, draft, total_marks,
          status, deadline, late_policy, late_penalty_pct_per_day, sql_schema, sql_seed, type_config, published_at, is_demo)
       values ($1, $2, $3, $4, $5, 'template', $6, $7, 'published', $8, 'allow', 10, $9, $10, $11, now() - interval '1 day', true)
       returning id`,
      [
        idByEmail.get(d.faculty), t.title, t.problem_statement, t.domain, t.submission_type,
        { ...t, origin: { source: 'template', template_id: d.template } }, t.total_marks, deadline.toISOString(),
        sql ? t.sql_schema : null, sql ? t.sql_seed : null,
        {
          type_notes: t.type_notes,
          questions: sql ? [] : t.questions.map((q, i) => ({ label: `Q${i + 1}`, prompt: q.prompt })),
          ...(run ? { sql_check: run.check } : {}),
          ...(t.submission_type === 'excel' || t.submission_type === 'dashboard' ? { value_checks: t.value_checks ?? [] } : {}),
        },
      ],
    );
    const id = rows[0].id;
    for (const [i, c] of t.rubric.entries()) {
      await db.query(
        `insert into public.rubric_criteria (assignment_id, name, description, max_marks, levels, position, category) values ($1, $2, $3, $4, $5, $6, $7)`,
        [id, c.name, c.description, c.max_marks, JSON.stringify(c.levels), i, categoryFor(c.name, c.description, c.category)],
      );
    }
    if (sql) {
      for (const [i, q] of t.questions.entries()) {
        const out = run!.outputs[i];
        if (!out.ok) throw new Error(`Template ${d.template} Q${i + 1} reference query fails: ${out.error}`);
        await db.query(
          `insert into public.sql_questions (assignment_id, label, prompt, reference_query, order_matters, position, expected_output)
           values ($1, $2, $3, $4, $5, $6, $7)`,
          [id, `Q${i + 1}`, q.prompt, q.reference_query, q.order_matters, i, JSON.stringify({ columns: out.columns, rows: out.rows, row_count: out.rowCount })],
        );
      }
    }
    for (const key of d.cohorts) {
      await db.query(`insert into public.assignment_cohorts (assignment_id, cohort_id) values ($1, $2)`, [id, cohortIds[key]]);
    }
    count++;
  }
  return count;
}
