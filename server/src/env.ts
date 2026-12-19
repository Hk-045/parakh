import { config } from 'dotenv';
import { z } from 'zod';

// Loads server/.env locally. On Render the variables come from the dashboard, and no file exists.
config({ quiet: true });

const schema = z.object({
  SUPABASE_URL: z.string().url(),
  SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z
    .string()
    .min(1)
    .refine((k) => !k.startsWith('sb_publishable_'), {
      message: 'this is the publishable (anon) key; use the secret key (sb_secret_… or the service_role JWT)',
    }),
  DATABASE_URL: z.string().min(1),
  ANTHROPIC_API_KEY: z.string().min(1),
  ANTHROPIC_MODEL: z.string().default('claude-opus-5-5'),
  AI_EFFORT_EVAL: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('high'),
  AI_EFFORT_DEFAULT: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('medium'),
  /** Tests only: '1' replaces real AI calls with canned answers. Refused on Render. */
  AI_MOCK: z.enum(['0', '1']).default('0'),
  /**
   * Run the job worker in this process. Default: on for Render, off locally (local and live share
   * one database, and a local worker would take live jobs).
   */
  WORKER_ENABLED: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? !!process.env.RENDER : v === 'true')),
  /** The job queue this server writes to and works on. Test servers use their own ('test'). */
  JOB_QUEUE: z.string().regex(/^[a-z0-9_-]{1,32}$/).default('main'),
  /** AI spend per day (USD, all tasks). Past it, new evaluations wait until the next day. */
  AI_DAILY_BUDGET_USD: z.coerce.number().min(0).default(10),
  GITHUB_TOKEN: z.string().min(1),
  DEMO_PASSWORD: z.string().min(8),
  // Comma-separated list of allowed browser origins
  CLIENT_URL: z.string().default('http://localhost:5173'),
  PORT: z.coerce.number().default(4000),
  /** Open database connections per process (the Supabase session pooler allows 15 in all, shared by every process). */
  DB_POOL_MAX: z.coerce.number().int().min(1).max(10).default(5),
  /** Log memory (rss, heap) every N seconds; 0 = off. Render's free plan has 512 MB. */
  MEMORY_LOG_SECONDS: z.coerce.number().int().min(0).default(0),
  /** Jobs one worker runs at a time (each evaluation holds the submission's files and page images in memory). */
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // Print only the names of bad variables, never their values.
  const problems = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  console.error(`Invalid or missing environment variables (see server/.env.example):\n${problems}`);
  process.exit(1);
}

export const env = parsed.data;
if (env.AI_MOCK === '1' && process.env.RENDER) {
  console.error('AI_MOCK=1 is for local tests only and is refused on Render.');
  process.exit(1);
}
export const allowedOrigins = env.CLIENT_URL.split(',').map((s) => s.trim()).filter(Boolean);
