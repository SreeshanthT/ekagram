import { contextBridge, ipcRenderer } from 'electron'
import type { NewNote, NewTask, Note, Settings, Task } from '@ekagram/contract'

// Exposed to the quick-capture window only (#139). It reads the settings (which kind to start with),
// adds a note or a task and hears when it's opened again, and nothing else: no reading, changing or
// deleting records, no backups or account. Keep this in sync with what CaptureApp actually calls.
const api = {
  settings: {
    get: (): Promise<Settings> => ipcRenderer.invoke('settings:get')
  },
  notes: {
    create: (input: NewNote): Promise<Note> => ipcRenderer.invoke('notes:create', input)
  },
  tasks: {
    create: (input: NewTask): Promise<Task> => ipcRenderer.invoke('tasks:create', input)
  },
  windows: {
    /** The window is shown again for a new capture: start afresh. */
    onCaptureOpened: (callback: () => void): (() => void) => {
      const listener = (): void => callback()
      ipcRenderer.on('capture:opened', listener)
      return () => ipcRenderer.removeListener('capture:opened', listener)
    }
  }
}

export type CaptureApi = typeof api

contextBridge.exposeInMainWorld('api', api)
