import { create } from 'zustand'
import { platform } from '../adapters/electronAdapter'

interface OnboardingStore {
  // Defaults true (not false) so an existing user never sees the walkthrough flash on screen
  // for a moment before load() resolves and corrects it - only a real "not completed" read
  // should ever reveal it.
  completed: boolean
  loaded: boolean
  load: () => Promise<void>
  complete: () => Promise<void>
}

export const useOnboardingStore = create<OnboardingStore>((set) => ({
  completed: true,
  loaded: false,

  load: async () => {
    try {
      const completed = await platform.onboarding.getCompleted()
      set({ completed, loaded: true })
    } catch (err) {
      console.error('Failed to load onboarding state', err)
      set({ loaded: true })
    }
  },

  complete: async () => {
    set({ completed: true })
    try {
      await platform.onboarding.complete()
    } catch (err) {
      console.error('Failed to persist onboarding completion', err)
    }
  }
}))
