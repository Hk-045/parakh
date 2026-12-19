import { useEffect, useState } from 'react';
import { api } from '../api.js';

export default function Todos({ onLogout }) {
  const [todos, setTodos] = useState([]);
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function load() {
    try {
      setTodos(await api('/todos'));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { load(); }, []);

  async function run(fn) {
    setError('');
    try { await fn(); await load(); } catch (err) { setError(err.message); }
  }

  const add = (e) => {
    e.preventDefault();
    run(async () => {
      await api('/todos', { method: 'POST', body: { title, due_date: due || null } });
      setTitle('');
      setDue('');
    });
  };

  return (
    <main>
      <header><h1>My tasks</h1><button onClick={onLogout}>Log out</button></header>
      <form onSubmit={add}>
        <input placeholder="New task" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} />
        <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        <button>Add</button>
      </form>
      {error && <p role="alert">{error}</p>}
      {loading ? <p>Loading...</p> : todos.length === 0 ? <p>No tasks yet. Add your first one above.</p> : (
        <ul>
          {todos.map((t) => (
            <li key={t.id}>
              <input type="checkbox" checked={t.status === 'done'}
                onChange={() => run(() => api(`/todos/${t.id}`, { method: 'PATCH', body: { status: t.status === 'done' ? 'open' : 'done' } }))} />
              <span>{t.title}</span> {t.due_date && <small>due {t.due_date}</small>}
              <button onClick={() => run(() => api(`/todos/${t.id}`, { method: 'DELETE' }))}>Delete</button>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
