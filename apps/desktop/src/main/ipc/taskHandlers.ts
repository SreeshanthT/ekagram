import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { completeRecurringTask, createTask, deleteTask, getTasks, restoreTask, softDeleteTask, updateTask } from '../db'
import { taskSchemas } from './validation'
import { broadcast } from '../windowManager'

/** Every other window's task list can go stale after a window's edit (a task added from the capture
 *  window, say): re-broadcast the refreshed collection after each change, to the windows that didn't
 *  make it. */
function broadcastTasks(event: IpcMainInvokeEvent): void {
  broadcast('tasks:changed', getTasks(), event.sender)
}

export function registerTaskHandlers(): void {
  ipcMain.handle('tasks:getAll', () => getTasks())
  ipcMain.handle('tasks:create', async (event, input: unknown) => {
    const task = await createTask(taskSchemas.newTask.parse(input))
    broadcastTasks(event)
    return task
  })
  ipcMain.handle('tasks:update', async (event, id: unknown, updates: unknown) => {
    const task = await updateTask(taskSchemas.id.parse(id), taskSchemas.taskUpdate.parse(updates))
    broadcastTasks(event)
    return task
  })
  ipcMain.handle('tasks:delete', async (event, id: unknown) => {
    await softDeleteTask(taskSchemas.id.parse(id))
    broadcastTasks(event)
  })
  ipcMain.handle('tasks:restore', async (event, id: unknown) => {
    const task = await restoreTask(taskSchemas.id.parse(id))
    broadcastTasks(event)
    return task
  })
  ipcMain.handle('tasks:purge', async (event, id: unknown) => {
    await deleteTask(taskSchemas.id.parse(id))
    broadcastTasks(event)
  })
  ipcMain.handle(
    'tasks:completeRecurring',
    async (event, id: unknown, completedAt: unknown, nextOccurrence: unknown) => {
      const parsed = taskSchemas.completeRecurring.parse({ id, completedAt, nextOccurrence })
      const result = await completeRecurringTask(parsed.id, parsed.completedAt, parsed.nextOccurrence)
      broadcastTasks(event)
      return result
    }
  )
}
