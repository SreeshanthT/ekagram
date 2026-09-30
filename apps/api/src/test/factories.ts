import { randomBytes, randomUUID } from 'node:crypto'
import type { FocusSession, Project, SavedFilter, Settings, Task } from '@ekagram/contract'
import { hashPassword } from 'better-auth/crypto'
import { eq } from 'drizzle-orm'
import type { Db } from '../db/client'
import {
  focusSessionFromRow,
  focusSessionToRow,
  projectFromRow,
  projectToRow,
  savedFilterFromRow,
  savedFilterToRow,
  taskFromRow,
  taskToRow
} from '../db/mappers'
import { accounts, focusSessions, projects, savedFilters, sessions, tasks, users, userSettings } from '../db/schema'

// Direct inserts for arranging test state quickly (no HTTP, no password hashing unless asked for).
// Entity factories take any contract fields as overrides and return what the API would return.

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
  await db.update(users).set({ role: 'admin' }).where(eq(users.id, userId))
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

/** A live session for `userId`, as if they had signed in. */
export async function createSession(
  db: Db,
  userId: string,
  { expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000) }: { expiresAt?: Date } = {}
): Promise<TestSession> {
  const token = randomBytes(24).toString('base64url')
  await db.insert(sessions).values({ id: randomUUID(), userId, token, expiresAt, updatedAt: new Date() })
  return { token, headers: { authorization: `Bearer ${token}` } }
}

/** A new user with a live session: the usual starting point for testing an authenticated route. */
export async function createSignedInUser(
  db: Db,
  { admin = false }: { admin?: boolean } = {}
): Promise<TestSession & { id: string }> {
  const id = await createUser(db)
  if (admin) await makeAdmin(db, id)
  return { id, ...(await createSession(db, id)) }
}

const now = () => new Date().toISOString()

export async function createTask(db: Db, userId: string, overrides: Partial<Task> = {}): Promise<Task> {
  const task: Task = {
    id: randomUUID(),
    title: 'Test task',
    dueDate: '2026-01-14',
    completed: false,
    createdAt: now(),
    completedAt: null,
    estimatedPomodoros: 1,
    completedPomodoros: 0,
    priority: false,
    subtasks: [],
    recurrence: null,
    projectId: null,
    tags: [],
    order: 0,
    updatedAt: now(),
    ...overrides
  }
  const [row] = await db.insert(tasks).values(taskToRow(userId, task)).returning()
  return taskFromRow(row)
}

export async function createProject(db: Db, userId: string, overrides: Partial<Project> = {}): Promise<Project> {
  const project: Project = {
    id: randomUUID(),
    name: 'Test project',
    color: '#4f46e5',
    createdAt: now(),
    updatedAt: now(),
    ...overrides
  }
  const [row] = await db.insert(projects).values(projectToRow(userId, project)).returning()
  return projectFromRow(row)
}

export async function createSavedFilter(
  db: Db,
  userId: string,
  overrides: Partial<SavedFilter> = {}
): Promise<SavedFilter> {
  const filter: SavedFilter = { id: randomUUID(), name: 'Test filter', tags: ['test'], updatedAt: now(), ...overrides }
  const [row] = await db.insert(savedFilters).values(savedFilterToRow(userId, filter)).returning()
  return savedFilterFromRow(row)
}

export async function createFocusSession(
  db: Db,
  userId: string,
  overrides: Partial<FocusSession> = {}
): Promise<FocusSession> {
  const session: FocusSession = {
    id: randomUUID(),
    taskId: null,
    startedAt: now(),
    durationSeconds: 25 * 60,
    updatedAt: now(),
    ...overrides
  }
  const [row] = await db.insert(focusSessions).values(focusSessionToRow(userId, session)).returning()
  return focusSessionFromRow(row)
}

/** Stores the given settings for the user (the rest keep their defaults). */
export async function setSettings(db: Db, userId: string, settings: Partial<Settings>): Promise<void> {
  const entries = Object.entries(settings)
  if (entries.length === 0) return
  await db.insert(userSettings).values(entries.map(([key, value]) => ({ userId, key, value, updatedAt: new Date() })))
}
