import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { createEvent, deleteEvent, getEvents, restoreEvent, updateEvent } from '../db'
import { eventSchemas } from './validation'
import { broadcast } from '../windowManager'

/** The other windows showing events reload them; the one that made the change has the saved copy. */
function broadcastEvents(event: IpcMainInvokeEvent): void {
  broadcast('events:changed', null, event.sender)
}

export function registerEventHandlers(): void {
  ipcMain.handle('events:getAll', () => getEvents())
  ipcMain.handle('events:create', async (event, input: unknown) => {
    const created = await createEvent(eventSchemas.newEvent.parse(input))
    broadcastEvents(event)
    return created
  })
  ipcMain.handle('events:update', async (event, id: unknown, updates: unknown) => {
    const updated = await updateEvent(eventSchemas.id.parse(id), eventSchemas.eventUpdate.parse(updates))
    broadcastEvents(event)
    return updated
  })
  ipcMain.handle('events:delete', async (event, id: unknown) => {
    await deleteEvent(eventSchemas.id.parse(id))
    broadcastEvents(event)
  })
  ipcMain.handle('events:restore', async (event, id: unknown) => {
    const restored = await restoreEvent(eventSchemas.id.parse(id))
    broadcastEvents(event)
    return restored
  })
}
