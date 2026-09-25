import { ipcMain } from 'electron'
import { createProject, deleteProject, getProjects } from '../db'
import { projectSchemas } from './validation'
import { broadcast } from '../windowManager'

function broadcastProjects(): void {
  broadcast('projects:changed', getProjects())
}

export function registerProjectHandlers(): void {
  ipcMain.handle('projects:getAll', () => getProjects())
  ipcMain.handle('projects:create', async (_event, input: unknown) => {
    const project = await createProject(projectSchemas.newProject.parse(input))
    broadcastProjects()
    return project
  })
  ipcMain.handle('projects:delete', async (_event, id: unknown) => {
    await deleteProject(projectSchemas.id.parse(id))
    broadcastProjects()
  })
}
