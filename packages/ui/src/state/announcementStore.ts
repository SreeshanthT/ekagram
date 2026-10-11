import { create } from 'zustand'
import type { ShownAnnouncement } from '@ekagram/contract/constants'
import { platform } from '../platform'

/** How often they're asked for again: a maintenance notice should reach a running app soon. */
export const ANNOUNCEMENT_POLL_MS = 10 * 60_000
const DISMISSED_KEY = 'ekagram.announcements.dismissed'
/** Enough for every announcement a device could still be sent; the oldest go first. */
const DISMISSED_MAX = 100

const readDismissed = (): string[] => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '[]')
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}
const writeDismissed = (ids: string[]) => {
  try {
    localStorage.setItem(DISMISSED_KEY, JSON.stringify(ids))
  } catch {
    // Private mode or full: dismissed for this run only.
  }
}

interface AnnouncementState {
  /** What the server sent, not yet dismissed on this device. */
  shown: ShownAnnouncement[]
  dismissed: string[]
  /** Reads them now and every ANNOUNCEMENT_POLL_MS; returns the stop. */
  start(): () => void
  refresh(): Promise<void>
  dismiss(id: string): void
}

/**
 * Announcements (#160). The server decides which reach this app and account; this keeps the ones
 * not dismissed on this device (a dismissal is per device: the same notice can show once on each).
 * When the server can't be reached, what's showing stays.
 */
export const useAnnouncements = create<AnnouncementState>((set, get) => ({
  shown: [],
  dismissed: readDismissed(),

  async refresh() {
    const all = await platform.app.announcements().catch(() => null)
    if (!all) return
    const { dismissed } = get()
    set({ shown: all.filter((a) => !dismissed.includes(a.id)) })
  },

  dismiss(id) {
    const dismissed = [...get().dismissed.filter((d) => d !== id), id].slice(-DISMISSED_MAX)
    writeDismissed(dismissed)
    set({ dismissed, shown: get().shown.filter((a) => a.id !== id) })
  },

  start() {
    void get().refresh()
    const timer = setInterval(() => void get().refresh(), ANNOUNCEMENT_POLL_MS)
    return () => clearInterval(timer)
  }
}))
