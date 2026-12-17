import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { z } from 'zod';
import { env } from '../env.js';

/**
 * One place for every Claude call (CLAUDE.md §3):
 * central key, model + effort from env, adaptive thinking (always on for this model),
 * structured output validated with zod (one retry), cached system prompt,
 * server-side refusal fallback (logged and reported back so callers can flag it).
 */
const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });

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
}

interface Options<S extends z.ZodType> {
  /** Short label for logs, e.g. "assignment.generate" */
  task: string;
  system: string;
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
      text = typeof out === 'string' ? out : JSON.stringify(out);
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
          system: [{ type: 'text', text: opts.system, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: user }],
        });
        msg = await stream.finalMessage();
      } catch (e) {
        if (e instanceof Anthropic.RateLimitError) throw new AiError('The AI service is busy. Try again in a minute.', 503);
        if (e instanceof Anthropic.AuthenticationError) {
          console.error(`[ai] ${opts.task}: authentication failed; check ANTHROPIC_API_KEY`);
          throw new AiError('The AI service is not configured on the server. Tell the admin.', 503);
        }
        if (e instanceof Anthropic.BadRequestError && /pdf|document/i.test(e.message)) {
          console.error(`[ai] ${opts.task}: document rejected: ${e.message}`);
          throw new AiError("The AI couldn't read this document. Export it again as PDF (not scanned at very low quality), then upload.", 422);
        }
        if (e instanceof Anthropic.APIError) {
          console.error(`[ai] ${opts.task}: API error ${e.status}: ${e.message}`);
          throw new AiError("Couldn't reach the AI service. Try again.", 502);
        }
        throw e;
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

  throw new AiError(`The AI draft didn't pass our checks, so nothing was saved. ${lastProblems.slice(0, 3).join(' ')} Try again, or adjust the prompt.`, 422);
}
