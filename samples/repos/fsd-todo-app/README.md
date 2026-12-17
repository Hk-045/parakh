# Todo app (React + Express)

A small full-stack task manager: sign up, log in, and create, list, update and delete your own tasks.

## Features
- Register and login with **bcrypt-hashed passwords** and **JWT** auth
- Tasks API (`/api/todos`) with full CRUD, scoped to the logged-in user
- Input validation with clear 400 errors; a central error handler
- React client with login, task list and task form, loading and error states

## Project structure
```
client/   React (Vite) frontend
server/   Express API, SQLite database
```

## Run it locally
```bash
# 1. API
cd server
cp .env.example .env        # then set JWT_SECRET to any long random string
npm install
npm run dev                 # http://localhost:4000

# 2. Client (new terminal)
cd client
npm install
npm run dev                 # http://localhost:5173
```

## API
| Method | Path | Body | Notes |
|---|---|---|---|
| POST | /api/auth/register | `{ email, password }` | password at least 8 chars |
| POST | /api/auth/login | `{ email, password }` | returns `{ token }` |
| GET | /api/todos | | your tasks |
| POST | /api/todos | `{ title, due_date?, status? }` | |
| PATCH | /api/todos/:id | any of the fields | 404 if not yours |
| DELETE | /api/todos/:id | | 204 |

Send `Authorization: Bearer <token>` on every `/api/todos` call.
