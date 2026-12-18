import type { CohortKey } from './data.js';

/**
 * The demo story (CLAUDE.md §11), as data. Days are relative to the moment of the reset, so the demo always
 * looks fresh. Marks are never written here: every submission replays a recorded pipeline run (variants.ts),
 * and only the faculty layer on top (overrides, releases, concerns) is added by the seed.
 */

export type Level = 'strong' | 'mid' | 'weak';
export type Phase = 'released' | 'reviewing' | 'open';

export interface AssignmentPlan {
  key: string;
  template: string;
  title?: string;
  faculty: string;
  cohorts: CohortKey[];
  publishedDaysAgo: number;
  /** Negative = deadline already passed */
  dueInDays: number;
  /**
   * released: every submission released (on releaseDaysAgo).
   * reviewing: deadline passed; high-confidence drafts of strong students released, the rest waits for review.
   * open: deadline ahead; early submissions wait as AI drafts.
   */
  phase: Phase;
  releaseDaysAgo?: number;
  /** Share of students who submitted (the rest is missing, or not yet submitted when open) */
  submitRate: number;
  /** Variant per student level */
  variants: Record<Level, string[]>;
}

const FA = 'faculty.a@parakh.demo';
const FB = 'faculty.b@parakh.demo';

export const ASSIGNMENT_PLAN: AssignmentPlan[] = [
  {
    key: 'excel', template: 'excel-sales-dashboard', faculty: FA, cohorts: ['ioi_da', 'ioi_ds'],
    publishedDaysAgo: 57, dueInDays: -50, phase: 'released', releaseDaysAgo: 46, submitRate: 0.93,
    variants: { strong: ['excel-good', 'excel-good', 'excel-typed'], mid: ['excel-typed', 'excel-good', 'excel-mistakes'], weak: ['excel-mistakes'] },
  },
  {
    key: 'code', template: 'code-llm-summariser', faculty: FB, cohorts: ['skills_fsd', 'skills_genai'],
    publishedDaysAgo: 55, dueInDays: -47, phase: 'released', releaseDaysAgo: 43, submitRate: 0.92,
    variants: { strong: ['code-good', 'code-good', 'code-secrets'], mid: ['code-good', 'code-secrets'], weak: ['code-secrets'] },
  },
  {
    key: 'dash', template: 'dashboard-sales-powerbi', faculty: FA, cohorts: ['ioi_da'],
    publishedDaysAgo: 22, dueInDays: -13, phase: 'released', releaseDaysAgo: 3, submitRate: 0.9,
    variants: { strong: ['dash-good'], mid: ['dash-good', 'dash-mistakes'], weak: ['dash-mistakes'] },
  },
  {
    // A short SQL check-in released a few days ago (concern window still open), so the SQL result page,
    // with its verified ✓/✗ per question, is part of the demo. Same recorded answers as the open practice.
    key: 'sqlq', template: 'sql-joins-groupby', title: 'SQL check-in: sales by region and customer', faculty: FA, cohorts: ['ioi_da'],
    publishedDaysAgo: 10, dueInDays: -5, phase: 'released', releaseDaysAgo: 2.5, submitRate: 0.9,
    variants: { strong: ['sql-good', 'sql-good', 'sql-no2024'], mid: ['sql-no2024', 'sql-wrong-join', 'sql-good'], weak: ['sql-syntax', 'sql-wrong-join'] },
  },
  {
    key: 'fsd', template: 'github-fsd-crud', faculty: FB, cohorts: ['skills_fsd', 'skills_genai'],
    publishedDaysAgo: 18, dueInDays: -5, phase: 'reviewing', releaseDaysAgo: 2, submitRate: 0.92,
    variants: { strong: ['fsd-good', 'fsd-good', 'fsd-weak'], mid: ['fsd-weak', 'fsd-good'], weak: ['fsd-weak'] },
  },
  {
    key: 'nb', template: 'notebook-churn', faculty: FA, cohorts: ['ioi_ds'],
    publishedDaysAgo: 16, dueInDays: -4, phase: 'reviewing', releaseDaysAgo: 1, submitRate: 0.76,
    variants: { strong: ['nb-good'], mid: ['nb-good', 'nb-leakage'], weak: ['nb-leakage'] },
  },
  {
    key: 'rag', template: 'github-genai-rag', faculty: FB, cohorts: ['skills_genai', 'skills_fsd'],
    publishedDaysAgo: 3, dueInDays: 6, phase: 'open', submitRate: 0.12,
    variants: { strong: ['rag-good'], mid: ['rag-good', 'rag-one-pair'], weak: ['rag-one-pair'] },
  },
  {
    key: 'sql', template: 'sql-joins-groupby', faculty: FA, cohorts: ['ioi_da', 'ioi_ds'],
    publishedDaysAgo: 2, dueInDays: 3, phase: 'open', submitRate: 0.04,
    variants: { strong: ['sql-good'], mid: ['sql-no2024', 'sql-wrong-join'], weak: ['sql-syntax', 'sql-wrong-join'] },
  },
];

/**
 * Fixed roles for named students (everyone else gets a level from a seeded random generator).
 * Real colleagues (POSITIVE_ONLY_NAMES) only ever appear in positive roles.
 */
export interface StudentStory {
  level?: Level;
  /** assignment key → variant, 'missing', or 'none' (open assignment not yet submitted) */
  answers?: Record<string, string>;
  /** assignment key → days late */
  late?: Record<string, number>;
  /** assignment key → submitted this many days after publishing (puts them first among equals in the review queue) */
  early?: Record<string, number>;
  /** never late, never missing, never flagged; no random faculty edits on their results */
  positive?: boolean;
  /** assignment keys whose draft stays waiting for faculty review (never released by the seed) */
  hold?: string[];
}

export const STORIES: Record<string, StudentStory> = {
  // Main demo student (DA + DS): three released results, none at 100%. SQL check-in 6.5/10 (Q4 ✗, missing 2024 filter)
  // and the dashboard screenshot 8.5/10, both released 2-3 days ago (concern window open); Excel 9/10 with the
  // typed-number point, released weeks ago (concerns closed). The notebook draft waits in Neha's queue, and the
  // SQL practice is left open for the judge to submit live.
  'Harish Kumar': { positive: true, answers: { excel: 'excel-typed', dash: 'dash-png', sqlq: 'sql-no2024', nb: 'nb-good', sql: 'none' }, hold: ['nb'] },
  // FSD + GenAI demo student: released results above average; the RAG chatbot is left open.
  Arman: { positive: true, answers: { code: 'code-good', fsd: 'fsd-good', rag: 'none' } },
  // Riya (student3, DA): a mid student; the SQL practice is open for her too.
  'Riya Sharma': { level: 'mid', answers: { excel: 'excel-good', dash: 'dash-mistakes', sql: 'none' } },
  // The one prompt-injection flag (FSD, Adfar's queue).
  'Kabir Sethi': { level: 'mid', answers: { fsd: 'fsd-flagged', excel: 'excel-typed', dash: 'dash-good', sql: 'none', rag: 'none' }, early: { fsd: 1.2 } },
  // At risk: missing work.
  'Rohan Gupta': { level: 'weak', answers: { code: 'missing', fsd: 'missing', rag: 'none' } },
  'Sneha Pillai': { level: 'weak', answers: { excel: 'missing', nb: 'missing', sql: 'none' } },
  // At risk: low recent results (late, with weak answers).
  'Manish Yadav': { level: 'weak', answers: { excel: 'excel-mistakes', dash: 'dash-mistakes', sql: 'none' }, late: { excel: 4, dash: 3 } },
  // Pipeline stories in Neha's queue: one notebook uploaded without running it (low confidence, top of the queue)
  // and one whose stored file could not be read (manual review).
  'Imran Qureshi': { level: 'mid', answers: { nb: 'nb-not-run' }, early: { nb: 1.2 } },
  'Abhishek Mohanty': { level: 'mid', answers: { nb: 'nb-manual' } },
  // Code zip with a committed (fake) key and .env.
  'Pranav Goswami': { level: 'weak', answers: { code: 'code-secrets' } },
  // Concerns (fictional students): resolved with a change, resolved with marks kept, and one open.
  'Ishita Verma': { level: 'mid', answers: { dash: 'dash-mistakes' } },
  'Dev Malhotra': { level: 'mid', answers: { excel: 'excel-mistakes' } },
  'Sana Shaikh': { level: 'mid', answers: { dash: 'dash-mistakes' } },
  // Early submissions on the open SQL practice (one with a syntax error).
  'Lavanya Subramanian': { level: 'strong', answers: { sql: 'sql-good' } },
  'Nikhil Reddy': { level: 'mid', answers: { sql: 'sql-no2024' } },
  'Shreya Kulkarni': { level: 'mid', answers: { sql: 'sql-wrong-join' } },
  'Siddharth Menon': { level: 'weak', answers: { sql: 'sql-syntax' } },
};

/**
 * Concerns in the demo (all fictional students), written for the recorded answers they are raised on:
 * one resolved with a mark change, one resolved with marks kept, and one open in Prof. Neha Rao's list.
 */
export interface ConcernStory {
  student: string;
  assignment: string;
  criterion: string;
  message: string;
  outcome: 'changed' | 'kept' | 'open';
  reply?: string;
  change?: number;
  raisedDaysAgo: number;
  resolvedDaysAgo?: number;
}

export const CONCERNS: ConcernStory[] = [
  {
    student: 'Ishita Verma', assignment: 'dash', criterion: 'Insights', outcome: 'changed', change: 0.5, raisedDaysAgo: 2.5, resolvedDaysAgo: 2,
    message:
      'The insights box on page 2 of my dashboard has three specific insights with numbers (East about 29%, May vs March, Laptops 54%). ' +
      'The short text I typed in the form was only a summary of them.',
    reply: 'Agreed: the insights on the dashboard itself are specific and match your charts. I have raised Insights by half a mark. The wrong total revenue card is marked under Accuracy.',
  },
  {
    student: 'Dev Malhotra', assignment: 'excel', criterion: 'Charts and layout', outcome: 'kept', raisedDaysAgo: 43, resolvedDaysAgo: 42,
    message: 'The region bar chart is labelled: the legend says "Revenue 2024", so it is clear what the chart shows.',
    reply: 'The legend names the data series, not the chart. The region chart still has no title and no axis titles, so these marks stay as they are.',
  },
  {
    student: 'Sana Shaikh', assignment: 'dash', criterion: 'Accuracy', outcome: 'open', raisedDaysAgo: 1,
    message:
      'Only the Total revenue card is wrong; orders, average order value, top product and top region are all correct. ' +
      'Losing half the Accuracy marks for one card feels too much.',
  },
];

/** Small deterministic random generator (mulberry32), so every reset builds the same demo. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
