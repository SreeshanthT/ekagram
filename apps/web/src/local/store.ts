import type {
  FocusSession,
  NewProject,
  NewSavedFilter,
  NewTask,
  Project,
  SavedFilter,
  Settings,
  Task,
  TaskUpdate
} from '@ekagram/contract'
import { DEFAULT_SETTINGS } from '@ekagram/contract/constants'
import type { Table } from 'dexie'
import type { LocalDatabase, Stored } from './db'

// Every read and write of the browser's local data, with the desktop's rules (apps/desktop/src/main/
// db.ts) so both behave the same and sync the same way later:
// - deletes leave tombstones (deletedAt), never returned by reads, purged after 30 days;
// - a deleted task can be restored while its undo window is open in this page;
// - every write stamps updatedAt strictly later than both the clock's last value and the record's
//   current one, since sync keeps only a strictly newer edit (last write wins);
// - settings are stored per key, only where they differ (absent = default).

const TOMBSTONE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]
const TASK_FIELDS: (keyof TaskUpdate)[] = [
  'title',
  'notes',
  'dueDate',
  'completed',
  'completedAt',
  'estimatedPomodoros',
  'completedPomodoros',
  'priority',
  'subtasks',
  'recurrence',
  'projectId',
  'tags',
  'order'
]

const live = <T extends { deletedAt: string | null }>(record: T | undefined): record is T =>
  record !== undefined && record.deletedAt === null

/** A record without its tombstone field, as the UI sees it. */
function strip<T>(record: Stored<T>): T {
  const rest: Partial<Stored<T>> = { ...record }
  delete rest.deletedAt
  return rest as T
}

export interface LocalStoreOptions {
  now?: () => number
  newId?: () => string
  /** Called after every committed write (the page tells its other tabs). */
  onWrite?: () => void
}

export function createLocalStore(
  db: LocalDatabase,
  { now = Date.now, newId = () => crypto.randomUUID(), onWrite }: LocalStoreOptions = {}
) {
  let lastStamp = 0
  /** Tasks deleted in this page whose undo window is still open. */
  const undoable = new Set<string>()
  /** Counted by Dexie's hooks whenever a write really creates, changes or deletes something. */
  let changes = 0
  for (const table of [db.tasks, db.projects, db.sessions, db.filters, db.settings]) {
    table.hook('creating', () => {
      changes++
    })
    table.hook('updating', () => {
      changes++
    })
    table.hook('deleting', () => {
      changes++
    })
  }

  /** Now, as ISO, later than anything handed out before and than `after` (a record's current stamp). */
  function stamp(after?: string): string {
    lastStamp = Math.max(now(), lastStamp + 1, after ? Date.parse(after) + 1 : 0)
    return new Date(lastStamp).toISOString()
  }

  /** Runs a write in one transaction; other tabs hear about it only if something changed. */
  async function write<T>(tables: Table[], fn: () => Promise<T>): Promise<T> {
    const before = changes
    const result = await db.transaction('rw', tables, fn)
    // Overlapping writes can only cause an extra notice, never a missed one.
    if (changes !== before) onWrite?.()
    return result
  }

  function newTask(input: NewTask): Stored<Task> {
    const at = stamp()
    return {
      id: newId(),
      title: input.title,
      notes: input.notes,
      dueDate: input.dueDate,
      completed: false,
      createdAt: at,
      completedAt: null,
      estimatedPomodoros: input.estimatedPomodoros ?? 1,
      completedPomodoros: 0,
      priority: input.priority ?? false,
      subtasks: input.subtasks ?? [],
      recurrence: input.recurrence ?? null,
      projectId: input.projectId ?? null,
      tags: input.tags ?? [],
      // Same default as the desktop app: newest last within a list.
      order: now(),
      updatedAt: at,
      deletedAt: null
    }
  }

  async function tombstone(table: 'tasks' | 'projects' | 'filters', id: string): Promise<boolean> {
    const record = await db.table(table).get(id)
    if (!live(record as { deletedAt: string | null } | undefined)) return false
    const at = stamp((record as { updatedAt: string }).updatedAt)
    await db.table(table).update(id, { deletedAt: at, updatedAt: at })
    return true
  }

  async function storedSettings(): Promise<Partial<Settings>> {
    const known = new Set<string>(SETTING_KEYS)
    const rows = await db.settings.toArray()
    return Object.fromEntries(rows.filter((r) => known.has(r.key)).map((r) => [r.key, r.value])) as Partial<Settings>
  }

  return {
    /** Removes tombstones older than the retention window (on startup, like the desktop). */
    async purgeExpiredTombstones(): Promise<void> {
      const cutoff = new Date(now() - TOMBSTONE_RETENTION_MS).toISOString()
      await db.transaction('rw', [db.tasks, db.projects, db.sessions, db.filters], async () => {
        for (const table of [db.tasks, db.projects, db.sessions, db.filters]) {
          await table.where('deletedAt').below(cutoff).delete()
        }
      })
    },

    tasks: {
      async getAll(): Promise<Task[]> {
        return (await db.tasks.toArray()).filter(live).map(strip)
      },

      async create(input: NewTask): Promise<Task> {
        const task = newTask(input)
        await write([db.tasks], () => db.tasks.add(task))
        return strip(task)
      },

      async update(id: string, updates: TaskUpdate): Promise<Task | null> {
        return write([db.tasks], async () => {
          const task = await db.tasks.get(id)
          if (!live(task)) return null
          const changes: Partial<Task> = {}
          for (const key of TASK_FIELDS) {
            if (key in updates)
              (changes as Record<string, unknown>)[key] = updates[key] ?? (key === 'notes' ? undefined : null)
          }
          if (Object.keys(changes).length === 0) return strip(task)
          const next = { ...task, ...changes, updatedAt: stamp(task.updatedAt) }
          await db.tasks.put(next)
          return strip(next)
        })
      },

      /** Deletes, keeping the task restorable for as long as this page's undo window is open. */
      async delete(id: string): Promise<void> {
        await write([db.tasks], async () => {
          if (await tombstone('tasks', id)) undoable.add(id)
        })
      },

      /** Reverses delete while its undo window is open; null once the delete is final. */
      async restore(id: string): Promise<Task | null> {
        if (!undoable.delete(id)) return null
        return write([db.tasks], async () => {
          const task = await db.tasks.get(id)
          if (!task) return null
          const next = { ...task, deletedAt: null, updatedAt: stamp(task.updatedAt) }
          await db.tasks.put(next)
          return strip(next)
        })
      },

      /** Makes a delete final (or deletes without undo). */
      async purge(id: string): Promise<void> {
        undoable.delete(id)
        await write([db.tasks], () => tombstone('tasks', id))
      },

      /** Completes a recurring task and creates its next occurrence, together. */
      async completeRecurring(
        id: string,
        completedAt: string,
        nextOccurrence: NewTask
      ): Promise<{ completedTask: Task; nextTask: Task } | null> {
        return write([db.tasks], async () => {
          const task = await db.tasks.get(id)
          if (!live(task)) return null
          const completed = { ...task, completed: true, completedAt, updatedAt: stamp(task.updatedAt) }
          const next = newTask(nextOccurrence)
          await db.tasks.bulkPut([completed, next])
          return { completedTask: strip(completed), nextTask: strip(next) }
        })
      },

      /** A finished focus session on a task (the timer calls this). */
      async incrementCompletedPomodoro(id: string): Promise<void> {
        await write([db.tasks], async () => {
          const task = await db.tasks.get(id)
          if (!live(task)) return
          await db.tasks.put({
            ...task,
            completedPomodoros: task.completedPomodoros + 1,
            updatedAt: stamp(task.updatedAt)
          })
        })
      }
    },

    settings: {
      /** Stored settings over the defaults; keys no longer in Settings are ignored. */
      async get(): Promise<Settings> {
        return { ...DEFAULT_SETTINGS, ...(await storedSettings()) }
      },

      /** Stores each setting that differs from its current value (a setting changed back to its default
       *  is kept, so the change syncs later). */
      async save(settings: Settings): Promise<Settings> {
        return write([db.settings], async () => {
          const rows = new Map((await db.settings.toArray()).map((r) => [r.key, r]))
          const changed = []
          for (const key of SETTING_KEYS) {
            if (settings[key] === undefined) continue
            const row = rows.get(key)
            const current = row ? row.value : DEFAULT_SETTINGS[key]
            if (JSON.stringify(settings[key]) === JSON.stringify(current)) continue
            const next = { key, value: settings[key], updatedAt: stamp(row?.updatedAt) }
            rows.set(key, next)
            changed.push(next)
          }
          if (changed.length > 0) await db.settings.bulkPut(changed)
          const stored = Object.fromEntries(
            [...rows.values()]
              .filter((r) => SETTING_KEYS.includes(r.key as keyof Settings))
              .map((r) => [r.key, r.value])
          )
          return { ...DEFAULT_SETTINGS, ...stored } as Settings
        })
      }
    },

    sessions: {
      async getAll(): Promise<FocusSession[]> {
        return (await db.sessions.toArray()).filter(live).map(strip)
      },

      async add(input: Omit<FocusSession, 'id' | 'updatedAt'>): Promise<FocusSession> {
        const session: Stored<FocusSession> = { id: newId(), ...input, updatedAt: stamp(), deletedAt: null }
        await write([db.sessions], () => db.sessions.add(session))
        return strip(session)
      }
    },

    projects: {
      async getAll(): Promise<Project[]> {
        return (await db.projects.toArray()).filter(live).map(strip)
      },

      async create(input: NewProject): Promise<Project> {
        const at = stamp()
        const project: Stored<Project> = {
          id: newId(),
          name: input.name,
          color: input.color,
          createdAt: at,
          updatedAt: at,
          deletedAt: null
        }
        await write([db.projects], () => db.projects.add(project))
        return strip(project)
      },

      /** Deletes the project and unlinks every task that was in it (deleted ones too). */
      async delete(id: string): Promise<void> {
        await write([db.projects, db.tasks], async () => {
          await tombstone('projects', id)
          const linked = await db.tasks.where('projectId').equals(id).toArray()
          await db.tasks.bulkPut(linked.map((t) => ({ ...t, projectId: null, updatedAt: stamp(t.updatedAt) })))
        })
      }
    },

    filters: {
      async getAll(): Promise<SavedFilter[]> {
        const rows = (await db.filters.orderBy('createdAt').toArray()).filter(live)
        return rows.map(({ id, name, tags, updatedAt }) => ({ id, name, tags, updatedAt }))
      },

      async create(input: NewSavedFilter): Promise<SavedFilter> {
        const at = stamp()
        const filter = { id: newId(), name: input.name, tags: input.tags, updatedAt: at }
        await write([db.filters], () => db.filters.add({ ...filter, createdAt: at, deletedAt: null }))
        return filter
      },

      async delete(id: string): Promise<void> {
        await write([db.filters], () => tombstone('filters', id))
      }
    },

    onboarding: {
      async getCompleted(): Promise<boolean> {
        return (await db.kv.get('onboardingCompleted'))?.value === true
      },
      async complete(): Promise<void> {
        await db.kv.put({ key: 'onboardingCompleted', value: true })
      }
    }
  }
}

export type LocalStore = ReturnType<typeof createLocalStore>
