import { createClient } from '@supabase/supabase-js'

// Anon (publishable) key: used ONLY for Supabase Auth (sign in / out / session).
// Tables are locked with RLS; all data comes from our API (see lib/api.ts).
const url = import.meta.env.VITE_SUPABASE_URL as string
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string

if (!url || !anonKey) {
  console.error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY (see client/.env.example)')
}

export const supabase = createClient(url, anonKey, {
  auth: { persistSession: true, autoRefreshToken: true },
})
