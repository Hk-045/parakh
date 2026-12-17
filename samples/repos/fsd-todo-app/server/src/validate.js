const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function validateCredentials({ email, password } = {}) {
  if (typeof email !== 'string' || !EMAIL.test(email)) return 'Enter a valid email.';
  if (typeof password !== 'string' || password.length < 8) return 'Password must be at least 8 characters.';
  return null;
}

/** partial = true for PATCH (every field optional). */
export function validateTodo(body = {}, partial = false) {
  const { title, due_date, status } = body;
  if (!partial || title !== undefined) {
    if (typeof title !== 'string' || !title.trim()) return 'Title is required.';
    if (title.length > 200) return 'Title must be at most 200 characters.';
  }
  if (due_date !== undefined && due_date !== null && !DATE.test(due_date)) return 'due_date must look like 2025-01-31.';
  if (status !== undefined && !['open', 'done'].includes(status)) return 'status must be "open" or "done".';
  return null;
}
