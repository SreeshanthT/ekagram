import { create } from 'zustand'
import type { AccountFailure, AiStatus } from '@ekagram/contract'
import { platform } from '../platform'

// The AI assistant's state in the app (#151): whether it's available and agreed to, and the consent
// question. A feature calls ensureConsent() before its first request: it asks (once, through the
// consent dialog the App renders) and resolves with whether the person agreed.

interface AiStore {
  status: AiStatus | null
  /** Why the status couldn't be read (signed out, offline). */
  failure: AccountFailure | null
  /** The consent question being asked, if any (the dialog answers it). */
  asking: { resolve: (agreed: boolean) => void } | null
  load: () => Promise<AiStatus | null>
  ensureConsent: () => Promise<boolean>
  answer: (agreed: boolean) => Promise<void>
  withdraw: () => Promise<boolean>
}

export const useAiStore = create<AiStore>((set, get) => ({
  status: null,
  failure: null,
  asking: null,

  load: async () => {
    const result = await platform.ai.status()
    if (!result.ok) {
      set({ status: null, failure: result.reason })
      return null
    }
    set({ status: result.status, failure: null })
    return result.status
  },

  ensureConsent: async () => {
    const status = get().status ?? (await get().load())
    if (!status?.available) return false
    if (status.consented) return true
    // One question at a time: a second caller waits for the same answer.
    const pending = get().asking
    if (pending) {
      return new Promise<boolean>((resolve) => {
        const first = pending.resolve
        set({ asking: { resolve: (agreed) => (first(agreed), resolve(agreed)) } })
      })
    }
    return new Promise<boolean>((resolve) => set({ asking: { resolve } }))
  },

  answer: async (agreed) => {
    const asking = get().asking
    let ok = agreed
    if (agreed) {
      const result = await platform.ai.giveConsent()
      ok = result.ok
      if (result.ok) await get().load()
      else set({ failure: result.reason })
    }
    set({ asking: null })
    asking?.resolve(ok)
  },

  withdraw: async () => {
    const result = await platform.ai.withdrawConsent()
    if (!result.ok) {
      set({ failure: result.reason })
      return false
    }
    await get().load()
    return true
  }
}))
