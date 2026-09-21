import { create } from 'zustand'
import { useTimerStore } from './timerStore'

export interface ToastItem {
  id: string
  message: string
}

interface ToastStore {
  toasts: ToastItem[]
  pushError: (message: string) => void
  dismiss: (id: string) => void
}

const AUTO_DISMISS_MS = 5000

export const useToastStore = create<ToastStore>((set, get) => ({
  toasts: [],

  // Focus mode: Ekagram shouldn't interrupt its own session with an error toast popping up -
  // the underlying failure already went to console.error at the call site regardless.
  pushError: (message) => {
    if (useTimerStore.getState().state.status === 'running') return
    const id = crypto.randomUUID()
    set((state) => ({ toasts: [...state.toasts, { id, message }] }))
    setTimeout(() => get().dismiss(id), AUTO_DISMISS_MS)
  },

  dismiss: (id) => set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }))
}))
