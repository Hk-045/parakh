# Parakh

AI-assisted assignment evaluation for PW Skills and IOI: code verifies the facts (SQL runs, Excel formulas, notebook outputs), then Claude grades against the rubric with evidence, and faculty review and release.

> Work in progress (hackathon build).

## Structure

- `client/`: React + Vite + TypeScript frontend (deployed on Vercel)
- `server/`: Node + Express + TypeScript API and job worker (deployed on Render)
- `supabase/migrations/`: Postgres schema (RLS enabled on every table; all data access goes through the API)

## Local setup

1. Copy `server/.env.example` to `server/.env` and `client/.env.example` to `client/.env`, then fill in the values.
2. `npm install`
3. `npm run dev:server` and `npm run dev:client`

More steps (migrations, seed, demo accounts) are added as they are built.

## Database

```
npm run db:migrate -w server     # applies supabase/migrations/*.sql once each
npm run db:check-rls -w server   # proves anon key is blocked on every table and the server can read
```

`DATABASE_URL` is the Supabase "Session pooler" connection string. `SUPABASE_SERVICE_ROLE_KEY` must be the **secret** key (`sb_secret_…`), never the publishable one.
