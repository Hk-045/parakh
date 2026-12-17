import { createClient } from '@supabase/supabase-js';
import { env } from '../env.js';

// Service-role client: bypasses RLS. Server only, never sent to the browser.
export const supabaseAdmin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});
