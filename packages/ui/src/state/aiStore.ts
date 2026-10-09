import { create } from 'zustand'
import type { AccountFailure, AiStatus } from '@ekagram/contract'
import type { AiRunResult } from '@ekagram/contract/ai-stream'
import { i18n } from '../i18n'
import { platform } from '../platform'
import { useToastStore } from './toastStore'

// The AI assistant's state in the app (#151): whether it's available and agreed to, and the consent
// question. A feature calls ensureConsent() before its first request: it asks (once, through the
// consent dialog the App renders) and resolves with whether the person agreed.

interface AiStore {
  status: AiStatus | null
  /** Why the status couldn't be read (signed out, offline). */
  failure: AccountFailure | null
  /** The consent question being asked, if any (the dialog answers it). */
  asking: { resolve: (agreed: boolean) => void } | null
  /** An answer is being saved: the dialog can't be dismissed meanwhile. */
  saving: boolean
  /** The browser says it's online (window online/offline events, watched once for the app). */
  online: boolean
  /** Reads the status; calls made while one is in flight share it. */
  load: () => Promise<AiStatus | null>
  /** Starts watching the connection (once): coming back online reads the status again. */
  watchConnection: () => void
  /** A request finished: what it did to the month's quota, without asking the server again. */
  counted: (result: AiRunResult) => void
  ensureConsent: () => Promise<boolean>
  answer: (agreed: boolean) => Promise<void>
  withdraw: () => Promise<boolean>
}

/** Failures that say nothing about whether AI is on: what was known stays, and it's read again soon. */
const TRANSIENT: AccountFailure[] = ['offline', 'unavailable', 'rate_limited']
const RETRY_MS = 30_000

let loading: Promise<AiStatus | null> | null = null
let retry: ReturnType<typeof setTimeout> | undefined
let watching = false

const failed = (reason: AccountFailure) => useToastStore.getState().pushError(i18n.t(`account.errors.${reason}`))

export const useAiStore = create<AiStore>((set, get) => ({
  status: null,
  failure: null,
  asking: null,
  saving: false,
  online: typeof navigator === 'undefined' || navigator.onLine,

  load: () => {
    loading ??= (async () => {
      try {
        // Signed out in the browser, the platform has no AI at all.
        const result = await platform.ai
          .status()
          .catch(() => ({ ok: false as const, reason: 'session_expired' as const }))
        if (!result.ok) {
          const transient = TRANSIENT.includes(result.reason)
          // Out of reach for now: what was last known stays (AI shown, disabled), and it's read again
          // shortly. Otherwise (signed out, say) it's gone.
          set({ status: transient ? get().status : null, failure: result.reason })
          if (transient && retry === undefined && get().status) {
            retry = setTimeout(() => {
              retry = undefined
              void get().load()
            }, RETRY_MS)
          }
          return null
        }
        set({ status: result.status, failure: null })
        return result.status
      } finally {
        loading = null
      }
    })()
    return loading
  },

  watchConnection: () => {
    if (watching || typeof window === 'undefined') return
    watching = true
    window.addEventListener('online', () => {
      set({ online: true })
      void get().load()
    })
    window.addEventListener('offline', () => set({ online: false }))
  },

  counted: (result) => {
    const status = get().status
    if (!status || status.quota.limit === null) return
    const { quota } = status
    // Used up: the server said so. Otherwise one more, for anything it answered (or was stopped
    // answering); a failure doesn't count.
    const used =
      !result.ok && result.reason === 'limit_reached'
        ? quota.limit!
        : result.ok ||
            (!result.ok &&
              (result.reason === 'cancelled' || result.reason === 'ai_invalid_output' || result.partial !== ''))
          ? quota.used + 1
          : quota.used
    if (used !== quota.used) set({ status: { ...status, quota: { ...quota, used } } })
  },

  ensureConsent: async () => {
    // Read afresh: the account, or the services content would go to, may have changed since.
    const status = await get().load()
    if (!status?.available) {
      if (get().failure) failed(get().failure!)
      return false
    }
    if (status.consented) return true
    // One question at a time: a later caller gets the same answer.
    return new Promise<boolean>((resolve) => {
      const pending = get().asking
      set({ asking: { resolve: pending ? (agreed) => (pending.resolve(agreed), resolve(agreed)) : resolve } })
    })
  },

  answer: async (agreed) => {
    if (get().saving || !get().asking) return
    let ok = agreed
    if (agreed) {
      set({ saving: true })
      // Exactly the services the person was shown: if that's no longer what the server would use, it
      // refuses, and the question is asked again with the new list.
      const shown = get().status?.processors.map((p) => p.id) ?? []
      const result = await platform.ai.giveConsent(shown)
      // Saved or not, read the status again: after a refusal the dialog shows the current list.
      await get().load()
      set({ saving: false })
      if (!result.ok) {
        // The question stays open, to try again or decline.
        failed(result.reason)
        return
      }
      ok = true
    }
    // Whoever is waiting now (including anyone who asked while this was saving).
    const waiting = get().asking
    set({ asking: null })
    waiting?.resolve(ok)
  },

  withdraw: async () => {
    const result = await platform.ai.withdrawConsent()
    if (!result.ok) {
      failed(result.reason)
      return false
    }
    await get().load()
    return true
  }
}))
