import { create } from 'zustand'
import type { AccountFailure, AiStatus } from '@ekagram/contract'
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
  load: () => Promise<AiStatus | null>
  ensureConsent: () => Promise<boolean>
  answer: (agreed: boolean) => Promise<void>
  withdraw: () => Promise<boolean>
}

const failed = (reason: AccountFailure) => useToastStore.getState().pushError(i18n.t(`account.errors.${reason}`))

export const useAiStore = create<AiStore>((set, get) => ({
  status: null,
  failure: null,
  asking: null,
  saving: false,

  load: async () => {
    // Signed out in the browser, the platform has no AI at all.
    const result = await platform.ai.status().catch(() => ({ ok: false as const, reason: 'unavailable' as const }))
    if (!result.ok) {
      // Offline, what was last known stays (AI is shown, unavailable for now); otherwise it's gone.
      set({ status: result.reason === 'offline' ? get().status : null, failure: result.reason })
      return null
    }
    set({ status: result.status, failure: null })
    return result.status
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
