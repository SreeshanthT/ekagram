import { afterAll, beforeAll, describe, expect, it } from 'vitest'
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

  it('store settings over the defaults', async () => {
    const user = await createSignedInUser(t.db)
    await setSettings(t.db, user.id, { workDurationMin: 50 })
    expect((await get('/settings', user.headers)).json()).toMatchObject({ workDurationMin: 50 })
  })
})
