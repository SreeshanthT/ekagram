import { ipcMain } from 'electron'
import { createNote, deleteNote, getNotes, updateNote } from '../db'
import { noteSchemas } from './validation'
import { broadcast } from '../windowManager'

/** Every window showing notes (the main window, floating sticky notes) reloads them. */
function broadcastNotes(): void {
  broadcast('notes:changed', null)
}

export function registerNoteHandlers(): void {
  ipcMain.handle('notes:getAll', () => getNotes())
  ipcMain.handle('notes:create', async (_event, input: unknown) => {
    const note = await createNote(noteSchemas.newNote.parse(input))
    broadcastNotes()
    return note
  })
  ipcMain.handle('notes:update', async (_event, id: unknown, updates: unknown) => {
    const note = await updateNote(noteSchemas.id.parse(id), noteSchemas.noteUpdate.parse(updates))
    broadcastNotes()
    return note
  })
  ipcMain.handle('notes:delete', async (_event, id: unknown) => {
    await deleteNote(noteSchemas.id.parse(id))
    broadcastNotes()
  })
}
