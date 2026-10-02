import { useEffect, useState } from 'react'
import { configurePlatform, type PlatformApi } from '@ekagram/ui'

/** The platform this page configured for the shared app, and whose (local mode, or which account). */
let configured: { identity: string; platform: PlatformApi } | null = null

/**
 * Opens and configures the platform the shared app runs on. The UI's stores subscribe to the platform
 * once per page and keep its data, so a page that already showed one identity's app (signed out, or
 * another account) reloads instead of switching under them: signing in or out with the app open.
 */
export function useAppPlatform(identity: string, open: () => Promise<PlatformApi>) {
  const [state, setState] = useState<'opening' | 'ready' | 'failed'>('opening')

  useEffect(() => {
    if (configured && configured.identity !== identity) {
      window.location.reload()
      return
    }
    let cancelled = false
    open()
      .then((platform) => {
        configured = { identity, platform }
        configurePlatform(platform)
        if (!cancelled) setState('ready')
      })
      .catch((err) => {
        // IndexedDB can be unavailable (some private windows, storage disabled or full).
        console.error('Could not open storage for the app', err)
        if (!cancelled) setState('failed')
      })
    return () => {
      cancelled = true
    }
  }, [identity, open])

  return state
}
