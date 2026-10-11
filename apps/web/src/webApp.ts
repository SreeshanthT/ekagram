import { readAnnouncements, readRemoteConfig } from '@ekagram/contract/constants'
import type { PlatformApi } from '@ekagram/ui'
import { API_URL, APP_VERSION } from './config'

/** The web app's \`app\` platform piece (#159), signed in or not: GET /config needs no account. */
export const webApp: PlatformApi['app'] = {
  info: async () => ({ platform: 'web', version: APP_VERSION }),
  update: async () => {
    // A plain reload keeps the old service worker, which serves the old app (registerType: 'prompt').
    const registration = await navigator.serviceWorker?.getRegistration().catch(() => undefined)
    await registration?.update().catch(() => {})
    const waiting = registration?.waiting
    if (waiting) {
      navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true })
      waiting.postMessage({ type: 'SKIP_WAITING' })
      return
    }
    window.location.reload()
  },
  remoteConfig: async () => {
    try {
      const res = await fetch(`${API_URL}/config`, { signal: AbortSignal.timeout(10_000) })
      return res.ok ? readRemoteConfig(await res.json()) : null
    } catch {
      return null
    }
  },
  announcements: async () => {
    try {
      // The session cookie, if any, narrows them to the account's plan.
      const res = await fetch(`${API_URL}/announcements?platform=web`, {
        credentials: 'include',
        signal: AbortSignal.timeout(10_000)
      })
      return res.ok ? readAnnouncements(await res.json()) : null
    } catch {
      return null
    }
  }
}
