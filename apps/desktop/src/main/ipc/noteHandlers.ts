import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { createNote, deleteNote, getNote, getNotes, restoreNote, updateNote } from '../db'
import { noteSchemas } from './validation'
import { broadcast } from '../windowManager'

/** The other windows showing notes (the main window, floating sticky notes) reload them; the one that
 *  made the change has the saved copy already. */
function broadcastNotes(event: IpcMainInvokeEvent): void {
  broadcast('notes:changed', null, event.sender)
}

export function registerNoteHandlers(): void {
  ipcMain.handle('notes:getAll', () => getNotes())
  ipcMain.handle('notes:get', (_event, id: unknown) => getNote(noteSchemas.id.parse(id)))
  ipcMain.handle('notes:create', async (event, input: unknown) => {
    const note = await createNote(noteSchemas.newNote.parse(input))
    broadcastNotes(event)
    return note
  })
  ipcMain.handle('notes:update', async (event, id: unknown, updates: unknown) => {
    const note = await updateNote(noteSchemas.id.parse(id), noteSchemas.noteUpdate.parse(updates))
    broadcastNotes(event)
    return note
  })
  ipcMain.handle('notes:delete', async (event, id: unknown) => {
    await deleteNote(noteSchemas.id.parse(id))
    broadcastNotes(event)
  })
  ipcMain.handle('notes:restore', async (event, id: unknown) => {
    const note = await restoreNote(noteSchemas.id.parse(id))
    broadcastNotes(event)
    return note
  })
}
