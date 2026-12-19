import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { z } from 'zod';
import { env } from '../env.js';
import { pool } from './db.js';

/**
 * One place for every Claude call (CLAUDE.md §3):
 * central key, model + effort from env, adaptive thinking (always on for this model),
 * structured output validated with zod (one retry), cached system prompt,
 * server-side refusal fallback (logged and reported back so callers can flag it).
 */
// The SDK retries 429, 5xx, overloaded and timed-out requests once; the job worker adds its own
// retries (with backoff) on top for evaluation jobs, then sends the submission to manual review.
// The longest real evaluation so far took 56 s. A 90 s timeout with one SDK retry keeps a hung call
// well inside the worker's 5-minute lock, so a stuck job is never picked up twice.
const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1, timeout: 90_000 });

// Opus 5.5 list prices, USD per million tokens (for the cost log only).
const PRICE = { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 };

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface AiMeta {
  model: string;
  effort: Effort;
  attempts: number;
  ms: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  usd: number;
  /** True when the requested model declined and a fallback model answered. Callers must flag it. */
  fallback_used: boolean;
  mock?: boolean;
}

/** An AI problem with a message that can be shown to the user as-is. */
export class AiError extends Error {
  constructor(
    message: string,
    public readonly status = 502,
  ) {
    super(message);
  }
  /** Retrying won't help (the AI declined, or its answer failed our checks twice). */
  get permanent() {
    return this.status === 422;
  }
}

interface Options<S extends z.ZodType> {
  /** Short label for logs, e.g. "assignment.generate" */
  task: string;
  /** One block, or several (each cached: e.g. rules, then the assignment shared by every student). */
  system: string | string[];
  /** Links the usage row to a submission (cost per evaluation). */
  submissionId?: string;
  /** Plain text, or content blocks (e.g. a PDF document block followed by text). */
  user: string | Anthropic.Beta.BetaContentBlockParam[];
  schema: S;
  effort?: Effort;
  maxTokens?: number;
  /** Extra rules after zod passes; return problems (empty = OK). Problems trigger the one retry. */
  check?: (data: z.infer<S>) => string[];
  /** Used instead of the API when AI_MOCK=1 (tests). Gets the attempt number (1 or 2). */
  mock?: (attempt: number) => unknown;
}

function extractText(msg: Anthropic.Beta.BetaMessage): string {
  return msg.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
}

export async function generateStructured<S extends z.ZodType>(opts: Options<S>): Promise<{ data: z.infer<S>; meta: AiMeta }> {
  const effort = opts.effort ?? env.AI_EFFORT_DEFAULT;
  const meta: AiMeta = {
    model: env.ANTHROPIC_MODEL,
    effort,
    attempts: 0,
    ms: 0,
    input_tokens: 0,
    output_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    usd: 0,
    fallback_used: false,
  };
  const started = Date.now();
  let lastProblems: string[] = [];

  for (let attempt = 1; attempt <= 2; attempt++) {
    meta.attempts = attempt;
    let text: string;

    if (env.AI_MOCK === '1' && opts.mock) {
      meta.mock = true;
      const out = opts.mock(attempt);
      // Tests can simulate a refusal fallback with { __fallback: true, ...answer }.
      if (out && typeof out === 'object' && (out as { __fallback?: boolean }).__fallback) {
        meta.fallback_used = true;
        const { __fallback: _f, ...rest } = out as Record<string, unknown>;
        text = JSON.stringify(rest);
      } else {
        text = typeof out === 'string' ? out : JSON.stringify(out);
      }
    } else {
      // A retry is a fresh single-turn request that names what was wrong last time.
      const blocks: Anthropic.Beta.BetaContentBlockParam[] =
        typeof opts.user === 'string' ? [{ type: 'text', text: opts.user }] : opts.user;
      const user: Anthropic.Beta.BetaContentBlockParam[] =
        attempt === 1
          ? blocks
          : [...blocks, { type: 'text', text: `A previous attempt was rejected for these reasons. Fix all of them:\n- ${lastProblems.join('\n- ')}` }];
      let msg: Anthropic.Beta.BetaMessage;
      try {
        const stream = client.beta.messages.stream({
          model: env.ANTHROPIC_MODEL,
          max_tokens: opts.maxTokens ?? 32000,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          thinking: { type: 'adaptive' },
          output_config: { effort, format: betaZodOutputFormat(opts.schema) },
          system: (Array.isArray(opts.system) ? opts.system : [opts.system]).map((text) => ({ type: 'text' as const, text, cache_control: { type: 'ephemeral' as const } })),
          messages: [{ role: 'user', content: user }],
        });
        msg = await stream.finalMessage();
      } catch (e) {
        throw mapApiError(e, opts.task);
      }

      const u = msg.usage;
      meta.input_tokens += u.input_tokens;
      meta.output_tokens += u.output_tokens;
      meta.cache_read_input_tokens += u.cache_read_input_tokens ?? 0;
      meta.cache_creation_input_tokens += u.cache_creation_input_tokens ?? 0;
      meta.model = msg.model;

      const fallback = (u.iterations ?? []).some((it) => it.type === 'fallback_message');
      if (fallback) {
        meta.fallback_used = true;
        const hops = msg.content.filter((b) => b.type === 'fallback').map((b) => `${b.from.model} -> ${b.to.model}`);
        console.warn(`[ai] ${opts.task}: refusal fallback used (${hops.join(', ') || `served by ${msg.model}`})`);
      }
      if (msg.stop_reason === 'refusal') {
        console.warn(`[ai] ${opts.task}: declined (${msg.stop_details?.category ?? 'no category'})`);
        meta.ms = Date.now() - started;
        await logUsage(opts, meta);
        throw new AiError('The AI declined this request. Rephrase it, or start from a template.', 422);
      }
      text = msg.stop_reason === 'max_tokens' ? '' : extractText(msg);
      if (msg.stop_reason === 'max_tokens') lastProblems = ['The answer was cut off; keep it shorter.'];
    }

    if (text) {
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        lastProblems = ['The answer was not valid JSON.'];
        json = undefined;
      }
      if (json !== undefined) {
        const parsed = opts.schema.safeParse(json);
        if (!parsed.success) {
          lastProblems = parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || 'answer'}: ${i.message}`);
        } else {
          const problems = opts.check?.(parsed.data) ?? [];
          if (problems.length === 0) {
            meta.ms = Date.now() - started;
            meta.usd =
              Math.round(
                ((meta.input_tokens * PRICE.input +
                  meta.output_tokens * PRICE.output +
                  meta.cache_creation_input_tokens * PRICE.cacheWrite +
                  meta.cache_read_input_tokens * PRICE.cacheRead) /
                  1e6) *
                  10000,
              ) / 10000;
            await logUsage(opts, meta);
            console.log(
              `[ai] ${opts.task}: ok in ${(meta.ms / 1000).toFixed(1)}s, ${meta.attempts} attempt(s), ` +
                `in=${meta.input_tokens} out=${meta.output_tokens} cache_read=${meta.cache_read_input_tokens} ~$${meta.usd}${meta.mock ? ' (mock)' : ''}`,
            );
            return { data: parsed.data, meta };
          }
          lastProblems = problems;
        }
      }
    }
    console.warn(`[ai] ${opts.task}: attempt ${attempt} rejected: ${lastProblems.join(' | ')}`);
  }

  meta.ms = Date.now() - started;
  await logUsage(opts, meta);
  throw new AiError(`The AI draft didn't pass our checks, so nothing was saved. ${lastProblems.slice(0, 3).join(' ')} Try again, or adjust the prompt.`, 422);
}

/**
 * Turns an SDK error into an AiError with a plain message. Busy (429), server (5xx), overloaded and
 * timeouts are temporary (the job retries, then goes to manual review); a rejected document is not.
 */
export function mapApiError(e: unknown, task: string): unknown {
  if (e instanceof Anthropic.RateLimitError) return new AiError('The AI service is busy. Try again in a minute.', 503);
  if (e instanceof Anthropic.AuthenticationError) {
    console.error(`[ai] ${task}: authentication failed; check ANTHROPIC_API_KEY`);
    return new AiError('The AI service is not configured on the server. Tell the admin.', 503);
  }
  if (e instanceof Anthropic.BadRequestError && /pdf|document/i.test(e.message)) {
    console.error(`[ai] ${task}: document rejected: ${e.message}`);
    return new AiError("The AI couldn't read this document. Export it again as PDF (not scanned at very low quality), then upload.", 422);
  }
  if (e instanceof Anthropic.APIConnectionTimeoutError) {
    console.error(`[ai] ${task}: timed out`);
    return new AiError('The AI service took too long. Try again.', 504);
  }
  if (e instanceof Anthropic.APIError) {
    console.error(`[ai] ${task}: API error ${e.status}: ${e.message}`);
    return new AiError("Couldn't reach the AI service. Try again.", 502);
  }
  return e;
}

function priceOf(meta: AiMeta) {
  return (
    Math.round(
      ((meta.input_tokens * PRICE.input + meta.output_tokens * PRICE.output + meta.cache_creation_input_tokens * PRICE.cacheWrite + meta.cache_read_input_tokens * PRICE.cacheRead) / 1e6) *
        10000,
    ) / 10000
  );
}

/** Every real call is logged with its cost (the daily budget reads this). Never fails the caller. */
async function logUsage(opts: { task: string; submissionId?: string }, meta: AiMeta) {
  if (meta.mock) return;
  meta.usd = priceOf(meta);
  try {
    await pool.query(
      `insert into public.ai_usage (task, submission_id, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, ms, fallback_used)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [opts.task, opts.submissionId ?? null, meta.model, meta.input_tokens, meta.output_tokens, meta.cache_read_input_tokens, meta.cache_creation_input_tokens, meta.usd, meta.ms, meta.fallback_used],
    );
  } catch (e) {
    console.warn('[ai] usage log failed:', (e as Error).message);
  }
}

/** AI spend today (India time), all tasks. */
export async function spentToday(): Promise<number> {
  const { rows } = await pool.query(
    `select coalesce(sum(cost_usd), 0)::float as usd from public.ai_usage
      where created_at >= (date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')`,
  );
  return rows[0].usd;
}
