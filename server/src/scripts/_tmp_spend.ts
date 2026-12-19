import { pool } from '../lib/db.js';
const r = await pool.query(`select coalesce(sum(cost_usd),0)::float s from ai_usage where created_at >= (date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')`);
console.log('IST today $', r.rows[0].s.toFixed(2)); await pool.end();
