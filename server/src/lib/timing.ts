import { AsyncLocalStorage } from 'node:async_hooks';
import type { RequestHandler } from 'express';

/**
 * Per-request timing: total time, auth time, and how many database round trips the request made
 * (and how long they took). Sent back as a Server-Timing header, so the browser's Network tab
 * shows where the time went, and logged when a request is slow.
 */
interface Timing {
  start: number;
  authMs: number;
  dbMs: number;
  dbCount: number;
  /** Round trips on the critical path: queries that started while no other query was in flight */
  dbSeq: number;
  inflight: number;
}
const store = new AsyncLocalStorage<Timing>();

export const current = () => store.getStore();

export function recordAuth(ms: number) {
  const t = store.getStore();
  if (t) t.authMs += ms;
}

const SLOW_MS = 1500;

export const timing: RequestHandler = (req, res, next) => {
  const t: Timing = { start: performance.now(), authMs: 0, dbMs: 0, dbCount: 0, dbSeq: 0, inflight: 0 };
  // Server-Timing must be set before the headers go out.
  const writeHead = res.writeHead;
  res.writeHead = function (this: typeof res, ...args: Parameters<typeof writeHead>) {
    const total = performance.now() - t.start;
    if (!res.headersSent) {
      res.setHeader('Timing-Allow-Origin', '*');
      res.setHeader(
        'Server-Timing',
        `auth;dur=${t.authMs.toFixed(1)}, db;dur=${t.dbMs.toFixed(1)};desc="${t.dbCount} queries, ${t.dbSeq} sequential", total;dur=${total.toFixed(1)}`,
      );
    }
    if (total > SLOW_MS) console.warn(`[slow] ${req.method} ${req.originalUrl.split('?')[0]} ${total.toFixed(0)} ms (auth ${t.authMs.toFixed(0)}, db ${t.dbCount}× (${t.dbSeq} sequential) ${t.dbMs.toFixed(0)} ms)`);
    return writeHead.apply(this, args);
  } as typeof writeHead;
  store.run(t, next);
};
