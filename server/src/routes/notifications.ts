import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../lib/db.js';
import { hideTest } from '../lib/testData.js';
import { HttpError, requireAuth } from '../middleware/auth.js';

/** The header bell (every role): latest 20 and the unread count, polled every 30 s. Only the caller's own rows. */
export const notificationsRouter = Router();
notificationsRouter.use('/notifications', requireAuth);

notificationsRouter.get('/notifications', async (req, res) => {
  const me = req.user!.id;
  const [items, unread] = await Promise.all([
    pool.query(`select id, type, title, link, read, created_at from public.notifications n where user_id = $1${hideTest('n')} order by created_at desc limit 20`, [me]),
    pool.query(`select count(*)::int as n from public.notifications n where user_id = $1 and not read${hideTest('n')}`, [me]),
  ]);
  res.json({ unread: unread.rows[0].n, items: items.rows });
});

notificationsRouter.post('/notifications/read-all', async (req, res) => {
  const { rowCount } = await pool.query(`update public.notifications set read = true where user_id = $1 and not read`, [req.user!.id]);
  res.json({ marked: rowCount });
});

notificationsRouter.post('/notifications/:id/read', async (req, res) => {
  const id = String(req.params.id);
  if (!z.string().uuid().safeParse(id).success) throw new HttpError(404, 'Notification not found.');
  // Someone else's notification looks exactly like a missing one.
  const { rowCount } = await pool.query(`update public.notifications set read = true where id = $1 and user_id = $2`, [id, req.user!.id]);
  if (!rowCount) throw new HttpError(404, 'Notification not found.');
  res.json({ read: true });
});
