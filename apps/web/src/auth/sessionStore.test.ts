import { describe, expect, it, vi } from 'vitest'
import type { AuthClient, SessionUser } from './authClient'
import { createSessionStore } from './sessionStore'

const alice: SessionUser = { id: 'u1', email: 'alice@example.com', name: 'Alice', emailVerified: true }
const KEY = 'ekagram.lastSession'

function memory(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial))
  return {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => {
      items.set(k, v)
    },
    items
  }
}

type Session = Awaited<ReturnType<AuthClient['getSession']>>
const authWith = (session: Session) =>
  ({
    getSession: vi.fn(async () => session),
    signOut: vi.fn(async () => ({ ok: true as const, value: null }))
  }) as unknown as AuthClient
const rememberedUser = (m: ReturnType<typeof memory>) => JSON.parse(m.items.get(KEY)!).user

describe('session store', () => {
  it('starts from the last answer it remembers, so the app opens offline', () => {
    const m = memory({ [KEY]: JSON.stringify({ user: alice }) })
    expect(createSessionStore(authWith({ ok: true, value: null }), m).getState().user).toEqual(alice)
    expect(createSessionStore(authWith({ ok: true, value: null }), memory()).getState().user).toBeUndefined()
  })

  it('keeps what it knew when the server cannot be reached', async () => {
    const m = memory({ [KEY]: JSON.stringify({ user: alice }) })
    const store = createSessionStore(authWith({ ok: false, reason: 'offline' }), m)
    await store.getState().refresh()
    expect(store.getState()).toMatchObject({ user: alice, problem: 'offline' })
    expect(rememberedUser(m)).toEqual(alice)
  })

  it('remembers each answer from the server, signed out included', async () => {
    const m = memory({ [KEY]: JSON.stringify({ user: alice }) })
    const store = createSessionStore(authWith({ ok: true, value: null }), m)
    await store.getState().refresh()
    expect(store.getState().user).toBeNull()
    expect(rememberedUser(m)).toBeNull()
  })

  it('stops remembering at once on sign-out, before the page moves on', async () => {
    const m = memory({ [KEY]: JSON.stringify({ user: alice }) })
    const store = createSessionStore(authWith({ ok: true, value: alice }), m)
    store.getState().stopRemembering()
    expect(store.getState().user).toEqual(alice)
    expect(rememberedUser(m)).toBeNull()
    await store.getState().signOut()
    expect(store.getState().user).toBeNull()
  })

  it('ignores a damaged memory', () => {
    const m = memory({ [KEY]: '{not json' })
    expect(createSessionStore(authWith({ ok: true, value: null }), m).getState().user).toBeUndefined()
  })
})
