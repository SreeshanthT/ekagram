// Coming back from Google's consent page (#146): the web app's page is reopened with
// ?calendar=<outcome>. The app opens Settings, where the Google Calendar card says how it went.

export type CalendarReturn = 'connected' | 'cancelled' | 'missing_permission' | 'expired' | 'failed'

const OUTCOMES: CalendarReturn[] = ['connected', 'cancelled', 'missing_permission', 'expired', 'failed']

let pending: CalendarReturn | null = null

/** Reads (and removes from the address) the outcome the page was opened with; null if none. */
export function takeCalendarReturn(): CalendarReturn | null {
  if (typeof window === 'undefined') return null
  const url = new URL(window.location.href)
  const outcome = url.searchParams.get('calendar')
  if (outcome === null) return null
  url.searchParams.delete('calendar')
  window.history.replaceState(window.history.state, '', url.toString())
  pending = OUTCOMES.includes(outcome as CalendarReturn) ? (outcome as CalendarReturn) : 'failed'
  return pending
}

/** The outcome for the card to show, once. */
export function claimCalendarReturn(): CalendarReturn | null {
  const outcome = pending
  pending = null
  return outcome
}
