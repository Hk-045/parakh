import { Router } from 'express';
import { db } from '../db.js';
import { validateTodo } from '../validate.js';

const router = Router();
const findOwn = (id, userId) => db.prepare('SELECT * FROM todos WHERE id = ? AND user_id = ?').get(id, userId);

router.get('/', (req, res) => {
  const rows = db.prepare('SELECT * FROM todos WHERE user_id = ? ORDER BY status, due_date IS NULL, due_date').all(req.userId);
  res.json(rows);
});

router.post('/', (req, res) => {
  const problem = validateTodo(req.body);
  if (problem) return res.status(400).json({ error: problem });
  const { title, due_date = null, status = 'open' } = req.body;
  const { lastInsertRowid } = db
    .prepare('INSERT INTO todos (user_id, title, due_date, status) VALUES (?, ?, ?, ?)')
    .run(req.userId, title.trim(), due_date, status);
  res.status(201).json(findOwn(lastInsertRowid, req.userId));
});

router.patch('/:id', (req, res) => {
  const todo = findOwn(req.params.id, req.userId);
  if (!todo) return res.status(404).json({ error: 'Task not found.' });
  const problem = validateTodo(req.body, true);
  if (problem) return res.status(400).json({ error: problem });
  const next = { ...todo, ...req.body };
  db.prepare('UPDATE todos SET title = ?, due_date = ?, status = ? WHERE id = ?').run(next.title.trim(), next.due_date, next.status, todo.id);
  res.json(findOwn(todo.id, req.userId));
});

router.delete('/:id', (req, res) => {
  const { changes } = db.prepare('DELETE FROM todos WHERE id = ? AND user_id = ?').run(req.params.id, req.userId);
  if (!changes) return res.status(404).json({ error: 'Task not found.' });
  res.status(204).end();
});

export default router;
