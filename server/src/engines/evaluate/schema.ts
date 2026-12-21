import { z } from 'zod';

/**
 * The evaluator's answer (CLAUDE.md §9), with structured evidence so Day 4 can highlight it:
 * { file, line_start, line_end } for code/notebook cells, { question } for SQL, { sheet, cell } for
 * Excel, { page } for PDF pages, { sample } for GenAI sample input/output pairs.
 */
export const evidenceSchema = z.object({
  file: z.string().max(300).optional(),
  line_start: z.number().int().optional(),
  line_end: z.number().int().optional(),
  question: z.string().max(20).optional(),
  sheet: z.string().max(100).optional(),
  cell: z.string().max(30).optional(),
  page: z.number().int().optional(),
  sample: z.number().int().optional(),
  /** An Excel value check, by its label ("Total revenue 2024") */
  check: z.string().max(120).optional(),
  /** Dashboards: the visual on that page, by its title or a short name ("Revenue by region bar chart") */
  visual: z.string().max(120).optional(),
  /** A short excerpt of what is cited */
  quote: z.string().max(300).optional(),
});
export type Evidence = z.infer<typeof evidenceSchema>;

export const CONFIDENCE = ['high', 'medium', 'low'] as const;
export type Confidence = (typeof CONFIDENCE)[number];

export const FLAG_TYPES = ['prompt_injection', 'not_relevant', 'incomplete', 'unreadable', 'suspicious', 'other'] as const;

/** relevant: attempts this task. partial: attempts it but parts belong to another task. off_topic: a different task (or empty). */
export const RELEVANCE = ['relevant', 'partial', 'off_topic'] as const;
export type Relevance = (typeof RELEVANCE)[number];

/** One required feature or deliverable from the problem statement, and whether the work has it. */
export const requirementSchema = z.object({
  requirement: z.string().min(1).max(200),
  status: z.enum(['found', 'missing']),
  evidence: z.array(evidenceSchema).max(3),
});
export type Requirement = z.infer<typeof requirementSchema>;

export const aiEvaluationSchema = z.object({
  relevance: z.enum(RELEVANCE),
  relevance_note: z.string().max(500),
  requirements: z.array(requirementSchema).max(12),
  criteria: z
    .array(
      z.object({
        criterion_id: z.string(),
        marks: z.number(),
        max_marks: z.number(),
        reason: z.string().min(1).max(1200),
        /** Below full marks: what cost the marks, one short sentence (the headline). "" at full marks. */
        lost_because: z.string().max(300).default(""),
        evidence: z.array(evidenceSchema).max(8),
        confidence: z.enum(CONFIDENCE),
      }),
    )
    .min(1),
  total: z.number(),
  strengths: z.array(z.string().max(400)).max(6),
  improvements: z.array(z.string().max(400)).max(6),
  confidence: z.enum(CONFIDENCE),
  flags: z.array(z.object({ type: z.enum(FLAG_TYPES), detail: z.string().max(500) })).max(10),
});
// Input type: lost_because may be left out (old fixtures, mocks); it defaults to "".
export type AiEvaluation = z.input<typeof aiEvaluationSchema>;

/** Dashboards (vision): the same answer plus what the AI saw in each visual and the KPI values as displayed. */
export const visualSchema = z.object({
  page: z.number().int(),
  type: z.string().max(60),
  /** Exactly as shown; "" when the visual has no title */
  title: z.string().max(160),
  shows: z.string().max(400),
  labels_clear: z.boolean(),
  legend_clear: z.boolean(),
  filters: z.array(z.string().max(120)).max(10),
  kpis: z.array(z.object({ label: z.string().max(120), value: z.string().max(60) })).max(12),
  issues: z.array(z.string().max(200)).max(6),
});
export type Visual = z.infer<typeof visualSchema>;

export const aiVisionSchema = aiEvaluationSchema.extend({
  visuals: z.array(visualSchema).max(30),
  kpi_readings: z.array(z.object({ label: z.string().max(120), shown_as: z.string().max(80), page: z.number().int() })).max(20),
});
export type AiVisionEvaluation = z.input<typeof aiVisionSchema>;

/** Flag as stored: the AI's, or one added by our own checks. */
export interface Flag {
  type: string;
  detail: string;
  source: 'ai' | 'code';
}

export interface FinalCriterion {
  criterion_id: string;
  name: string;
  marks: number;
  max_marks: number;
  reason: string;
  /** Below full marks: what cost the marks, one sentence, shown as the bold headline. "" at full marks. */
  lost_because?: string;
  evidence: Evidence[];
  confidence: Confidence;
  /** What our checks changed, for faculty (e.g. "marks clamped from 12 to 10", "2 evidence items removed") */
  notes: string[];
  /** The rubric level the marks fall in (Full / Partial / Missing), set by code from the marks. */
  level?: string;
  /** Off-topic work: code set the marks to 0; the AI's own marks and reason stay here ("Show AI's marks anyway"). */
  ai_marks?: number;
  ai_reason?: string;
}

/** What is stored in evaluations.ai_result. */
export interface StoredResult {
  /** false only for off-topic work (kept for older readers) */
  relevant: boolean;
  relevance: Relevance;
  relevance_note: string;
  /** Required features from the problem statement: found / missing, with evidence (citations checked by code). */
  /** Round 7: 'partly' is set by code (e.g. a formula asked for, but the workbook has no formulas). */
  requirements: (Omit<Requirement, 'status'> & { status: Requirement['status'] | 'partly' })[];
  criteria: FinalCriterion[];
  total: number;
  max_total: number;
  penalty_pct: number;
  penalty_applied: number;
  total_after_penalty: number;
  strengths: string[];
  improvements: string[];
  confidence: Confidence;
  ai_confidence: Confidence;
  confidence_reasons: string[];
  flags: Flag[];
  badge: 'verified' | 'ai_read';
  auto_release_ok: boolean;
  ai_total_reported: number;
  /** Dashboards: what the AI saw, the KPI cross-check with the dataset, and how many pages it read */
  visuals?: Visual[];
  cross_check?: import('../vision/crosscheck.js').CrossCheckReport | null;
  vision?: { pages_total: number; pages_sent: number };
  /** Repos, code, notebooks: how many static checks ran (read, not run). Badge stays ai_read. */
  static_checks?: { total: number; passed: number };
  /** Secrets found by code (masked), with advice for the student */
  security?: { label: string; at: string; masked: string; advice: string }[];
  /** Round 12D #5: GenAI samples came without the source PDF, so nobody checked them (words only; marks unchanged) */
  samples_unchecked?: boolean;
}
