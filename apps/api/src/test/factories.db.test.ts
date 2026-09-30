import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { sessions } from '../db/schema'
import type { App } from '../app'
import { createTestApp } from './app'
import { createTestDatabase, type TestDatabase } from './db'
import {
  createFocusSession,
  createProject,
  createSavedFilter,
  createSession,
  createSignedInUser,
  createTask,
  createUser,
  makeAdmin,
  setSettings
} from './factories'

// The factories arrange state directly in the database; these tests check that what they create is
// exactly what the API then sees, so tests built on them test the real thing.

let t: TestDatabase
let app: App

beforeAll(async () => {
  t = await createTestDatabase()
  ;({ app } = await createTestApp(t))
})

afterAll(async () => {
  await app?.close()
  await t?.destroy()
})

const get = (url: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url, headers })

describe('sessions', () => {
  it('authenticate as the user', async () => {
    const user = await createSignedInUser(t.db)
    const res = await get('/me', user.headers)
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ id: user.id, role: 'user', emailVerified: true })
  })

  it('can make an admin', async () => {
    const admin = await createSignedInUser(t.db, { admin: true })
    expect((await get('/me', admin.headers)).json().role).toBe('admin')
  })

  it('look freshly signed in, so the first request does not renew them', async () => {
    const user = await createSignedInUser(t.db)
    const before = await t.db.select().from(sessions).where(eq(sessions.token, user.token))
    await get('/me', user.headers)
    const after = await t.db.select().from(sessions).where(eq(sessions.token, user.token))
    expect(after[0].expiresAt).toEqual(before[0].expiresAt)
  })

  it('refuse to promote a user that does not exist', async () => {
    await expect(makeAdmin(t.db, 'no-such-user')).rejects.toThrow('no user no-such-user')
  })

  it('stop working once expired', async () => {
    const id = await createUser(t.db)
    const expired = await createSession(t.db, id, { expiresAt: new Date(Date.now() - 1000) })
    expect((await get('/me', expired.headers)).statusCode).toBe(401)
  })
})

describe('entities', () => {
  it('are returned by the API exactly as created, and only to their owner', async () => {
    const owner = await createSignedInUser(t.db)
    const other = await createSignedInUser(t.db)
    const project = await createProject(t.db, owner.id, { name: 'Thesis' })
    const task = await createTask(t.db, owner.id, { title: 'Draft', projectId: project.id, tags: ['writing'] })
    const filter = await createSavedFilter(t.db, owner.id, { tags: ['writing'] })
    const session = await createFocusSession(t.db, owner.id, { taskId: task.id })

    expect((await get(`/tasks/${task.id}`, owner.headers)).json()).toEqual(task)
    expect((await get('/projects', owner.headers)).json().items).toEqual([project])
    expect((await get('/filters', owner.headers)).json().items).toEqual([filter])
    expect((await get('/sessions', owner.headers)).json().items).toEqual([session])

    expect((await get(`/tasks/${task.id}`, other.headers)).statusCode).toBe(404)
    expect((await get('/projects', other.headers)).json().items).toEqual([])
  })

  it('store settings over the defaults, replacing earlier values', async () => {
    const user = await createSignedInUser(t.db)
    await setSettings(t.db, user.id, { workDurationMin: 50 })
    await setSettings(t.db, user.id, { workDurationMin: 40 })
    expect((await get('/settings', user.headers)).json()).toMatchObject({ workDurationMin: 40 })
  })

  it('reject overrides the contract would reject, instead of storing them', async () => {
    const id = await createUser(t.db)
    await expect(createProject(t.db, id, { color: 'red' })).rejects.toThrow()
    await expect(createTask(t.db, id, { estimatedPomodoros: 0 })).rejects.toThrow()
    await expect(setSettings(t.db, id, { workDurationMin: 999 })).rejects.toThrow()
  })
})
