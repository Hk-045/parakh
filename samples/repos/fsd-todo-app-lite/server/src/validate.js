const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function validateCredentials({ email, password } = {}) {
  if (typeof email !== 'string' || !EMAIL.test(email)) return 'Enter a valid email.';
  if (typeof password !== 'string' || password.length < 8) return 'Password must be at least 8 characters.';
  return null;
}
