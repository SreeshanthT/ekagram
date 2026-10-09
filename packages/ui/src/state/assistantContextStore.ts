import { create } from 'zustand'

// What the person is looking at, for the assistant (#230): the note open in the editor, so "add a
// checklist to this note" means that one.

interface AssistantContext {
  openNoteId: string | null
  setOpenNote: (id: string | null) => void
}

export const useAssistantContext = create<AssistantContext>((set) => ({
  openNoteId: null,
  setOpenNote: (openNoteId) => set({ openNoteId })
}))
