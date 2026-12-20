import { CATEGORIES } from '../lib/categories.js';
import { z } from 'zod';
import { aiDatasetSchema, datasetMetaSchema } from './dataset.js';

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
  /** Faculty and the evaluator only, never students: expected approach, required clauses or functions, edge cases in the data. */
  grader_notes: z.string(),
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
  /** Excel, dashboard and notebook: the dataset rows and what to check in them (code builds the file and the values). */
  dataset: aiDatasetSchema,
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
  /** Round 3 P0: the total marks the document itself states (null when it states none). */
  document_total_marks: z.number().nullable(),
  /** Round 3 P0: the marks per criterion as the document writes them (empty when it gives none). */
  document_marks: z.array(z.object({ name: z.string().max(120), marks: z.number() })).max(20),
});
export type AiConvert = z.infer<typeof aiConvertSchema>;

/**
 * Round 8: the most questions a draft may have. One number for the generator, autosave, the editor's checks and
 * publish. It was 30 while the generator had no limit, so a 35-question paper converted fine and then could never
 * be published. Real question papers run past 30, so the limit is now 60.
 */
export const MAX_QUESTIONS = 60;
export const MAX_CRITERIA = 15;
export const MAX_LEVELS = 6;

/** The editable draft stored in assignments.draft. Lenient so autosave works mid-edit. */
export const draftDocSchema = aiDraftSchema.extend({
  /** The stored dataset (set by the server only, never by autosave). */
  dataset: datasetMetaSchema.optional(),
  /** Older drafts have none. */
  grader_notes: z.string().max(8000).optional(),
  title: z.string().max(200),
  domain: z.enum(DOMAINS),
  submission_type: z.enum(SUBMISSION_TYPES),
  total_marks: z.number().min(0).max(1000),
  questions: z
    .array(z.object({ prompt: z.string().max(4000), reference_query: z.string().max(8000), order_matters: z.boolean() }))
    .max(MAX_QUESTIONS),
  rubric: z
    .array(
      z.object({
        name: z.string().max(200),
        description: z.string().max(1000),
        max_marks: z.number().min(0).max(1000),
        levels: z.array(z.object({ label: z.string().max(100), description: z.string().max(500), marks: z.number().min(0) })).max(MAX_LEVELS),
        category: z.enum(CATEGORIES).optional(),
      }),
    )
    .max(MAX_CRITERIA),
  sql_schema: z.string().max(50_000),
  sql_seed: z.string().max(200_000),
  /** Excel: answers the code looks for in the workbook. Dashboards: KPI values the AI reading is cross-checked with. Optional. */
  value_checks: z
    .array(z.object({ label: z.string().max(120), expected: z.string().max(200), tolerance: z.number().min(0).max(1e9), question: z.string().max(10).optional(), percent: z.boolean().optional() }))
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
      /** Round 3 P0: the document's own total marks, when it states one (the draft uses it). */
      document_total_marks: z.number().optional(),
      /** Round 3 P0: the document and the faculty's form disagree on the total; publish waits for a choice. */
      marks_conflict: z.object({ document: z.number(), form: z.number() }).optional(),
    })
    .optional(),
});
export type DraftDoc = z.infer<typeof draftDocSchema>;

const FIELD_LABEL: Record<string, string> = {
  title: 'Title',
  problem_statement: 'Task description',
  type_notes: 'Type notes',
  grader_notes: 'Grader notes',
  domain: 'Domain',
  submission_type: 'Submission type',
  total_marks: 'Total marks',
  sql_schema: 'SQL schema',
  sql_seed: 'SQL sample data',
  value_checks: 'Value checks',
  origin: 'Draft source',
  dataset: 'Dataset',
};
const SUB_LABEL: Record<string, string> = {
  prompt: 'question text',
  reference_query: 'model answer',
  order_matters: 'row order setting',
  name: 'name',
  description: 'description',
  max_marks: 'marks',
  levels: 'levels',
  category: 'category',
  label: 'label',
  marks: 'marks',
};

/** One zod issue in words: "is longer than 4,000 characters", "is missing". */
function issueDetail(i: z.core.$ZodIssue): string {
  const n = (v: unknown) => Number(v).toLocaleString('en-IN');
  if (i.code === 'too_big') {
    const o = (i as { origin?: string }).origin;
    if (o === 'string') return `is longer than ${n(i.maximum)} characters`;
    if (o === 'array') return `has more than ${n(i.maximum)}`;
    return `is more than ${n(i.maximum)}`;
  }
  if (i.code === 'too_small') {
    const o = (i as { origin?: string }).origin;
    if (o === 'string') return 'is empty';
    if (o === 'array') return 'is empty';
    return `must be at least ${n(i.minimum)}`;
  }
  if (i.code === 'invalid_type') return /received undefined/.test(i.message) ? 'is missing' : 'has the wrong type';
  if (i.code === 'invalid_value') return 'is not one of the allowed values';
  return `is not valid (${i.message})`;
}

/**
 * Round 8: the stored-draft schema's limits as field-specific problems ("Q12: model answer is longer than
 * 8,000 characters", "Questions: 61 questions; the most is 60"). Each starts with the field it is about, so the
 * editor can point at it. Empty when the draft fits the schema.
 */
export function schemaProblems(d: unknown): string[] {
  const r = draftDocSchema.safeParse(d);
  if (r.success) return [];
  const doc = (d && typeof d === 'object' ? d : {}) as { questions?: unknown[]; rubric?: { name?: unknown; levels?: unknown[] }[] };
  const out: string[] = [];
  for (const i of r.error.issues) {
    const [top, idx, sub, li, lf] = i.path as (string | number)[];
    let m: string;
    if (top === 'questions' && idx === undefined) {
      m = i.code === 'too_big'
        ? `Questions: the draft has ${doc.questions?.length ?? 'too many'} questions; the most is ${MAX_QUESTIONS}. Merge or remove some.`
        : `Questions: the list ${issueDetail(i)}.`;
    } else if (top === 'questions' && typeof idx === 'number') {
      m = `Q${idx + 1}: ${SUB_LABEL[String(sub)] ?? 'question'} ${issueDetail(i)}.`;
    } else if (top === 'rubric' && idx === undefined) {
      m = i.code === 'too_big'
        ? `Rubric: ${doc.rubric?.length ?? 'too many'} criteria; the most is ${MAX_CRITERIA}. Merge some criteria.`
        : `Rubric: the list ${issueDetail(i)}.`;
    } else if (top === 'rubric' && typeof idx === 'number') {
      const name = typeof doc.rubric?.[idx]?.name === 'string' && String(doc.rubric[idx].name).trim() ? ` (${String(doc.rubric[idx].name).trim()})` : '';
      const head = `Criterion ${idx + 1}${name}:`;
      if (sub === 'levels' && li === undefined) {
        m = i.code === 'too_big' ? `${head} ${doc.rubric?.[idx]?.levels?.length ?? 'too many'} levels; the most is ${MAX_LEVELS}.` : `${head} levels ${issueDetail(i)}.`;
      } else if (sub === 'levels' && typeof li === 'number') {
        m = `${head} level ${li + 1} ${SUB_LABEL[String(lf)] ?? 'value'} ${issueDetail(i)}.`;
      } else {
        m = `${head} ${SUB_LABEL[String(sub)] ?? String(sub)} ${issueDetail(i)}.`;
      }
    } else {
      const label = FIELD_LABEL[String(top)] ?? String(top ?? 'Draft');
      const rest = i.path.length > 1 ? ` (${i.path.slice(1).map((x) => (typeof x === 'number' ? x + 1 : x)).join(' ')})` : '';
      m = `${label}${rest}: ${issueDetail(i)}.`;
    }
    if (!out.includes(m)) out.push(m);
  }
  return out;
}

/**
 * Round 8: everything that stops a publish, field by field: the stored-draft schema's limits first, then the rules.
 * The generator, the editor's "Checked before you publish" list and the publish route all use this.
 */
export function publishProblems(d: unknown): string[] {
  const schema = schemaProblems(d);
  if (schema.length) return schema;
  return draftProblems(draftDocSchema.parse(d));
}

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

/** Marker on answer-leak problems, so the editor shows them as errors (they block publishing). */
export const LEAK_PREFIX = 'Answer shown to students:';

/**
 * Audit P0-2: the task text must never hand out the model answers. Looks for the numbers the model answers
 * produce (SQL reference query outputs; Excel/dashboard value checks) in everything a student reads: title,
 * task description, questions and rubric. Numbers that are part of the sample data itself (inputs, not answers),
 * years and small counts are not counted. `sqlRows[i]` = the output rows of Q(i+1)'s reference query.
 */
export function answerLeaks(d: DraftDoc, sqlRows?: (unknown[][] | undefined)[]): string[] {
  const secrets: { n: number; source: string }[] = [];
  const seedNums = new Set((d.sql_seed.match(/-?\d+(?:\.\d+)?/g) ?? []).map((x) => Number(x)));
  const add = (v: unknown, source: string) => {
    const raw = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '';
    if (!/^-?[\d,]+(?:\.\d+)?$/.test(raw)) return;
    const n = Number(raw.replace(/,/g, ''));
    if (!Number.isFinite(n) || Math.abs(n) < 10 || (Number.isInteger(n) && n >= 1900 && n <= 2100) || seedNums.has(n)) return;
    if (!secrets.some((s) => s.n === n)) secrets.push({ n, source });
  };
  if (d.submission_type === 'sql') (sqlRows ?? []).forEach((rows, i) => (rows ?? []).forEach((row) => row.forEach((c) => add(c, `Q${i + 1}'s model answer`))));
  if (d.submission_type === 'excel' || d.submission_type === 'dashboard') {
    (d.value_checks ?? []).forEach((v) => add(v.expected, `the value check "${v.label.trim()}"`));
  }
  if (!secrets.length) return [];

  const places: { where: string; text: string }[] = [
    { where: 'the title', text: d.title },
    { where: 'the task description', text: d.problem_statement },
    ...d.questions.map((q, i) => ({ where: `Q${i + 1}'s text`, text: q.prompt })),
    ...d.rubric.flatMap((c) => [
      { where: `the rubric "${c.name.trim()}"`, text: `${c.name} ${c.description}` },
      ...c.levels.map((l) => ({ where: `the rubric "${c.name.trim()}" (${l.label})`, text: l.description })),
    ]),
  ];
  const out: string[] = [];
  for (const p of places) {
    for (const m of p.text.matchAll(/(?<![\w.])-?\d[\d,]*(?:\.\d+)?(?![\w])/g)) {
      const n = Number(m[0].replace(/,+$/, '').replace(/,/g, ''));
      // Exact, or the answer rounded to a whole number ("54,390" for 54389.67).
      const hit = secrets.find((s) => Math.abs(s.n - n) < 0.005 || (!Number.isInteger(s.n) && Math.abs(s.n) >= 100 && Math.round(s.n) === n));
      if (hit) {
        const msg = `${LEAK_PREFIX} ${p.where} contains ${m[0].replace(/,+$/, '')}, which is ${hit.source}. Remove it so students work it out.`;
        if (!out.includes(msg)) out.push(msg);
      }
    }
  }
  return out;
}

/** Output rows saved by "Check queries" (first rows only), in question order, for the editor's leak check. */
export const sqlCheckRows = (check: { results?: { sample_rows?: unknown[][] }[] } | null | undefined) =>
  (check?.results ?? []).map((r) => r.sample_rows);
