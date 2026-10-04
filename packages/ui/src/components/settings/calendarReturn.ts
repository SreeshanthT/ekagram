import type { CalendarConnectOutcome } from '@ekagram/contract'

// Coming back from Google's consent page (#146): the web app's page is reopened with Google's answer
// (?calendar_state=…&calendar_code=…, to finish) or an outcome (?calendar=cancelled, …). The app opens
// Settings, where the Google Calendar card finishes connecting and says how it went.

export type CalendarReturn = { finish: { state: string; code: string } } | { outcome: CalendarConnectOutcome }

const OUTCOMES = new Set<string>(['connected', 'cancelled', 'missing_permission', 'expired', 'failed'])
const PARAMS = ['calendar', 'calendar_state', 'calendar_code']

let pending: CalendarReturn | null = null

/** Reads (and removes from the address) what the page was opened with; null if nothing. */
export function takeCalendarReturn(): CalendarReturn | null {
  if (typeof window === 'undefined') return null
  const url = new URL(window.location.href)
  if (!PARAMS.some((p) => url.searchParams.has(p))) return null
  const state = url.searchParams.get('calendar_state')
  const code = url.searchParams.get('calendar_code')
  const outcome = url.searchParams.get('calendar') ?? ''
  for (const p of PARAMS) url.searchParams.delete(p)
  window.history.replaceState(window.history.state, '', url.toString())
  focusAccount = true
  pending =
    state && code
      ? { finish: { state, code } }
      : { outcome: OUTCOMES.has(outcome) ? (outcome as CalendarConnectOutcome) : 'failed' }
  return pending
}

let focusAccount = false

/** Whether Settings should open on Account, to show the outcome: once per return. */
export function claimAccountFocus(): boolean {
  const focus = focusAccount
  focusAccount = false
  return focus
}

/** What the card should finish or show, once. */
export function claimCalendarReturn(): CalendarReturn | null {
  const claimed = pending
  pending = null
  return claimed
}
