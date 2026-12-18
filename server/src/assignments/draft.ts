import { CATEGORIES } from '../lib/categories.js';
import { z } from 'zod';

export const DOMAINS = ['DA', 'DS', 'FSD', 'GenAI', 'Other'] as const;
export const SUBMISSION_TYPES = ['sql', 'excel', 'notebook', 'github', 'dashboard', 'code'] as const;
export type SubmissionType = (typeof SUBMISSION_TYPES)[number];

/**
 * What the AI must return (structured output). Kept free of refinements so it converts to a
 * JSON schema; business rules (marks add up, SQL parts present) live in draftProblems().
 */
export const aiDraftSchema = z.object({
  title: z.string(),
  problem_statement: z.string(),
  /** Type-specific details: dataset + expected metrics, required features, required sheets/visuals. */
  type_notes: z.string(),
  questions: z.array(
    z.object({
      prompt: z.string(),
      /** SQLite SELECT/WITH query for SQL assignments; empty string for other types. */
      reference_query: z.string(),
      order_matters: z.boolean(),
    }),
  ),
  rubric: z.array(
    z.object({
      name: z.string(),
      /** "Full marks when …" */
      description: z.string(),
      max_marks: z.number(),
      levels: z.array(z.object({ label: z.string(), description: z.string(), marks: z.number() })),
      /** Groups criteria across assignments for the weak-areas heatmap. */
      category: z.enum(CATEGORIES),
    }),
  ),
  /** SQLite CREATE TABLE statements (SQL only, else empty). */
  sql_schema: z.string(),
  /** SQLite INSERT statements (SQL only, else empty). */
  sql_seed: z.string(),
});
export type AiDraft = z.infer<typeof aiDraftSchema>;

/** Upload mode ("convert this document"): the same draft plus what the document did or didn't contain. */
export const aiConvertSchema = aiDraftSchema.extend({
  /** false when the document is not an assignment, question paper or task sheet. */
  document_is_assignment: z.boolean(),
  /** true when the rubric / marking scheme came from the document (scaled to the total). */
  rubric_from_document: z.boolean(),
  /** SQL only: true when the schema and sample data came from the document. */
  sample_data_from_document: z.boolean(),
});
export type AiConvert = z.infer<typeof aiConvertSchema>;

/** The editable draft stored in assignments.draft. Lenient so autosave works mid-edit. */
export const draftDocSchema = aiDraftSchema.extend({
  title: z.string().max(200),
  domain: z.enum(DOMAINS),
  submission_type: z.enum(SUBMISSION_TYPES),
  total_marks: z.number().min(0).max(1000),
  questions: z
    .array(z.object({ prompt: z.string().max(4000), reference_query: z.string().max(8000), order_matters: z.boolean() }))
    .max(30),
  rubric: z
    .array(
      z.object({
        name: z.string().max(200),
        description: z.string().max(1000),
        max_marks: z.number().min(0).max(1000),
        levels: z.array(z.object({ label: z.string().max(100), description: z.string().max(500), marks: z.number().min(0) })).max(6),
        category: z.enum(CATEGORIES).optional(),
      }),
    )
    .max(15),
  sql_schema: z.string().max(50_000),
  sql_seed: z.string().max(200_000),
  /** Excel: answers the code looks for in the workbook. Dashboards: KPI values the AI reading is cross-checked with. Optional. */
  value_checks: z
    .array(z.object({ label: z.string().max(120), expected: z.string().max(200), tolerance: z.number().min(0).max(1e9) }))
    .max(20)
    .optional(),
  /** How the draft was made, shown on the editor's left panel. */
  origin: z
    .object({
      source: z.enum(['prompt', 'template', 'upload']),
      prompt: z.string().optional(),
      template_id: z.string().optional(),
      /** Upload only: the original file's name, and what the AI had to add because the document lacked it. */
      file_name: z.string().optional(),
      rubric_ai_suggested: z.boolean().optional(),
      sample_data_ai_generated: z.boolean().optional(),
    })
    .optional(),
});
export type DraftDoc = z.infer<typeof draftDocSchema>;

const round2 = (n: number) => Math.round(n * 100) / 100;
export const rubricTotal = (d: Pick<DraftDoc, 'rubric'>) => round2(d.rubric.reduce((s, c) => s + (c.max_marks || 0), 0));

/**
 * Rules a draft must meet before publish (and an AI draft must meet before we accept it).
 * Returns plain-English problems; empty = OK. Nothing is auto-fixed.
 */
export function draftProblems(d: DraftDoc): string[] {
  const p: string[] = [];
  if (d.title.trim().length < 3) p.push('Add a title (at least 3 characters).');
  if (d.problem_statement.trim().length < 20) p.push('Add a task description (at least 20 characters).');
  if (d.questions.length === 0) p.push('Add at least one question or task.');
  d.questions.forEach((q, i) => {
    if (!q.prompt.trim()) p.push(`Q${i + 1} has no text.`);
  });
  if (d.rubric.length === 0) p.push('Add at least one rubric criterion.');
  d.rubric.forEach((c, i) => {
    const name = c.name.trim() || `Criterion ${i + 1}`;
    if (!c.name.trim()) p.push(`Rubric row ${i + 1} has no name.`);
    if (!(c.max_marks > 0)) p.push(`${name}: marks must be more than 0.`);
    c.levels.forEach((l) => {
      if (l.marks > c.max_marks) p.push(`${name}: level "${l.label}" gives ${l.marks}, more than the ${c.max_marks} available.`);
    });
  });
  if (!(d.total_marks > 0)) p.push('Set the total marks (more than 0).');
  const total = rubricTotal(d);
  if (total !== round2(d.total_marks)) p.push(`Rubric marks add up to ${total}, but the total is ${d.total_marks}.`);
  if (d.submission_type === 'sql') {
    if (!/create\s+table/i.test(d.sql_schema)) p.push('SQL assignments need a schema (CREATE TABLE statements).');
    if (!/insert\s+into/i.test(d.sql_seed)) p.push('SQL assignments need sample data (INSERT statements).');
    d.questions.forEach((q, i) => {
      if (!/^\s*(select|with)\b/i.test(q.reference_query)) p.push(`Q${i + 1} needs a reference query that starts with SELECT or WITH.`);
    });
  }
  if (d.submission_type === 'excel' || d.submission_type === 'dashboard') {
    (d.value_checks ?? []).forEach((v, i) => {
      if (!v.label.trim()) p.push(`Value check ${i + 1} has no label.`);
      if (!v.expected.trim()) p.push(`Value check "${v.label.trim() || i + 1}" has no expected value.`);
    });
  }
  return p;
}
