import type { BackupResult, ExportFormat, ExportResult } from '@ekagram/contract'
import { dataToJson, sessionsToCsv, tasksToCsv, todayIso } from '@ekagram/core'
import type { LocalDatabase, Stored, StoredFilter, StoredSetting } from './db'
import { eventProblems } from '@ekagram/contract/event-rules'
import { noteProblem, type LocalStore } from './store'

// Files on the web (#127): backups and exports are downloads, restoring is an upload. The desktop
// writes the same exports to disk (the CSV and JSON come from @ekagram/core in both).

/** The user's own date, for file names. */
const today = () => todayIso()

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
    let settled = false
    const done = (file: File | null) => {
      if (settled) return
      settled = true
      window.removeEventListener('focus', onFocus)
      resolve(file)
    }
    // Browsers without the input's 'cancel' event (older Safari): the page gets focus back when the
    // picker closes; with no file chosen shortly after, it was cancelled.
    const onFocus = () => setTimeout(() => done(input.files?.[0] ?? null), 1000)
    input.addEventListener('change', () => done(input.files?.[0] ?? null), { once: true })
    input.addEventListener('cancel', () => done(null), { once: true })
    window.addEventListener('focus', onFocus)
    input.click()
  })
}

/** Exports tasks, focus history, notes and events as one JSON file, or tasks and focus history as one CSV per
 *  table (two downloads). */
export async function exportData(store: LocalStore, format: ExportFormat): Promise<ExportResult> {
  const [tasks, sessions, projects] = await Promise.all([
    store.tasks.getAll(),
    store.sessions.getAll(),
    store.projects.getAll()
  ])
  if (format === 'json') {
    const [notes, events] = await Promise.all([store.notes.getAll(), store.events.getAll()])
    const name = `ekagram-export-${today()}.json`
    download(name, dataToJson({ tasks, sessions, projects, notes, events }), 'application/json')
    return { success: true, paths: [name] }
  }
  const tasksName = `ekagram-tasks-${today()}.csv`
  const sessionsName = `ekagram-focus-sessions-${today()}.csv`
  download(tasksName, tasksToCsv(tasks, projects), 'text/csv')
  // Two downloads at once read as a burst some browsers ask about; a moment apart is gentler. (A browser
  // may still ask once whether the site may download several files.)
  await new Promise((resolve) => setTimeout(resolve, 500))
  download(sessionsName, sessionsToCsv(sessions, tasks), 'text/csv')
  return { success: true, paths: [tasksName, sessionsName] }
}

/** The record tables a backup holds, by their name in it and in the database. */
const BACKUP_TABLES = ['tasks', 'projects', 'sessions', 'filters', 'notes', 'events'] as const

/** A backup file: every record (deletions included, so a restore can't bring them back) and setting. */
export interface BackupFile {
  format: 'ekagram-backup'
  version: 1
  exportedAt: string
  tasks: Stored<object>[]
  projects: Stored<object>[]
  sessions: Stored<object>[]
  filters: StoredFilter[]
  /** Since #136; older backups have none. */
  notes?: Stored<object>[]
  /** Since #141; older backups have none. */
  events?: Stored<object>[]
  settings: StoredSetting[]
}

/** Everything in the database, as a backup file's contents. */
export async function backupFile(db: LocalDatabase): Promise<BackupFile> {
  const records = await Promise.all(BACKUP_TABLES.map((name) => db.table(name).toArray()))
  return {
    format: 'ekagram-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    ...Object.fromEntries(BACKUP_TABLES.map((name, i) => [name, records[i]])),
    settings: await db.settings.toArray()
  } as BackupFile
}

export async function backUp(db: LocalDatabase): Promise<BackupResult> {
  const file = await backupFile(db)
  const name = `ekagram-backup-${today()}.json`
  download(name, JSON.stringify(file, null, 2), 'application/json')
  return { success: true, path: name }
}

type Field = 'string' | 'number' | 'boolean' | 'array' | 'string?' | 'nullable'

/** The fields each kind of record must have, and their types: enough that a restored record can't
 *  break the app, without bundling the contract's schema library into the web app. */
const SHAPES: Record<(typeof BACKUP_TABLES)[number], Record<string, Field>> = {
  tasks: {
    title: 'string',
    dueDate: 'string',
    completed: 'boolean',
    createdAt: 'string',
    estimatedPomodoros: 'number',
    completedPomodoros: 'number',
    priority: 'boolean',
    subtasks: 'array',
    tags: 'array',
    order: 'number',
    completedAt: 'nullable',
    projectId: 'nullable',
    recurrence: 'nullable',
    notes: 'string?'
  },
  projects: { name: 'string', color: 'string', createdAt: 'string' },
  sessions: { startedAt: 'string', durationSeconds: 'number', taskId: 'nullable', eventId: 'nullable' },
  filters: { name: 'string', tags: 'array', createdAt: 'string' },
  notes: {
    kind: 'string',
    title: 'string',
    body: 'string',
    pinned: 'boolean',
    order: 'number',
    createdAt: 'string',
    color: 'nullable',
    taskId: 'nullable',
    eventId: 'nullable'
  },
  events: {
    title: 'string',
    notes: 'string',
    allDay: 'boolean',
    start: 'string',
    end: 'string',
    timeZone: 'string',
    exdates: 'array',
    reminders: 'array',
    createdAt: 'string',
    rrule: 'nullable',
    recurringEventId: 'nullable',
    originalStart: 'nullable',
    color: 'nullable',
    projectId: 'nullable'
  }
}

const fits = (value: unknown, field: Field) =>
  field === 'array'
    ? Array.isArray(value)
    : field === 'string?'
      ? value === undefined || typeof value === 'string'
      : field === 'nullable'
        ? value === null || value === undefined || typeof value !== 'function'
        : typeof value === field

const isRecord = (r: unknown, shape: Record<string, Field>): boolean => {
  if (typeof r !== 'object' || r === null) return false
  const record = r as Record<string, unknown>
  if (typeof record.id !== 'string' || typeof record.updatedAt !== 'string') return false
  if (record.deletedAt !== null && typeof record.deletedAt !== 'string') return false
  return Object.entries(shape).every(([key, field]) => fits(record[key], field))
}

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
  file.notes ??= []
  file.events ??= []
  for (const key of BACKUP_TABLES) {
    if (!Array.isArray(file[key]) || !file[key].every((r) => isRecord(r, SHAPES[key]))) return 'This backup is damaged.'
  }
  // Notes are checked by the contract's rules too: one the server would refuse could never sync.
  if (file.notes.some((n) => noteProblem(n as never) !== null)) return 'This backup is damaged.'
  if (file.events.some((e) => eventProblems(e as never).length > 0)) return 'This backup is damaged.'
  const settingOk = (s: StoredSetting) => typeof s?.key === 'string' && typeof s?.updatedAt === 'string'
  if (!Array.isArray(file.settings) || !file.settings.every(settingOk)) return 'This backup is damaged.'
  return file as BackupFile
}

/** Writes a backup's records and settings into a database, first emptying it when `replace`. */
export async function writeBackup(target: LocalDatabase, file: BackupFile, replace: boolean): Promise<void> {
  const tables = [...BACKUP_TABLES.map((name) => target.table(name)), target.settings]
  await target.transaction('rw', tables, async () => {
    if (replace) await Promise.all(tables.map((table) => table.clear()))
    for (const name of BACKUP_TABLES) await target.table(name).bulkPut(file[name] ?? [])
    await target.settings.bulkPut(file.settings)
  })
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
    await writeBackup(target, file, replace)
    if (!replace) await adopt?.(target)
  } finally {
    if (!replace) {
      target.close()
      await target.delete()
    }
  }
  return { success: true, path: picked.name }
}
