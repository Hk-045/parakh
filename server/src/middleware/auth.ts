import type { RequestHandler } from 'express';
import { pool } from '../lib/db.js';
import { supabaseAdmin } from '../lib/supabase.js';

export type Role = 'admin' | 'faculty' | 'student' | 'head';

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
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** Verifies the Supabase access token (Bearer) and loads the caller's profile into req.user. */
export const requireAuth: RequestHandler = async (req, _res, next) => {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return next(new HttpError(401, 'Please sign in.'));

  // getClaims verifies the JWT signature (locally via JWKS for asymmetric keys, otherwise via the Auth server).
  const { data, error } = await supabaseAdmin.auth.getClaims(token);
  const userId = data?.claims?.sub;
  if (error || !userId) return next(new HttpError(401, 'Your session has expired. Please sign in again.'));

  const { rows } = await pool.query<AuthUser>(
    `select id, email, name, role, head_scope, head_domain, is_demo from public.profiles where id = $1`,
    [userId],
  );
  if (rows.length === 0) return next(new HttpError(403, 'Your account has no Parakh profile yet. Ask an admin to add you.'));

  req.user = rows[0];
  next();
};

/** Allows only the given roles. Use after requireAuth. */
export const requireRole =
  (...roles: Role[]): RequestHandler =>
  (req, _res, next) => {
    if (!req.user) return next(new HttpError(401, 'Please sign in.'));
    if (!roles.includes(req.user.role)) return next(new HttpError(403, 'You do not have access to this page.'));
    next();
  };
