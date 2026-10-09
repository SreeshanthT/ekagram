import { create } from 'zustand'
import type { NewNote, Note, NoteUpdate } from '@ekagram/contract'
import { platform } from '../platform'
import { useToastStore } from './toastStore'
import { i18n } from '../i18n'
import { createEditTracker, mergeLoaded } from './editTracker'

interface NoteStore {
  notes: Note[]
  loaded: boolean
  /** The last load failed (the screen offers to try again). */
  loadFailed: boolean
  load: () => Promise<void>
  /** Loads just one note, as the only one held (a floating sticky note's window). */
  loadOne: (id: string) => Promise<void>
  /** The new note, or null if it couldn't be saved (the user has been told). */
  addNote: (input: NewNote) => Promise<Note | null>
  /** Shown at once; the saved copy replaces it when the platform answers, unless a newer edit has
   *  been made since. */
  updateNote: (id: string, updates: NoteUpdate) => Promise<void>
  removeNote: (id: string) => Promise<void>
  /** Brings back a note removed in this session; whether it came back. */
  restoreNote: (id: string) => Promise<boolean>
}

const replace = (notes: Note[], note: Note) => notes.map((n) => (n.id === note.id ? note : n))

/** Edits on screen before they're saved (see editTracker). */
const edits = createEditTracker()

export const useNoteStore = create<NoteStore>((set, get) => ({
  notes: [],
  loaded: false,
  loadFailed: false,

  load: async () => {
    try {
      const loaded = await platform.notes.getAll()
      set((state) => ({ notes: mergeLoaded(loaded, state.notes, edits), loaded: true, loadFailed: false }))
    } catch (err) {
      console.error('Failed to load notes', err)
      set({ loadFailed: true })
      useToastStore.getState().pushError(i18n.t('errors.loadNotes'))
    }
  },

  loadOne: async (id) => {
    try {
      const loaded = await platform.notes.get(id)
      set((state) => {
        const shown = state.notes.find((n) => n.id === id)
        const note = loaded && edits.inFlight(id) && shown ? shown : loaded
        return { notes: note ? [note] : [], loaded: true, loadFailed: false }
      })
    } catch (err) {
      console.error('Failed to load the note', err)
      set({ loadFailed: true })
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
    if (!current) {
      // Deleted (here or on another device) with changes not yet saved: say they were lost.
      if (Object.keys(updates).length > 0) useToastStore.getState().pushError(i18n.t('errors.noteGone'))
      return
    }
    const edit = edits.begin(id)
    set((state) => ({ notes: replace(state.notes, { ...current, ...updates }) }))
    try {
      const saved = await platform.notes.update(id, updates)
      if (!saved) set((state) => ({ notes: state.notes.filter((n) => n.id !== id) }))
      else if (edits.isLatest(id, edit)) set((state) => ({ notes: replace(state.notes, saved) }))
    } catch (err) {
      console.error('Failed to save note', err)
      useToastStore.getState().pushError(i18n.t('errors.saveNote'))
      void get().load()
    } finally {
      edits.end(id)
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
  },

  restoreNote: async (id) => {
    try {
      const note = await platform.notes.restore(id)
      if (!note) return false
      set((state) => ({ notes: [...state.notes.filter((n) => n.id !== id), note] }))
      return true
    } catch (err) {
      console.error('Failed to restore note', err)
      useToastStore.getState().pushError(i18n.t('errors.saveNote'))
      return false
    }
  }
}))
