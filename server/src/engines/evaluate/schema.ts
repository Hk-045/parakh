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
  /** A short excerpt of what is cited */
  quote: z.string().max(300).optional(),
});
export type Evidence = z.infer<typeof evidenceSchema>;

export const CONFIDENCE = ['high', 'medium', 'low'] as const;
export type Confidence = (typeof CONFIDENCE)[number];

export const FLAG_TYPES = ['prompt_injection', 'not_relevant', 'incomplete', 'unreadable', 'suspicious', 'other'] as const;

export const aiEvaluationSchema = z.object({
  relevant: z.boolean(),
  relevance_note: z.string().max(500),
  criteria: z
    .array(
      z.object({
        criterion_id: z.string(),
        marks: z.number(),
        max_marks: z.number(),
        reason: z.string().min(1).max(1200),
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
export type AiEvaluation = z.infer<typeof aiEvaluationSchema>;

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
  evidence: Evidence[];
  confidence: Confidence;
  /** What our checks changed, for faculty (e.g. "marks clamped from 12 to 10", "2 evidence items removed") */
  notes: string[];
}

/** What is stored in evaluations.ai_result. */
export interface StoredResult {
  relevant: boolean;
  relevance_note: string;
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
}
