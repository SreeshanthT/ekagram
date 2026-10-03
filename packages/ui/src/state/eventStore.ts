import { create } from 'zustand'
import type { CalendarEvent, EventUpdate, NewEvent } from '@ekagram/contract'
import { platform } from '../platform'
import { useToastStore } from './toastStore'
import { i18n } from '../i18n'

interface EventStore {
  /** Every live event as stored: series, one-off events and overrides (the calendar expands them). */
  events: CalendarEvent[]
  loaded: boolean
  loadFailed: boolean
  load: () => Promise<void>
  /** The new event, or null if it couldn't be saved (the user has been told). */
  addEvent: (input: NewEvent) => Promise<CalendarEvent | null>
  /** Shown at once; the saved copy replaces it when the platform answers, unless a newer edit has
   *  been made since. False if it couldn't be saved (the user has been told). */
  updateEvent: (id: string, updates: EventUpdate) => Promise<boolean>
  removeEvent: (id: string) => Promise<void>
}

const replace = (events: CalendarEvent[], event: CalendarEvent) => events.map((e) => (e.id === event.id ? event : e))

/** Per event: the number of the latest edit sent, and how many are still on their way (a saved copy,
 *  or a load, answering an older edit must not undo a newer one already shown). */
const latestEdit = new Map<string, number>()
const editsInFlight = new Map<string, number>()

export const useEventStore = create<EventStore>((set, get) => ({
  events: [],
  loaded: false,
  loadFailed: false,

  load: async () => {
    try {
      const loaded = await platform.events.getAll()
      set((state) => {
        const shown = new Map(state.events.map((e) => [e.id, e]))
        const events = loaded.map((e) => (editsInFlight.get(e.id) ? (shown.get(e.id) ?? e) : e))
        return { events, loaded: true, loadFailed: false }
      })
    } catch (err) {
      console.error('Failed to load events', err)
      set({ loadFailed: true })
      useToastStore.getState().pushError(i18n.t('errors.loadEvents'))
    }
  },

  addEvent: async (input) => {
    try {
      const event = await platform.events.create(input)
      set((state) => ({ events: [...state.events, event] }))
      return event
    } catch (err) {
      console.error('Failed to create event', err)
      useToastStore.getState().pushError(i18n.t('errors.saveEvent'))
      return null
    }
  },

  updateEvent: async (id, updates) => {
    const current = get().events.find((e) => e.id === id)
    if (!current) return false
    const edit = (latestEdit.get(id) ?? 0) + 1
    latestEdit.set(id, edit)
    editsInFlight.set(id, (editsInFlight.get(id) ?? 0) + 1)
    set((state) => ({ events: replace(state.events, { ...current, ...updates }) }))
    try {
      const saved = await platform.events.update(id, updates)
      if (!saved) set((state) => ({ events: state.events.filter((e) => e.id !== id) }))
      else if (latestEdit.get(id) === edit) set((state) => ({ events: replace(state.events, saved) }))
      return true
    } catch (err) {
      console.error('Failed to save event', err)
      useToastStore.getState().pushError(i18n.t('errors.saveEvent'))
      editsInFlight.set(id, 0)
      void get().load()
      return false
    } finally {
      editsInFlight.set(id, Math.max(0, (editsInFlight.get(id) ?? 1) - 1))
    }
  },

  removeEvent: async (id) => {
    try {
      await platform.events.delete(id)
      // A series takes its overrides with it; an override's occurrence leaves its series (exdates):
      // read back what the store did.
      await get().load()
    } catch (err) {
      console.error('Failed to delete event', err)
      useToastStore.getState().pushError(i18n.t('errors.deleteEvent'))
    }
  }
}))
