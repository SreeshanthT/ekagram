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

/**
 * Emails a link to choose a password: to reset a forgotten one, or to set a first one on an account
 * made with Google (it has none, so it can't confirm sensitive changes). The link proves the inbox is
 * the admin's: a session alone can't give itself a password. The API answers the same whether or not
 * the address has an account.
 */
export async function requestPasswordLink(email: string): Promise<{ ok: true } | { ok: false; message: string }> {
  let res: Response
  try {
    res = await fetch(`${API_URL}/auth/request-password-reset`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, redirectTo: `${window.location.origin}/reset-password` })
    })
  } catch {
    return { ok: false, message: 'Can’t reach the Ekagram API.' }
  }
  if (res.ok) return { ok: true }
  if (res.status === 429) return { ok: false, message: 'Too many emails asked for. Wait a few minutes and try again.' }
  return { ok: false, message: 'Couldn’t send the email. Try again in a moment.' }
}

/** Sets the password from an emailed link's token. Every session is signed out, this one too. */
export async function setPasswordWithToken(
  token: string,
  newPassword: string
): Promise<{ ok: true } | { ok: false; expired: boolean; message: string }> {
  let res: Response
  try {
    res = await fetch(`${API_URL}/auth/reset-password`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, newPassword })
    })
  } catch {
    return { ok: false, expired: false, message: 'Can’t reach the Ekagram API.' }
  }
  if (res.ok) return { ok: true }
  const body = (await res.json().catch(() => null)) as { code?: string; message?: string } | null
  if (body?.code === 'INVALID_TOKEN') {
    return { ok: false, expired: true, message: 'This link has expired or was already used. Ask for a new one.' }
  }
  return { ok: false, expired: false, message: body?.message ?? 'Couldn’t set the password. Try again.' }
}
