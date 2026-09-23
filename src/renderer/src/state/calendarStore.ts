import { create } from 'zustand'
import type { CalendarStatus } from '@shared/types'
import { platform } from '../adapters/electronAdapter'
import { useToastStore } from './toastStore'
import { i18n } from '../i18n'

interface CalendarStore {
  status: CalendarStatus
  loaded: boolean
  connecting: boolean
  syncing: boolean
  load: () => Promise<void>
  connect: () => Promise<void>
  disconnect: () => Promise<void>
  syncNow: () => Promise<void>
}

const IDLE_STATUS: CalendarStatus = { connected: false, calendarName: null, lastSyncedAt: null, syncing: false }

export const useCalendarStore = create<CalendarStore>((set) => ({
  status: IDLE_STATUS,
  loaded: false,
  connecting: false,
  syncing: false,

  load: async () => {
    try {
      const status = await platform.calendar.getStatus()
      set({ status, loaded: true })
    } catch (err) {
      console.error('Failed to load calendar status', err)
      set({ loaded: true })
    }
  },

  connect: async () => {
    set({ connecting: true })
    try {
      const status = await platform.calendar.connect()
      set({ status })
    } catch (err) {
      console.error('Failed to connect Google Calendar', err)
      useToastStore.getState().pushError(err instanceof Error ? err.message : i18n.t('errors.calendarConnect'))
    } finally {
      set({ connecting: false })
    }
  },

  disconnect: async () => {
    try {
      const status = await platform.calendar.disconnect()
      set({ status })
    } catch (err) {
      console.error('Failed to disconnect Google Calendar', err)
      useToastStore.getState().pushError(i18n.t('errors.calendarDisconnect'))
    }
  },

  syncNow: async () => {
    set({ syncing: true })
    try {
      const result = await platform.calendar.syncNow()
      set({ status: result.status })
      if (result.error) useToastStore.getState().pushError(result.error)
    } catch (err) {
      console.error('Failed to sync Google Calendar', err)
      useToastStore.getState().pushError(i18n.t('errors.calendarSync'))
    } finally {
      set({ syncing: false })
    }
  }
}))
