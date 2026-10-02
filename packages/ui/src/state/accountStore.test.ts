import { afterEach, describe, expect, it } from 'vitest'
import type { AccountStatus } from '@ekagram/contract'
import { configurePlatform, type PlatformApi } from '../platform'
import { useAccountStore } from './accountStore'
import { useToastStore } from './toastStore'

/** A platform whose account status the test pushes, counting its subscriptions. */
function fakePlatform() {
  const listeners = new Set<(status: AccountStatus) => void>()
  const signedIn = (newlyHeld: number, held = newlyHeld): AccountStatus => ({
    user: { id: 'u1', email: 'a@example.com', name: 'A', deletionScheduledFor: null },
    sync: { state: 'idle', pending: 0, lastSyncedAt: null, error: null, upload: null },
    choice: null,
    plan: { entitlements: null, held, newlyHeld }
  })
  configurePlatform({
    capabilities: { accounts: true },
    account: {
      getStatus: async () => signedIn(0),
      onStatus: (listener: (status: AccountStatus) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
    }
  } as unknown as PlatformApi)
  return { listeners, push: (status: AccountStatus) => listeners.forEach((l) => l(status)), signedIn }
}

afterEach(() => {
  useToastStore.setState({ toasts: [] })
})

describe('account store', () => {
  it('announces records kept on this computer once per batch, however many places connect', async () => {
    const p = fakePlatform()
    // The app connects at startup; Settings connecting too must not add a second subscription.
    const disconnectApp = useAccountStore.getState().connect()
    const disconnectSettings = useAccountStore.getState().connect()
    expect(p.listeners.size).toBe(1)
    await Promise.resolve()

    p.push(p.signedIn(0))
    p.push(p.signedIn(3))
    // Status updates that don't hold anything new say nothing more.
    p.push(p.signedIn(3, 3))
    p.push(p.signedIn(3, 0))
    const toasts = useToastStore.getState().toasts
    expect(toasts).toHaveLength(1)
    expect(toasts[0].message).toMatch(/3 items on this computer only/)

    disconnectSettings()
    expect(p.listeners.size).toBe(1)
    disconnectApp()
    disconnectApp()
    expect(p.listeners.size).toBe(0)
  })
})
