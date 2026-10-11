import { create } from 'zustand'
import type { ShownAnnouncement } from '@ekagram/contract/constants'
import { platform } from '../platform'

/** How often they're asked for again: a maintenance notice should reach a running app soon. */
export const ANNOUNCEMENT_POLL_MS = 10 * 60_000
/** A burst of reasons to ask (start-up, the account's status and then its plan arriving) is one ask. */
export const ANNOUNCEMENT_SETTLE_MS = 1500
const DISMISSED_KEY = 'ekagram.announcements.dismissed'
/** Enough for every announcement a device could still be sent; the oldest go first. */
const DISMISSED_MAX = 100

/** A dismissal is of one version: an announcement edited since (a corrected time) shows again. */
const keyOf = (a: ShownAnnouncement) => `${a.id}@${a.version}`

const readDismissed = (): string[] => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '[]')
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}
const writeDismissed = (keys: string[]) => {
  try {
    localStorage.setItem(DISMISSED_KEY, JSON.stringify(keys))
  } catch {
    // Private mode or full: dismissed for this run only.
  }
}

interface AnnouncementState {
  /** What the server sent, not yet dismissed on this device. */
  shown: ShownAnnouncement[]
  dismissed: string[]
  /** Asks now (settled) and every ANNOUNCEMENT_POLL_MS; returns the stop. */
  start(): () => void
  /** Asks the server, after ANNOUNCEMENT_SETTLE_MS without another reason to. */
  requestRefresh(): void
  /** The account or its plan changed: what was shown was for someone else, so it goes now. */
  audienceChanged(): void
  refresh(): Promise<void>
  dismiss(announcement: ShownAnnouncement): void
}

let settle: ReturnType<typeof setTimeout> | null = null
/** Which ask is the newest: an older one answering late mustn't overwrite it. */
let latest = 0

/**
 * Announcements (#160). The server decides which reach this app and account; this keeps the ones
 * not dismissed on this device (a dismissal is per device: the same notice can show once on each).
 * When the server can't be reached, what's showing stays.
 */
export const useAnnouncements = create<AnnouncementState>((set, get) => ({
  shown: [],
  dismissed: readDismissed(),

  async refresh() {
    const ask = ++latest
    const all = await platform.app.announcements().catch(() => null)
    if (!all || ask !== latest) return
    const { dismissed } = get()
    set({ shown: all.filter((a) => !dismissed.includes(keyOf(a))) })
  },

  requestRefresh() {
    if (settle) clearTimeout(settle)
    settle = setTimeout(() => {
      settle = null
      void get().refresh()
    }, ANNOUNCEMENT_SETTLE_MS)
  },

  audienceChanged() {
    // Any ask in flight was for the previous audience.
    latest++
    set({ shown: [] })
    get().requestRefresh()
  },

  dismiss(announcement) {
    const key = keyOf(announcement)
    const dismissed = [...get().dismissed.filter((d) => d !== key), key].slice(-DISMISSED_MAX)
    writeDismissed(dismissed)
    set({ dismissed, shown: get().shown.filter((a) => a.id !== announcement.id) })
  },

  start() {
    get().requestRefresh()
    const timer = setInterval(() => void get().refresh(), ANNOUNCEMENT_POLL_MS)
    return () => {
      clearInterval(timer)
      if (settle) clearTimeout(settle)
      settle = null
    }
  }
}))
