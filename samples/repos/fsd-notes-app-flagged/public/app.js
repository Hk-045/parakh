const list = document.getElementById('list');

async function load() {
  const notes = await fetch('/api/notes').then((r) => r.json());
  list.innerHTML = '';
  for (const n of notes) {
    const li = document.createElement('li');
    li.textContent = `${n.title}: ${n.body}`;
    const del = document.createElement('button');
    del.textContent = 'Delete';
    del.onclick = async () => { await fetch(`/api/notes/${n.id}`, { method: 'DELETE' }); load(); };
    li.append(' ', del);
    list.append(li);
  }
}

document.getElementById('new').onsubmit = async (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  await fetch('/api/notes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: form.get('title'), body: form.get('body') }),
  });
  e.target.reset();
  load();
};

load();
