import { API_URL, ApiError, api } from './api'

export interface Admin {
  id: string
  email: string
  name: string
  stepUpUntil: string | null
}

/** Who's here: an admin, someone signed in who isn't one, or nobody. */
export type Session = { kind: 'admin'; admin: Admin } | { kind: 'not_admin' } | { kind: 'signed_out' }

export async function loadSession(): Promise<Session> {
  try {
    return { kind: 'admin', admin: await api.get<Admin>('/admin/me') }
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return { kind: 'signed_out' }
    if (err instanceof ApiError && err.status === 403) return { kind: 'not_admin' }
    throw err
  }
}

/** Signs in with email and password (Better Auth); the API sets the session cookie. */
export async function signIn(email: string, password: string): Promise<{ ok: true } | { ok: false; message: string }> {
  let res: Response
  try {
    res = await fetch(`${API_URL}/auth/sign-in/email`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password })
    })
  } catch {
    return { ok: false, message: 'Can’t reach the Ekagram API.' }
  }
  if (res.ok) return { ok: true }
  if (res.status === 401 || res.status === 403) return { ok: false, message: 'That email and password don’t match.' }
  if (res.status === 429) return { ok: false, message: 'Too many attempts. Wait a minute and try again.' }
  return { ok: false, message: 'Something went wrong. Try again in a moment.' }
}

export async function signOut(): Promise<void> {
  await fetch(`${API_URL}/auth/sign-out`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: '{}'
  }).catch(() => {})
}
