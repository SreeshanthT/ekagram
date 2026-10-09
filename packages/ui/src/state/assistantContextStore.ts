import { create } from 'zustand'

// What the person is looking at, for the assistant (#230): the note open in the editor, so "add a
// checklist to this note" means that one.

interface AssistantContext {
  openNoteId: string | null
  /** Saves the open note's typing still waiting to be saved (its editor's draft). */
  flushOpenNote: (() => void) | null
  setOpenNote: (id: string | null, flush?: () => void) => void
}

export const useAssistantContext = create<AssistantContext>((set) => ({
  openNoteId: null,
  flushOpenNote: null,
  setOpenNote: (openNoteId, flush) => set({ openNoteId, flushOpenNote: openNoteId ? (flush ?? null) : null })
}))
