import { ipcMain } from 'electron'
import { createSavedFilter, deleteSavedFilter, getSavedFilters } from '../db'
import { filterSchemas } from './validation'
import { broadcast } from '../windowManager'

function broadcastFilters(): void {
  broadcast('filters:changed', getSavedFilters())
}

export function registerFilterHandlers(): void {
  ipcMain.handle('filters:getAll', () => getSavedFilters())
  ipcMain.handle('filters:create', async (_event, input: unknown) => {
    const filter = await createSavedFilter(filterSchemas.newSavedFilter.parse(input))
    broadcastFilters()
    return filter
  })
  ipcMain.handle('filters:delete', async (_event, id: unknown) => {
    await deleteSavedFilter(filterSchemas.id.parse(id))
    broadcastFilters()
  })
}
