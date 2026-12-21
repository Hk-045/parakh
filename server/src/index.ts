import express, { type ErrorRequestHandler } from 'express';
import cors from 'cors';
import { env, allowedOrigins } from './env.js';
import { meRouter } from './routes/me.js';
import { adminRouter } from './routes/admin.js';
import { facultyRouter } from './routes/faculty.js';
import { studentRouter } from './routes/student.js';
import { submissionFilesRouter } from './routes/submissionFiles.js';
import { submissionLiveRouter } from './routes/submissionLive.js';
import { reviewRouter } from './routes/review.js';
import { concernsRouter } from './routes/concerns.js';
import { notificationsRouter } from './routes/notifications.js';
import { analyticsRouter } from './routes/analytics.js';
import { peopleRouter } from './routes/people.js';
import { timing } from './lib/timing.js';
import { TEST_PROCESS } from './lib/testData.js';
import { warmPool } from './lib/db.js';
import { evaluateHandler, ingestHandler, startWorker } from './jobs/worker.js';
import { releaseDue } from './routes/review.js';

const app = express();

app.use(timing);
app.use(cors({ origin: allowedOrigins, exposedHeaders: ['Server-Timing'] }));
app.use(express.json({ limit: '2mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'parakh-api', time: new Date().toISOString(), ai: env.AI_MOCK === '1' ? 'mock' : 'live', test_data: TEST_PROCESS });
});

app.use('/api', meRouter);
app.use('/api', adminRouter);
app.use('/api', facultyRouter);
app.use('/api', studentRouter);
app.use('/api', submissionFilesRouter);
app.use('/api', submissionLiveRouter);
app.use('/api', reviewRouter);
app.use('/api', concernsRouter);
app.use('/api', notificationsRouter);
app.use('/api', analyticsRouter);
app.use('/api', peopleRouter);

// Unknown API routes
app.use('/api', (req, res) => {
  console.warn(`404 ${req.method} ${req.originalUrl}: no such route`);
  res.status(404).json({ error: 'Not found' });
});

// Last-resort error handler: friendly message, details only in the server log.
const onError: ErrorRequestHandler = (err, _req, res, _next) => {
  const status = typeof err?.status === 'number' ? err.status : 500;
  // Expected 4xx (auth, validation) are not bugs: log one line. Log the full error only for 500s.
  if (status >= 500) console.error(err);
  else console.warn(`${status} ${_req.method} ${_req.originalUrl}: ${err.message}`);
  res.status(status).json({
    error: status === 500 ? 'Something went wrong on our side. Try again in a moment.' : err.message,
    ...(status < 500 && err?.details ? { details: err.details } : {}),
  });
};
app.use(onError);

// A dropped DB connection or a stray promise must never take the API down silently: log it and keep serving.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection (server keeps running):', reason instanceof Error ? reason.stack : reason);
});
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception, exiting:', err.stack ?? err);
  process.exit(1);
});
process.on('exit', (code) => {
  if (code !== 0) console.error(`Server exiting with code ${code}`);
});
for (const sig of ['SIGTERM', 'SIGINT', 'SIGBREAK', 'SIGHUP'] as const) {
  process.on(sig, () => {
    console.error(`Received ${sig}, shutting down`);
    process.exit(0);
  });
}

// Memory log (MEMORY_LOG_SECONDS): one line per interval, to catch leaks before Render's 512 MB limit does.
const mb = (n: number) => Math.round(n / 1048576);
if (env.MEMORY_LOG_SECONDS > 0) {
  setInterval(() => {
    const m = process.memoryUsage();
    console.log(`[memory] rss ${mb(m.rss)} MB · heap ${mb(m.heapUsed)}/${mb(m.heapTotal)} MB · external ${mb(m.external)} MB · arrayBuffers ${mb(m.arrayBuffers)} MB`);
  }, env.MEMORY_LOG_SECONDS * 1000).unref();
}

app.listen(env.PORT, () => {
  console.log(`Parakh API listening on http://localhost:${env.PORT}`);
  warmPool().catch((e) => console.error('[db] warm-up failed:', (e as Error).message));
  // The job worker lives in the same service (CLAUDE.md §3): poll every 2 s, 2 jobs at a time.
  // Off by default locally: local and live share one database (WORKER_ENABLED, see .env.example).
  if (env.WORKER_ENABLED) {
    console.log(`Worker: on (queue "${env.JOB_QUEUE}")`);
    startWorker({ handlers: { ingest: ingestHandler, evaluate: evaluateHandler }, pollMs: 2000, concurrency: env.WORKER_CONCURRENCY });
    // "Release after the deadline": every minute, release what is due (the same release a faculty member does).
    setInterval(() => void releaseDue().catch((e) => console.warn('[release] scheduler:', (e as Error).message)), 60_000).unref();
  } else {
    console.log('Worker: off (set WORKER_ENABLED=true to process jobs here)');
  }
});
