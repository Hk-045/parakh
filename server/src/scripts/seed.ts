// Run: npm run seed -w server  (safe to run again: resets only demo data)
import { pool } from '../lib/db.js';
import { resetDemoData } from '../seed/seed.js';

resetDemoData()
  .then((s) => {
    console.log('Demo data reset:', s);
  })
  .catch((err) => {
    console.error('Seed failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
