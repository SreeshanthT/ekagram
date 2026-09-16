import { ipcMain } from 'electron'
import { completeRecurringTask, createTask, deleteTask, getTasks, restoreTask, softDeleteTask, updateTask } from '../db'
import { taskSchemas } from './validation'
import { broadcast } from '../windowManager'

/** Every window's task list can go stale relative to another window's edits - re-broadcast the
 *  refreshed collection after each mutation so nothing has to guess what changed. No listener
 *  consumes this yet (only the main window reads tasks today), but it's cheap to keep current
 *  ahead of a feature that does. */
function broadcastTasks(): void {
  broadcast('tasks:changed', getTasks())
}

export function registerTaskHandlers(): void {
  ipcMain.handle('tasks:getAll', () => getTasks())
  ipcMain.handle('tasks:create', async (_event, input: unknown) => {
    const task = await createTask(taskSchemas.newTask.parse(input))
    broadcastTasks()
    return task
  })
  ipcMain.handle('tasks:update', async (_event, id: unknown, updates: unknown) => {
    const task = await updateTask(taskSchemas.id.parse(id), taskSchemas.taskUpdate.parse(updates))
    broadcastTasks()
    return task
  })
  ipcMain.handle('tasks:delete', async (_event, id: unknown) => {
    await softDeleteTask(taskSchemas.id.parse(id))
    broadcastTasks()
  })
  ipcMain.handle('tasks:restore', async (_event, id: unknown) => {
    const task = await restoreTask(taskSchemas.id.parse(id))
    broadcastTasks()
    return task
  })
  ipcMain.handle('tasks:purge', async (_event, id: unknown) => {
    await deleteTask(taskSchemas.id.parse(id))
    broadcastTasks()
  })
  ipcMain.handle(
    'tasks:completeRecurring',
    async (_event, id: unknown, completedAt: unknown, nextOccurrence: unknown) => {
      const parsed = taskSchemas.completeRecurring.parse({ id, completedAt, nextOccurrence })
      const result = await completeRecurringTask(parsed.id, parsed.completedAt, parsed.nextOccurrence)
      broadcastTasks()
      return result
    }
  )
}
