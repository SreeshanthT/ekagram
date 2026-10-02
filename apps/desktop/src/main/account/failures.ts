import type { AccountFailure } from '@ekagram/contract'

/** What an HTTP status means for any account request. A 401 is left to the caller: on sign-in it
 *  means wrong credentials, elsewhere an expired or revoked session. */
export function statusFailure(status: number): AccountFailure {
  if (status === 429) return 'rate_limited'
  if (status === 400 || status === 422) return 'invalid_input'
  return 'unavailable'
}
