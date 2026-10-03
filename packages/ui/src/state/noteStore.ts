import { create } from 'zustand'
import type { NewNote, Note, NoteUpdate } from '@ekagram/contract'
import { platform } from '../platform'
import { useToastStore } from './toastStore'
import { i18n } from '../i18n'

interface NoteStore {
  notes: Note[]
  loaded: boolean
  load: () => Promise<void>
  /** The new note, or null if it couldn't be saved (the user has been told). */
  addNote: (input: NewNote) => Promise<Note | null>
  /** Shown at once; the saved copy replaces it when the platform answers. */
  updateNote: (id: string, updates: NoteUpdate) => Promise<void>
  removeNote: (id: string) => Promise<void>
}

const replace = (notes: Note[], note: Note) => notes.map((n) => (n.id === note.id ? note : n))

export const useNoteStore = create<NoteStore>((set, get) => ({
  notes: [],
  loaded: false,

  load: async () => {
    try {
      const notes = await platform.notes.getAll()
      set({ notes, loaded: true })
    } catch (err) {
      console.error('Failed to load notes', err)
      useToastStore.getState().pushError(i18n.t('errors.loadNotes'))
    }
  },

  addNote: async (input) => {
    try {
      const note = await platform.notes.create(input)
      set((state) => ({ notes: [...state.notes, note] }))
      return note
    } catch (err) {
      console.error('Failed to create note', err)
      useToastStore.getState().pushError(i18n.t('errors.saveNote'))
      return null
    }
  },

  updateNote: async (id, updates) => {
    const current = get().notes.find((n) => n.id === id)
    if (!current) return
    set((state) => ({ notes: replace(state.notes, { ...current, ...updates }) }))
    try {
      const saved = await platform.notes.update(id, updates)
      if (saved) set((state) => ({ notes: replace(state.notes, saved) }))
      else set((state) => ({ notes: state.notes.filter((n) => n.id !== id) }))
    } catch (err) {
      console.error('Failed to save note', err)
      useToastStore.getState().pushError(i18n.t('errors.saveNote'))
      void get().load()
    }
  },

  removeNote: async (id) => {
    try {
      await platform.notes.delete(id)
      set((state) => ({ notes: state.notes.filter((n) => n.id !== id) }))
    } catch (err) {
      console.error('Failed to delete note', err)
      useToastStore.getState().pushError(i18n.t('errors.deleteNote'))
    }
  }
}))
