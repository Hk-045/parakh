import { defineConfig } from '@playwright/test'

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
