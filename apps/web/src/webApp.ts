import { readRemoteConfig } from '@ekagram/contract/constants'
import type { PlatformApi } from '@ekagram/ui'
import { API_URL, APP_VERSION } from './config'

/** The web app's \`app\` platform piece (#159), signed in or not: GET /config needs no account. */
export const webApp: PlatformApi['app'] = {
  info: async () => ({ platform: 'web', version: APP_VERSION }),
  remoteConfig: async () => {
    try {
      const res = await fetch(`${API_URL}/config`, { signal: AbortSignal.timeout(10_000) })
      return res.ok ? readRemoteConfig(await res.json()) : null
    } catch {
      return null
    }
  }
}
