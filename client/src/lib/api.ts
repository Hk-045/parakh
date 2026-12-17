import { supabase } from './supabase'

export const API_URL = ((import.meta.env.VITE_API_URL as string) || 'http://localhost:4000').replace(/\/$/, '')

export class ApiError extends Error {
  status: number
  /** The server's JSON body, e.g. { error, checks } on a 422 */
  body: Record<string, unknown>
  constructor(status: number, message: string, body: Record<string, unknown> = {}) {
    super(message)
    this.status = status
    this.body = body
  }
}

/** Calls our API with the user's access token. Throws ApiError with a friendly message. */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  let res: Response
  try {
    res = await fetch(`${API_URL}/api${path}`, {
      ...init,
      headers: {
        ...(init.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...init.headers,
      },
    })
  } catch {
    throw new ApiError(0, "Couldn't reach the server. It may be waking up; try again in a few seconds.")
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, body.error || `Request failed (${res.status})`, body)
  return body as T
}

/** Raw response (for file downloads). Throws ApiError with the server's message on failure. */
export async function apiBlob(path: string): Promise<Blob> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  let res: Response
  try {
    res = await fetch(`${API_URL}/api${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
  } catch {
    throw new ApiError(0, "Couldn't reach the server. Try again in a few seconds.")
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new ApiError(res.status, body.error || `Request failed (${res.status})`)
  }
  return res.blob()
}

/** Saves text as a file download in the browser. */
export function downloadText(filename: string, text: string | Blob, type = 'text/plain') {
  const url = URL.createObjectURL(typeof text === 'string' ? new Blob([text], { type }) : text)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
