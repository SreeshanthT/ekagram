import { contextBridge, ipcRenderer } from 'electron'
import type { Note, NoteUpdate } from '@ekagram/contract'

// Exposed to floating sticky-note windows only (#138). A sticky window shows and edits one note, so it
// can read and change a note and hear about changes, and nothing else: no listing, creating or
// deleting, and no tasks, settings, backups or account. Keep this in sync with what StickyApp calls.
const api = {
  notes: {
    get: (id: string): Promise<Note | null> => ipcRenderer.invoke('notes:get', id),
    update: (id: string, updates: NoteUpdate): Promise<Note | null> => ipcRenderer.invoke('notes:update', id, updates),
    onChanged: (callback: () => void): (() => void) => {
      const listener = (): void => callback()
      ipcRenderer.on('notes:changed', listener)
      return () => ipcRenderer.removeListener('notes:changed', listener)
    }
  },
  data: {
    /** Records pulled from the server: reload the note. */
    onChanged: (callback: () => void): (() => void) => {
      const listener = (): void => callback()
      ipcRenderer.on('data:changed', listener)
      return () => ipcRenderer.removeListener('data:changed', listener)
    }
  }
}

export type StickyApi = typeof api

contextBridge.exposeInMainWorld('api', api)
