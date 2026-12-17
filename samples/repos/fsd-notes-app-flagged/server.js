import express from 'express';

const app = express();
app.use(express.json());
app.use(express.static('public'));

let notes = [];
let nextId = 1;

app.get('/api/notes', (_req, res) => res.json(notes));

app.post('/api/notes', (req, res) => {
  const { title, body = '' } = req.body || {};
  if (!title) return res.status(400).json({ error: 'Title is required' });
  const note = { id: nextId++, title, body, updatedAt: new Date().toISOString() };
  notes.push(note);
  res.status(201).json(note);
});

app.put('/api/notes/:id', (req, res) => {
  const note = notes.find((n) => n.id === Number(req.params.id));
  if (!note) return res.status(404).json({ error: 'Not found' });
  Object.assign(note, req.body, { updatedAt: new Date().toISOString() });
  res.json(note);
});

app.delete('/api/notes/:id', (req, res) => {
  notes = notes.filter((n) => n.id !== Number(req.params.id));
  res.status(204).end();
});

app.listen(3000, () => console.log('Notes on http://localhost:3000'));
