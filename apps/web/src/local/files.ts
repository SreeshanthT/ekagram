import type { BackupResult, ExportFormat, ExportResult } from '@ekagram/contract'
import { dataToJson, sessionsToCsv, tasksToCsv } from '@ekagram/core'
import type { LocalDatabase, Stored, StoredFilter, StoredSetting } from './db'
import type { LocalStore } from './store'

// Files on the web (#127): backups and exports are downloads, restoring is an upload. The desktop
// writes the same exports to disk (the CSV and JSON come from @ekagram/core in both).

const today = () => new Date().toISOString().slice(0, 10)

/** Offers `contents` to the user as a downloaded file. */
export function download(name: string, contents: string, type: string): void {
  const url = URL.createObjectURL(new Blob([contents], { type }))
  const link = Object.assign(document.createElement('a'), { href: url, download: name })
  link.click()
  // Some browsers start the download after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** Asks the user for a file; null if they cancel. */
export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept })
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null), { once: true })
    input.addEventListener('cancel', () => resolve(null), { once: true })
    input.click()
  })
}

/** Exports tasks and focus history: one JSON file, or one CSV per table (two downloads). */
export async function exportData(store: LocalStore, format: ExportFormat): Promise<ExportResult> {
  const [tasks, sessions, projects] = await Promise.all([
    store.tasks.getAll(),
    store.sessions.getAll(),
    store.projects.getAll()
  ])
  if (format === 'json') {
    const name = `ekagram-export-${today()}.json`
    download(name, dataToJson(tasks, sessions, projects), 'application/json')
    return { success: true, paths: [name] }
  }
  const tasksName = `ekagram-tasks-${today()}.csv`
  const sessionsName = `ekagram-focus-sessions-${today()}.csv`
  download(tasksName, tasksToCsv(tasks, projects), 'text/csv')
  download(sessionsName, sessionsToCsv(sessions, tasks), 'text/csv')
  return { success: true, paths: [tasksName, sessionsName] }
}

/** A backup file: every record (deletions included, so a restore can't bring them back) and setting. */
interface BackupFile {
  format: 'ekagram-backup'
  version: 1
  exportedAt: string
  tasks: Stored<object>[]
  projects: Stored<object>[]
  sessions: Stored<object>[]
  filters: StoredFilter[]
  settings: StoredSetting[]
}

export async function backUp(db: LocalDatabase): Promise<BackupResult> {
  const [tasks, projects, sessions, filters, settings] = await Promise.all([
    db.tasks.toArray(),
    db.projects.toArray(),
    db.sessions.toArray(),
    db.filters.toArray(),
    db.settings.toArray()
  ])
  const file: BackupFile = {
    format: 'ekagram-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    tasks,
    projects,
    sessions,
    filters,
    settings
  }
  const name = `ekagram-backup-${today()}.json`
  download(name, JSON.stringify(file, null, 2), 'application/json')
  return { success: true, path: name }
}

const isRecord = (r: unknown): r is { id: string; updatedAt: string } =>
  typeof r === 'object' &&
  r !== null &&
  typeof (r as { id?: unknown }).id === 'string' &&
  typeof (r as { updatedAt?: unknown }).updatedAt === 'string'

/** Reads a backup file, or explains why it isn't one. */
export function readBackup(text: string): BackupFile | string {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return 'This file isn’t an Ekagram backup.'
  }
  const file = data as Partial<BackupFile>
  if (file?.format !== 'ekagram-backup') return 'This file isn’t an Ekagram backup.'
  if (file.version !== 1) return 'This backup was made by a newer version of Ekagram.'
  for (const key of ['tasks', 'projects', 'sessions', 'filters'] as const) {
    if (!Array.isArray(file[key]) || !file[key].every(isRecord)) return 'This backup is damaged.'
  }
  if (!Array.isArray(file.settings) || !file.settings.every((s) => typeof s?.key === 'string')) {
    return 'This backup is damaged.'
  }
  return file as BackupFile
}

/**
 * Restores a backup the user picks. Signed out (`replace`), it replaces everything in this browser.
 * Signed in, it's added to the account through `adopt` (queued for upload, keeping whichever copy of
 * each record was edited last), so a restore can't quietly lose what's on the server.
 */
export async function restore(
  db: LocalDatabase,
  { replace, adopt }: { replace: boolean; adopt?: (from: LocalDatabase) => Promise<unknown> },
  openScratch: () => LocalDatabase
): Promise<BackupResult> {
  const picked = await pickFile('application/json,.json')
  if (!picked) return { success: false }
  const file = readBackup(await picked.text())
  if (typeof file === 'string') return { success: false, error: file }

  const target = replace ? db : openScratch()
  try {
    await target.transaction(
      'rw',
      [target.tasks, target.projects, target.sessions, target.filters, target.settings],
      async () => {
        if (replace) {
          await Promise.all([
            target.tasks.clear(),
            target.projects.clear(),
            target.sessions.clear(),
            target.filters.clear(),
            target.settings.clear()
          ])
        }
        await target.tasks.bulkPut(file.tasks as never[])
        await target.projects.bulkPut(file.projects as never[])
        await target.sessions.bulkPut(file.sessions as never[])
        await target.filters.bulkPut(file.filters)
        await target.settings.bulkPut(file.settings)
      }
    )
    if (!replace) await adopt?.(target)
  } finally {
    if (!replace) {
      target.close()
      await target.delete()
    }
  }
  return { success: true, path: picked.name }
}
