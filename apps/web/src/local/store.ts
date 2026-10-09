import type {
  DeletableSyncEntity,
  FocusSession,
  CalendarEvent,
  EventUpdate,
  NewEvent,
  NewNote,
  NewProject,
  NewSavedFilter,
  NewTask,
  Note,
  NoteUpdate,
  Project,
  SavedFilter,
  Settings,
  SyncMutation,
  Task,
  TaskUpdate
} from '@ekagram/contract'
import {
  DEFAULT_SETTINGS,
  HEX_COLOR_PATTERN,
  NOTE_BODY_MAX_LENGTH,
  NOTE_TITLE_MAX_LENGTH
} from '@ekagram/contract/constants'
import { EVENT_FIELDS, eventProblems, newEventRecord, normalizeEvent } from '@ekagram/contract/event-rules'
import type { Table } from 'dexie'
import { mutationRecordId } from '@ekagram/sync-client'
import Dexie from 'dexie'
import { recordTables, tablesByEntity, type LocalDatabase, type Stored, type StoredFilter } from './db'

// Every read and write of the browser's local data, with the desktop's rules (apps/desktop/src/main/
// db.ts) so both behave the same and sync the same way later:
// - deletes leave tombstones (deletedAt), never returned by reads, purged after 30 days;
// - a deleted task can be restored while its undo window is open in this page;
// - every write stamps updatedAt strictly later than both the clock's last value and the record's
//   current one, since sync keeps only a strictly newer edit (last write wins);
// - settings are stored per key, only where they differ (absent = default).
// Signed in (`syncing`), every write also queues its sync mutation in the same transaction (#124), so
// the outbox can never miss a change or hold one that didn't happen.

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

/** The fields a note edit may change. */
const NOTE_FIELDS = ['kind', 'title', 'body', 'color', 'pinned', 'taskId', 'eventId', 'order'] as const

const optionalId = (v: unknown) => v === null || (typeof v === 'string' && v.trim().length > 0 && v.length <= 200)

/** What's wrong with a note by the contract's rules, or null: the web app checks here what the desktop
 *  and the API check with the contract's schemas, so it never stores a note the server would refuse. */
export function noteProblem(note: Omit<Note, 'id' | 'createdAt' | 'updatedAt'>): string | null {
  if (note.kind !== 'note' && note.kind !== 'sticky') return 'kind'
  if (typeof note.title !== 'string' || note.title.length > NOTE_TITLE_MAX_LENGTH) return 'title'
  if (typeof note.body !== 'string' || note.body.length > NOTE_BODY_MAX_LENGTH) return 'body'
  if (note.color !== null && !(typeof note.color === 'string' && HEX_COLOR_PATTERN.test(note.color))) return 'color'
  if (typeof note.pinned !== 'boolean') return 'pinned'
  if (!optionalId(note.taskId)) return 'taskId'
  if (!optionalId(note.eventId)) return 'eventId'
  if (typeof note.order !== 'number' || !Number.isFinite(note.order)) return 'order'
  return null
}

function checkNote<T extends Omit<Note, 'id' | 'createdAt' | 'updatedAt'>>(note: T): T {
  const problem = noteProblem(note)
  if (problem) throw new Error(`Invalid note: ${problem}`)
  return note
}

/** Notes in their manual order, ties by id (as on the desktop), so every device agrees. */
export const byNoteOrder = (a: Note, b: Note) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** The event, or an error naming what's wrong with it: the same rules as the desktop and the API, so
 *  this browser never stores an event the server would refuse. */
function checkEvent<T extends CalendarEvent>(event: T): T {
  // Trimmed as the schema trims, so this browser keeps the same copy as the desktop and the server.
  const normalized = normalizeEvent(event)
  const problems = eventProblems(normalized)
  if (problems.length > 0) throw new Error(`Invalid event: ${problems.map((p) => `${p.path} ${p.message}`).join('; ')}`)
  return normalized
}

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
  /** Queue every change for sync (a signed-in account's database). */
  syncing?: boolean
}

/** A filter as sync sends it (no creation time, no tombstone). */
const filterData = ({ id, name, tags, updatedAt }: StoredFilter): SavedFilter => ({ id, name, tags, updatedAt })

export function createLocalStore(
  db: LocalDatabase,
  { now = Date.now, newId = () => crypto.randomUUID(), onWrite, syncing = false }: LocalStoreOptions = {}
) {
  let lastStamp = 0
  /** Tasks deleted in this page whose undo window is still open. */
  const undoable = new Set<string>()
  /** Notes and events deleted in this page, restorable (an undo); for an event, every record its
   *  delete removed and the occurrence it added to its series' exdates. */
  const undoableNotes = new Set<string>()
  const undoableEvents = new Map<string, { ids: string[]; exdate?: { seriesId: string; start: string } }>()

  /** Clears a record's deletion with a newer write than it, so it comes back everywhere. */
  async function revive<T extends { deletedAt: string | null; updatedAt: string }>(
    table: 'notes' | 'events',
    id: string
  ): Promise<T | null> {
    const record = (await db.table(table).get(id)) as T | undefined
    if (!record) return null
    const next = { ...record, deletedAt: null, updatedAt: stamp(record.updatedAt) }
    await db.table(table).put(next)
    await queue(upsert(ENTITY_OF[table], strip(next as never)))
    return next
  }
  /** Counted by Dexie's hooks whenever a write really creates, changes or deletes something. */
  let changes = 0
  // The outbox counts too: queueing held records again changes nothing else, but must reach the tab
  // that syncs.
  for (const table of [...recordTables(db), db.settings, db.outbox]) {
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

  /** Runs a write in one transaction (with the outbox, when syncing); other tabs hear about it only
   *  if something changed. */
  async function write<T>(tables: Table[], fn: () => Promise<T>): Promise<T> {
    const before = changes
    const result = await db.transaction('rw', syncing ? [...tables, db.outbox, db.held] : tables, fn)
    // Overlapping writes can only cause an extra notice, never a missed one.
    if (changes !== before) onWrite?.()
    return result
  }

  /** Queues mutations for sync, inside the write's transaction. A record deleted here needs no room
   *  under a plan limit any more, so it stops being held. */
  async function queue(...mutations: SyncMutation[]): Promise<void> {
    if (!syncing || mutations.length === 0) return
    await db.outbox.bulkAdd(
      mutations.map((mutation) => ({
        mutationId: mutation.mutationId,
        entity: mutation.entity,
        recordId: mutationRecordId(mutation),
        mutation
      }))
    )
    for (const m of mutations) {
      if (m.op === 'delete') await db.held.delete([m.entity as DeletableSyncEntity, m.id])
    }
  }

  const upsert = (entity: SyncMutation['entity'], data: unknown): SyncMutation =>
    ({ mutationId: newId(), op: 'upsert', entity, data }) as SyncMutation
  const remove = (entity: DeletableSyncEntity, id: string, updatedAt: string): SyncMutation => ({
    mutationId: newId(),
    op: 'delete',
    entity,
    id,
    updatedAt
  })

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

  const ENTITY_OF = {
    tasks: 'task',
    projects: 'project',
    filters: 'savedFilter',
    notes: 'note',
    events: 'event'
  } as const

  /** Deletes a live record (leaving a tombstone) and queues the delete; false if it wasn't live. */
  async function tombstone(table: keyof typeof ENTITY_OF, id: string): Promise<boolean> {
    const record = await db.table(table).get(id)
    if (!live(record as { deletedAt: string | null } | undefined)) return false
    const at = stamp((record as { updatedAt: string }).updatedAt)
    await db.table(table).update(id, { deletedAt: at, updatedAt: at })
    await queue(remove(ENTITY_OF[table], id, at))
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
      await db.transaction('rw', recordTables(db), async () => {
        for (const table of recordTables(db)) {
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
        await write([db.tasks], async () => {
          await db.tasks.add(task)
          await queue(upsert('task', strip(task)))
        })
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
          await queue(upsert('task', strip(next)))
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
          // A newer write than the delete, so it brings the task back everywhere.
          await queue(upsert('task', strip(next)))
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
          await queue(upsert('task', strip(completed)), upsert('task', strip(next)))
          return { completedTask: strip(completed), nextTask: strip(next) }
        })
      },

      /** A finished focus session on a task (the timer calls this). */
      async incrementCompletedPomodoro(id: string): Promise<void> {
        await write([db.tasks], async () => {
          const task = await db.tasks.get(id)
          if (!live(task)) return
          const next = { ...task, completedPomodoros: task.completedPomodoros + 1, updatedAt: stamp(task.updatedAt) }
          await db.tasks.put(next)
          await queue(upsert('task', strip(next)))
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
          await queue(...changed.map((row) => upsert('setting', row)))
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
        await write([db.sessions], async () => {
          await db.sessions.add(session)
          await queue(upsert('focusSession', strip(session)))
        })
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
        await write([db.projects], async () => {
          await db.projects.add(project)
          await queue(upsert('project', strip(project)))
        })
        return strip(project)
      },

      /** Deletes the project and unlinks every task and event that was in it (deleted ones too). */
      async delete(id: string): Promise<void> {
        await write([db.projects, db.tasks, db.events], async () => {
          await tombstone('projects', id)
          const linked = await db.tasks.where('projectId').equals(id).toArray()
          const unlinked = linked.map((t) => ({ ...t, projectId: null, updatedAt: stamp(t.updatedAt) }))
          await db.tasks.bulkPut(unlinked)
          // Only live tasks are pushed: an upsert of a deleted one would bring it back.
          await queue(...unlinked.filter((t) => live(t)).map((t) => upsert('task', strip(t))))
          const linkedEvents = await db.events.where('projectId').equals(id).toArray()
          const unlinkedEvents = linkedEvents.map((e) => ({ ...e, projectId: null, updatedAt: stamp(e.updatedAt) }))
          await db.events.bulkPut(unlinkedEvents)
          await queue(...unlinkedEvents.filter((e) => live(e)).map((e) => upsert('event', strip(e))))
        })
      }
    },

    filters: {
      async getAll(): Promise<SavedFilter[]> {
        return (await db.filters.orderBy('createdAt').toArray()).filter(live).map(filterData)
      },

      async create(input: NewSavedFilter): Promise<SavedFilter> {
        const at = stamp()
        const filter = { id: newId(), name: input.name, tags: input.tags, updatedAt: at }
        await write([db.filters], async () => {
          await db.filters.add({ ...filter, createdAt: at, deletedAt: null })
          await queue(upsert('savedFilter', filter))
        })
        return filter
      },

      async delete(id: string): Promise<void> {
        await write([db.filters], () => tombstone('filters', id))
      }
    },

    notes: {
      async get(id: string): Promise<Note | null> {
        const note = await db.notes.get(id)
        return live(note) ? strip(note) : null
      },

      /** Live notes and sticky notes, in their manual order. */
      async getAll(): Promise<Note[]> {
        return (await db.notes.toArray()).filter(live).map(strip).sort(byNoteOrder)
      },

      async create(input: NewNote): Promise<Note> {
        const at = stamp()
        const note: Stored<Note> = {
          id: newId(),
          kind: input.kind,
          title: input.title.trim(),
          body: input.body,
          color: input.color ?? null,
          pinned: input.pinned ?? false,
          taskId: input.taskId ?? null,
          eventId: input.eventId ?? null,
          // Same default as the desktop app: newest last unless placed.
          order: input.order ?? Date.parse(at),
          createdAt: at,
          updatedAt: at,
          deletedAt: null
        }
        checkNote(note)
        await write([db.notes], async () => {
          await db.notes.add(note)
          await queue(upsert('note', strip(note)))
        })
        return strip(note)
      },

      /** Applies a partial edit; null if the note isn't there. An edit that changes nothing writes
       *  nothing: a newer stamp on an unchanged copy could undo another device's edit. */
      async update(id: string, updates: NoteUpdate): Promise<Note | null> {
        return write([db.notes], async () => {
          const note = await db.notes.get(id)
          if (!live(note)) return null
          const changes: Partial<Note> = {}
          for (const key of NOTE_FIELDS) {
            if (updates[key] !== undefined) (changes as Record<string, unknown>)[key] = updates[key]
          }
          if (typeof changes.title === 'string') changes.title = changes.title.trim()
          const merged = checkNote({ ...note, ...changes })
          if (NOTE_FIELDS.every((key) => merged[key] === note[key])) return strip(note)
          const next = { ...merged, updatedAt: stamp(note.updatedAt) }
          await db.notes.put(next)
          await queue(upsert('note', strip(next)))
          return strip(next)
        })
      },

      async delete(id: string): Promise<void> {
        await write([db.notes], async () => {
          if (await tombstone('notes', id)) undoableNotes.add(id)
        })
      },

      async restore(id: string): Promise<Note | null> {
        if (!undoableNotes.delete(id)) return null
        return write([db.notes], async () => {
          const note = await revive<Stored<Note>>('notes', id)
          return note ? strip(note) : null
        })
      }
    },

    events: {
      /** Live events: series, one-off events and overrides (expanding repeats is the calendar's job). */
      async getAll(): Promise<CalendarEvent[]> {
        return (await db.events.toArray())
          .filter(live)
          .map(strip)
          .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      },

      async create(input: NewEvent): Promise<CalendarEvent> {
        const event: Stored<CalendarEvent> = { ...checkEvent(newEventRecord(input, newId(), stamp())), deletedAt: null }
        await write([db.events], async () => {
          await db.events.add(event)
          await queue(upsert('event', strip(event)))
        })
        return strip(event)
      },

      /** Applies an edit, which must leave a valid event; null if it isn't there. An edit that changes
       *  nothing writes nothing (a newer stamp on an unchanged copy could undo another device's edit). */
      async update(id: string, updates: EventUpdate): Promise<CalendarEvent | null> {
        return write([db.events], async () => {
          const event = await db.events.get(id)
          if (!live(event)) return null
          const changes: Partial<CalendarEvent> = {}
          for (const key of EVENT_FIELDS) {
            if (updates[key] !== undefined) (changes as Record<string, unknown>)[key] = updates[key]
          }
          const merged = checkEvent({ ...event, ...changes })
          const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
          if (EVENT_FIELDS.every((key) => same(merged[key], event[key]))) return strip(event)
          const next = { ...merged, updatedAt: stamp(event.updatedAt) }
          await db.events.put(next)
          await queue(upsert('event', strip(next)))
          return strip(next)
        })
      },

      /**
       * Deletes an event. A series takes its overrides with it (even ones that arrived after the series
       * was deleted elsewhere). Deleting an override removes that occurrence from its series (in
       * exdates), so the original occurrence doesn't come back.
       */
      async delete(id: string): Promise<void> {
        await write([db.events], async () => {
          const event = await db.events.get(id)
          const removed: string[] = []
          if (await tombstone('events', id)) removed.push(id)
          const overrides = await db.events.where('recurringEventId').equals(id).toArray()
          for (const o of overrides.filter(live)) if (await tombstone('events', o.id)) removed.push(o.id)
          if (removed.length > 0) undoableEvents.set(id, { ids: removed })
          if (!live(event) || !event.recurringEventId || !event.originalStart) return
          const series = await db.events.get(event.recurringEventId)
          if (!live(series) || series.exdates.includes(event.originalStart)) return
          const next = {
            ...series,
            exdates: [...series.exdates, event.originalStart],
            updatedAt: stamp(series.updatedAt)
          }
          await db.events.put(next)
          await queue(upsert('event', strip(next)))
          const undo = undoableEvents.get(id)
          if (undo) undo.exdate = { seriesId: series.id, start: event.originalStart }
        })
      },

      /** Brings back an event deleted in this page, as it was (its overrides, its occurrence). */
      async restore(id: string): Promise<CalendarEvent | null> {
        const undo = undoableEvents.get(id)
        if (!undo) return null
        undoableEvents.delete(id)
        return write([db.events], async () => {
          let restored: CalendarEvent | null = null
          for (const recordId of undo.ids) {
            const event = await revive<Stored<CalendarEvent>>('events', recordId)
            if (event && recordId === id) restored = strip(event)
          }
          if (undo.exdate) {
            const series = await db.events.get(undo.exdate.seriesId)
            if (live(series) && series.exdates.includes(undo.exdate.start)) {
              const next = {
                ...series,
                exdates: series.exdates.filter((d) => d !== undo.exdate!.start),
                updatedAt: stamp(series.updatedAt)
              }
              await db.events.put(next)
              await queue(upsert('event', strip(next)))
            }
          }
          return restored
        })
      }
    },

    /**
     * Copies another database's live records and settings in (a browser's local data joining its
     * account on first sign-in), queued for upload. Ids and edit times are kept, and a record this
     * database already has is taken only if the other copy is newer, as on the desktop.
     */
    async adopt(from: LocalDatabase, { deletions = false }: { deletions?: boolean } = {}): Promise<number> {
      const [tasks, projects, sessions, filters, notes, events, settings] = await Promise.all([
        from.tasks.toArray(),
        from.projects.toArray(),
        from.sessions.toArray(),
        from.filters.toArray(),
        from.notes.toArray(),
        from.events.toArray(),
        from.settings.toArray()
      ])
      // A first sign-in brings live records only. A restored backup also brings its deletions, so a
      // record deleted after this copy was edited is deleted here too (whichever is newer wins).
      const take = <T extends { deletedAt: string | null }>(rows: T[]) => (deletions ? rows : rows.filter(live))
      const liveTasks = take(tasks)
      const liveProjects = take(projects)
      const liveSessions = take(sessions)
      const liveFilters = take(filters)
      const liveNotes = take(notes)
      const liveEvents = take(events)
      /** The incoming rows that are new here, or newer than what's here. */
      async function newer<T extends { updatedAt: string }>(table: Table, rows: T[], key: (row: T) => string) {
        const existing = (await table.bulkGet(rows.map(key))) as (T | undefined)[]
        return rows.filter((row, i) => !existing[i] || Date.parse(row.updatedAt) > Date.parse(existing[i]!.updatedAt))
      }
      return write([...recordTables(db), db.settings], async () => {
        const t = await newer(db.tasks, liveTasks, (r) => r.id!)
        const p = await newer(db.projects, liveProjects, (r) => r.id!)
        const x = await newer(db.sessions, liveSessions, (r) => r.id!)
        const f = await newer(db.filters, liveFilters, (r) => r.id!)
        const n = await newer(db.notes, liveNotes, (r) => r.id!)
        const e = await newer(db.events, liveEvents, (r) => r.id!)
        const known = new Set<string>(SETTING_KEYS)
        const s = await newer(
          db.settings,
          settings.filter((r) => known.has(r.key)),
          (r) => r.key!
        )
        await db.tasks.bulkPut(t)
        await db.projects.bulkPut(p)
        await db.sessions.bulkPut(x)
        await db.filters.bulkPut(f)
        await db.notes.bulkPut(n)
        await db.events.bulkPut(e)
        await db.settings.bulkPut(s)
        const send = (
          entity: DeletableSyncEntity,
          r: Stored<{ id: string; updatedAt: string }>,
          data: () => unknown
        ) => (r.deletedAt ? remove(entity, r.id, r.updatedAt) : upsert(entity, data()))
        await queue(
          ...t.map((r) => send('task', r, () => strip(r))),
          ...p.map((r) => send('project', r, () => strip(r))),
          ...x.map((r) => send('focusSession', r, () => strip(r))),
          ...f.map((r) => send('savedFilter', r, () => filterData(r))),
          ...n.map((r) => send('note', r, () => strip(r))),
          ...e.map((r) => send('event', r, () => strip(r))),
          ...s.map((r) => upsert('setting', r))
        )
        return t.length + p.length + x.length + f.length + n.length + e.length
      })
    },

    /** Records held back by a plan limit, by entity. */
    async heldCounts(): Promise<Partial<Record<DeletableSyncEntity, number>>> {
      const counts: Partial<Record<DeletableSyncEntity, number>> = {}
      for (const row of await db.held.toArray()) counts[row.entity] = (counts[row.entity] ?? 0) + 1
      return counts
    },

    /** Holds a record the server refused for a plan limit: kept here, out of resync pruning. */
    async hold(entity: DeletableSyncEntity, id: string): Promise<void> {
      if (await db.held.get([entity, id])) return // keeps its place in line
      await db.held.put({ entity, recordId: id, heldAt: now() })
    },

    /**
     * Queues held records for upload again, oldest first, up to the room given per entity (null for
     * all), and stops holding those. The server holds back any that still don't fit.
     */
    async requeueHeld(room: Partial<Record<DeletableSyncEntity, number | null>>): Promise<number> {
      const tables = tablesByEntity(db)
      return write(recordTables(db), async () => {
        let count = 0
        for (const [entity, max] of Object.entries(room) as [DeletableSyncEntity, number | null][]) {
          if (max === 0) continue
          const oldestFirst = db.held.where('[entity+heldAt]').between([entity, Dexie.minKey], [entity, Dexie.maxKey])
          const held = await (max === null ? oldestFirst : oldestFirst.limit(max)).toArray()
          for (const { recordId } of held) {
            const record = (await tables[entity].get(recordId)) as Stored<object> | undefined
            await db.held.delete([entity, recordId])
            if (!live(record)) continue
            const data = entity === 'savedFilter' ? filterData(record as StoredFilter) : strip(record)
            await queue(upsert(entity, data))
            count++
          }
        }
        return count
      })
    },

    /** Live records and settings here: what a user would bring along or lose. */
    async countRecords(): Promise<{ records: number; settings: number }> {
      const counts = await Promise.all(
        recordTables(db).map(
          async (table) => (await (table as Table<{ deletedAt: string | null }>).toArray()).filter(live).length
        )
      )
      return { records: counts.reduce((a, b) => a + b, 0), settings: await db.settings.count() }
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
