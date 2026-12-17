import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { db } from '../db.js';
import { validateCredentials } from '../validate.js';

const router = Router();
const sign = (userId) => jwt.sign({ sub: userId }, process.env.JWT_SECRET, { expiresIn: '7d' });

router.post('/register', async (req, res, next) => {
  try {
    const problem = validateCredentials(req.body);
    if (problem) return res.status(400).json({ error: problem });
    const email = req.body.email.toLowerCase();
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }
    const hash = await bcrypt.hash(req.body.password, 10);
    const { lastInsertRowid } = db.prepare('INSERT INTO users (email, password_hash) VALUES (?, ?)').run(email, hash);
    res.status(201).json({ token: sign(Number(lastInsertRowid)) });
  } catch (err) {
    next(err);
  }
});

router.post('/login', async (req, res, next) => {
  try {
    const problem = validateCredentials(req.body);
    if (problem) return res.status(400).json({ error: problem });
    const user = db.prepare('SELECT id, password_hash FROM users WHERE email = ?').get(req.body.email.toLowerCase());
    const ok = user && (await bcrypt.compare(req.body.password, user.password_hash));
    if (!ok) return res.status(401).json({ error: 'Wrong email or password.' });
    res.json({ token: sign(user.id) });
  } catch (err) {
    next(err);
  }
});

export default router;
