import { randomBytes, randomUUID } from 'node:crypto'
import {
  eventFromNew,
  eventSchema,
  focusSessionSchema,
  noteSchema,
  projectSchema,
  savedFilterSchema,
  settingsSchema,
  taskSchema,
  type CalendarEvent,
  type FocusSession,
  type Note,
  type Project,
  type SavedFilter,
  type Settings,
  type Task
} from '@ekagram/contract'
import { hashPassword } from 'better-auth/crypto'
import { eq, sql } from 'drizzle-orm'
import { SESSION_EXPIRES_IN_SECONDS } from '../auth/auth'
import type { Db } from '../db/client'
import {
  focusSessionFromRow,
  eventFromRow,
  eventToRow,
  focusSessionToRow,
  noteFromRow,
  noteToRow,
  projectFromRow,
  projectToRow,
  savedFilterFromRow,
  savedFilterToRow,
  taskFromRow,
  taskToRow
} from '../db/mappers'
import {
  accounts,
  adminStepUps,
  events,
  focusSessions,
  notes,
  projects,
  savedFilters,
  sessions,
  tasks,
  users,
  userSettings
} from '../db/schema'

// Direct inserts for arranging test state quickly (no HTTP, no password hashing unless asked for).
// Entity factories take any contract fields as overrides, validate the result against the contract
// (so a bad override fails here, not as a 500 later) and return the entity as the API serializes it.
// They insert exactly that state: route side effects (e.g. POST /sessions bumping the task's
// completedPomodoros) are not applied.

/** Inserts users directly (verified, role `user`); every app row needs one because of the FK. */
export async function createUsers(db: Db, ...ids: string[]): Promise<void> {
  await db
    .insert(users)
    .values(ids.map((id) => ({ id, name: `User ${id}`, email: `${id}@test.local`, emailVerified: true })))
    .onConflictDoNothing()
}

export async function createUser(db: Db, id: string = randomUUID()): Promise<string> {
  await createUsers(db, id)
  return id
}

/** Promotes an existing user to admin. */
export async function makeAdmin(db: Db, userId: string): Promise<void> {
  const updated = await db.update(users).set({ role: 'admin' }).where(eq(users.id, userId)).returning()
  if (updated.length === 0) throw new Error(`makeAdmin: no user ${userId}`)
}

/** A verified email + password account, created directly (skipping the verification email). */
export async function createAccount(db: Db, email: string, password: string): Promise<string> {
  const id = randomUUID()
  await db.insert(users).values({ id, name: email.split('@')[0], email, emailVerified: true })
  await db.insert(accounts).values({
    id: `${id}-credential`,
    userId: id,
    accountId: id,
    providerId: 'credential',
    password: await hashPassword(password),
    updatedAt: new Date()
  })
  return id
}

export interface TestSession {
  token: string
  /** Request headers that authenticate as the session's user (the bearer flow desktop and Android use). */
  headers: { authorization: string }
}

/**
 * A live session for `userId`, as if they had just signed in (same lifetime, so Better Auth doesn't
 * treat it as due for renewal). The bearer token is the raw session token, which Better Auth's bearer
 * plugin accepts alongside the signed form real clients get from sign-in (auth.db.test.ts covers
 * that); if `requireSignature` is ever enabled, sign it here.
 */
export async function createSession(
  db: Db,
  userId: string,
  { expiresAt = new Date(Date.now() + SESSION_EXPIRES_IN_SECONDS * 1000) }: { expiresAt?: Date } = {}
): Promise<TestSession> {
  const token = randomBytes(24).toString('base64url')
  await db.insert(sessions).values({ id: randomUUID(), userId, token, expiresAt, updatedAt: new Date() })
  return { token, headers: { authorization: `Bearer ${token}` } }
}

/** A new user with a live session: the usual starting point for testing an authenticated route. */
export async function createSignedInUser(
  db: Db,
  { admin = false, steppedUp = admin }: { admin?: boolean; steppedUp?: boolean } = {}
): Promise<TestSession & { id: string }> {
  const id = await createUser(db)
  if (admin) await makeAdmin(db, id)
  const session = await createSession(db, id)
  // An admin who just confirmed their password (#153), unless a test says otherwise.
  if (admin && steppedUp) await stepUp(db, session.token)
  return { id, ...session }
}

/** Records a step-up for the session, as POST /admin/step-up does after a right password. */
export async function stepUp(db: Db, token: string, at = new Date()): Promise<void> {
  const [session] = await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.token, token))
  await db
    .insert(adminStepUps)
    .values({ sessionId: session!.id, at })
    .onConflictDoUpdate({ target: adminStepUps.sessionId, set: { at } })
}

/** One timestamp per entity, like the routes use. */
const timestamps = () => {
  const at = new Date()
  return { at, iso: at.toISOString() }
}

export async function createTask(db: Db, userId: string, overrides: Partial<Task> = {}): Promise<Task> {
  const { at, iso } = timestamps()
  const task = taskSchema.parse({
    id: randomUUID(),
    title: 'Test task',
    dueDate: '2026-01-14',
    completed: false,
    createdAt: iso,
    completedAt: null,
    estimatedPomodoros: 1,
    completedPomodoros: 0,
    priority: false,
    subtasks: [],
    recurrence: null,
    projectId: null,
    tags: [],
    // Same default as POST /tasks: newest last.
    order: at.getTime(),
    updatedAt: iso,
    ...overrides
  } satisfies Task)
  const [row] = await db.insert(tasks).values(taskToRow(userId, task)).returning()
  return taskFromRow(row)
}

export async function createProject(db: Db, userId: string, overrides: Partial<Project> = {}): Promise<Project> {
  const { iso } = timestamps()
  const project = projectSchema.parse({
    id: randomUUID(),
    name: 'Test project',
    color: '#4f46e5',
    createdAt: iso,
    updatedAt: iso,
    ...overrides
  } satisfies Project)
  const [row] = await db.insert(projects).values(projectToRow(userId, project)).returning()
  return projectFromRow(row)
}

export async function createSavedFilter(
  db: Db,
  userId: string,
  overrides: Partial<SavedFilter> = {}
): Promise<SavedFilter> {
  const filter = savedFilterSchema.parse({
    id: randomUUID(),
    name: 'Test filter',
    tags: ['test'],
    updatedAt: timestamps().iso,
    ...overrides
  } satisfies SavedFilter)
  const [row] = await db.insert(savedFilters).values(savedFilterToRow(userId, filter)).returning()
  return savedFilterFromRow(row)
}

export async function createNote(db: Db, userId: string, overrides: Partial<Note> = {}): Promise<Note> {
  const { at, iso } = timestamps()
  const note = noteSchema.parse({
    id: randomUUID(),
    kind: 'note',
    title: 'Test note',
    body: 'Some *Markdown*',
    color: null,
    pinned: false,
    taskId: null,
    eventId: null,
    order: at.getTime(),
    createdAt: iso,
    updatedAt: iso,
    ...overrides
  } satisfies Note)
  const [row] = await db.insert(notes).values(noteToRow(userId, note)).returning()
  return noteFromRow(row)
}

export async function createFocusSession(
  db: Db,
  userId: string,
  overrides: Partial<FocusSession> = {}
): Promise<FocusSession> {
  const { iso } = timestamps()
  const session = focusSessionSchema.parse({
    id: randomUUID(),
    taskId: null,
    startedAt: iso,
    durationSeconds: 25 * 60,
    updatedAt: iso,
    ...overrides
  } satisfies FocusSession)
  const [row] = await db.insert(focusSessions).values(focusSessionToRow(userId, session)).returning()
  return focusSessionFromRow(row)
}

/** Stores the given settings for the user, replacing earlier values (the rest keep their defaults). */
export async function setSettings(db: Db, userId: string, settings: Partial<Settings>): Promise<void> {
  const entries = Object.entries(settingsSchema.partial().parse(settings)).filter(([, value]) => value !== undefined)
  if (entries.length === 0) return
  await db
    .insert(userSettings)
    .values(entries.map(([key, value]) => ({ userId, key, value, updatedAt: new Date() })))
    .onConflictDoUpdate({
      target: [userSettings.userId, userSettings.key],
      set: { value: sql`excluded.value`, updatedAt: sql`excluded.updated_at` }
    })
}

export async function createEvent(
  db: Db,
  userId: string,
  overrides: Partial<CalendarEvent> = {}
): Promise<CalendarEvent> {
  const { iso } = timestamps()
  const event = eventSchema.parse({
    ...eventFromNew(
      {
        title: 'Test event',
        allDay: false,
        start: '2026-10-05T09:00',
        end: '2026-10-05T10:00',
        timeZone: 'Europe/London'
      },
      randomUUID(),
      iso
    ),
    ...overrides
  })
  const [row] = await db.insert(events).values(eventToRow(userId, event)).returning()
  return eventFromRow(row)
}
