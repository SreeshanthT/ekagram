import type { AccountFailure } from './device-account'

// What a failed account request means, for every client (desktop main process, web). Exposed as
// `@ekagram/contract/auth`: no zod, so UI bundles can use it. Keep this module free of runtime imports.

/** What an HTTP status means for any account request. A 401 is left to the caller: on sign-in it
 *  means wrong credentials, elsewhere an expired or revoked session. */
export function statusFailure(status: number): AccountFailure {
  if (status === 429) return 'rate_limited'
  if (status === 400 || status === 422) return 'invalid_input'
  return 'unavailable'
}

/** Better Auth's error codes (the `code` in its error bodies) mapped to what the UI explains; the
 *  rest by status. */
export function authFailure(status: number, code: string | undefined): AccountFailure {
  if (code === 'EMAIL_NOT_VERIFIED') return 'email_not_verified'
  if (code === 'USER_ALREADY_EXISTS' || code === 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL') return 'email_taken'
  // On sign-in, a 401 means the email and password don't match.
  if (status === 401 || code === 'INVALID_EMAIL_OR_PASSWORD') return 'invalid_credentials'
  return statusFailure(status)
}
