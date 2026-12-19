import { readFileSync } from 'node:fs'
import { defineConfig } from '@playwright/test'

// Round 2 P2: browser tests save drafts and submit work through the API, so the API's database must not be the live
// one by accident. The local API reads server/.env; refuse when that is the prod project unless ALLOW_SHARED_DB_TESTS=1.
{
  let env = ''
  try {
    env = readFileSync(new URL('../server/.env', import.meta.url), 'utf8')
  } catch {
    /* no local server env: the API is somewhere else, the server-side guard covers it */
  }
  const prodRefs = (process.env.PROD_SUPABASE_REFS ?? 'ankilaszgsnbttpgnnzw').split(',').map((x) => x.trim()).filter(Boolean)
  const ref = env.match(/^SUPABASE_URL=https?:\/\/([a-z0-9]+)\./im)?.[1] ?? ''
  if (prodRefs.includes(ref) && process.env.ALLOW_SHARED_DB_TESTS !== '1') {
    throw new Error(`Refusing to run: server/.env points at the live project (${ref}). Use a test project, or set ALLOW_SHARED_DB_TESTS=1 on purpose.`)
  }
}

// Browser tests against a running client and API (they are not started here):
//   API:    AI_MOCK=1 PORT=4011 npm start -w server
//   client: VITE_API_URL=http://localhost:4011 npm run dev -w client -- --port 5174
//   tests:  E2E_BASE=http://localhost:5174 E2E_API=http://localhost:4011 npm run test:e2e -w client
// PW_CHROMIUM may point at an already installed Chromium (instead of `npx playwright install chromium`).
export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: process.env.E2E_BASE ?? 'http://localhost:5174',
    viewport: { width: 1366, height: 768 },
    launchOptions: process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {},
  },
})
