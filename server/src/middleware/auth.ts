import type { RequestHandler } from 'express';
import { pool } from '../lib/db.js';
import { supabaseAdmin } from '../lib/supabase.js';
import { recordAuth } from '../lib/timing.js';

/** Round 10: 'head' may still sit in old profile rows, but the role is retired and such accounts cannot sign in. */
export type Role = 'admin' | 'faculty' | 'student';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  head_scope: 'domain' | 'org' | null;
  head_domain: string | null;
  is_demo: boolean;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export class HttpError extends Error {
  /** Round 8: details goes to the client as is (e.g. { problems: [...] } for a refused publish). */
  constructor(public status: number, message: string, public details?: Record<string, unknown>) {
    super(message);
  }
}

/** Verifies the Supabase access token (Bearer) and loads the caller's profile into req.user. */
export const requireAuth: RequestHandler = async (req, _res, next) => {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return next(new HttpError(401, 'Sign in to continue.'));

  // getClaims verifies the JWT signature (locally via JWKS for asymmetric keys, otherwise via the Auth server).
  const t0 = performance.now();
  const { data, error } = await supabaseAdmin.auth.getClaims(token);
  recordAuth(performance.now() - t0);
  const userId = data?.claims?.sub;
  if (error || !userId) return next(new HttpError(401, 'Your session expired. Sign in again.'));

  const cached = profileCache.get(userId);
  if (cached && cached.until > Date.now()) {
    req.user = cached.user;
    return next();
  }
  const { rows } = await pool.query<Omit<AuthUser, 'role'> & { role: Role | 'head'; deactivated_at: string | null }>(
    `select id, email, name, role, head_scope, head_domain, is_demo, deactivated_at from public.profiles where id = $1`,
    [userId],
  );
  if (rows.length === 0) return next(new HttpError(403, 'Your account has no Parakh profile yet. Ask an admin to add you.'));
  // Round 10: a deactivated account is signed out on its next request (its token may still be valid for a while).
  if (rows[0].deactivated_at) return next(new HttpError(401, 'This account has been deactivated. Ask an admin if this is a mistake.'));
  if (rows[0].role === 'head') return next(new HttpError(403, 'This account is no longer used. Sign in as an admin instead.'));
  const { deactivated_at: _d, ...profile } = rows[0];

  const user = profile as AuthUser;
  profileCache.set(userId, { user, until: Date.now() + PROFILE_TTL_MS });
  req.user = user;
  next();
};

/**
 * Profiles change rarely (role and scope are set when a user is created), so each one is kept for a
 * minute instead of read on every request. Cleared whenever profiles are written (user creation, demo reset).
 */
const PROFILE_TTL_MS = 60_000;
const profileCache = new Map<string, { user: AuthUser; until: number }>();
export function clearProfileCache() {
  profileCache.clear();
}

/** Allows only the given roles. Use after requireAuth. */
export const requireRole =
  (...roles: Role[]): RequestHandler =>
  (req, _res, next) => {
    if (!req.user) return next(new HttpError(401, 'Sign in to continue.'));
    if (!roles.includes(req.user.role)) return next(new HttpError(403, 'You do not have access to this page.'));
    next();
  };
