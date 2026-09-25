import { create } from 'zustand'
import type { NewSavedFilter, SavedFilter } from '@ekagram/contract'
import { platform } from '../adapters/electronAdapter'
import { useToastStore } from './toastStore'
import { i18n } from '../i18n'

interface FilterStore {
  filters: SavedFilter[]
  loaded: boolean
  load: () => Promise<void>
  addFilter: (input: NewSavedFilter) => Promise<void>
  removeFilter: (id: string) => Promise<void>
}

export const useFilterStore = create<FilterStore>((set) => ({
  filters: [],
  loaded: false,

  load: async () => {
    try {
      const filters = await platform.filters.getAll()
      set({ filters, loaded: true })
    } catch (err) {
      console.error('Failed to load saved filters', err)
      useToastStore.getState().pushError(i18n.t('errors.loadFilters'))
    }
  },

  addFilter: async (input) => {
    try {
      const filter = await platform.filters.create(input)
      set((state) => ({ filters: [...state.filters, filter] }))
    } catch (err) {
      console.error('Failed to save filter', err)
      useToastStore.getState().pushError(i18n.t('errors.saveFilter'))
    }
  },

  removeFilter: async (id) => {
    try {
      await platform.filters.delete(id)
      set((state) => ({ filters: state.filters.filter((f) => f.id !== id) }))
    } catch (err) {
      console.error('Failed to delete filter', err)
      useToastStore.getState().pushError(i18n.t('errors.deleteFilter'))
    }
  }
}))
