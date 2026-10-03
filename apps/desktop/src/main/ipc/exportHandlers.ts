import { dialog, ipcMain } from 'electron'
import { writeFileSync } from 'fs'
import { join } from 'path'
import type { ExportResult } from '@ekagram/contract'
import { getEvents, getNotes, getProjects, getSessions, getTasks } from '../db'
import { dataToJson, sessionsToCsv, tasksToCsv } from '../export'
import { exportSchemas } from './validation'

export function registerExportHandlers(): void {
  ipcMain.handle('export:data', async (_event, format: unknown): Promise<ExportResult> => {
    const parsedFormat = exportSchemas.format.parse(format)
    const tasks = getTasks()
    const sessions = getSessions()
    const projects = getProjects()
    const notes = getNotes()
    const events = getEvents()
    const dateStamp = new Date().toISOString().slice(0, 10)

    if (parsedFormat === 'json') {
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: 'Export Ekagram data',
        defaultPath: `ekagram-export-${dateStamp}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }]
      })
      if (canceled || !filePath) return { success: false }

      writeFileSync(filePath, dataToJson({ tasks, sessions, projects, notes, events }), 'utf-8')
      return { success: true, paths: [filePath] }
    }

    // CSV is two flat tables (tasks, sessions) rather than one file - ask for a destination
    // folder instead of a single save path.
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Choose a folder for the exported CSV files',
      properties: ['openDirectory', 'createDirectory']
    })
    if (canceled || filePaths.length === 0) return { success: false }

    const dir = filePaths[0]
    const tasksPath = join(dir, `ekagram-tasks-${dateStamp}.csv`)
    const sessionsPath = join(dir, `ekagram-focus-sessions-${dateStamp}.csv`)
    writeFileSync(tasksPath, tasksToCsv(tasks, projects), 'utf-8')
    writeFileSync(sessionsPath, sessionsToCsv(sessions, tasks), 'utf-8')
    return { success: true, paths: [tasksPath, sessionsPath] }
  })
}
