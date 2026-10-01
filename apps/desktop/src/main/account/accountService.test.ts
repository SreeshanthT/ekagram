import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AccountStatus, SyncMutation } from '@ekagram/contract'
import { MemoryStorage } from '@ekagram/sync-client'
import { FakeNetwork, FakeServer } from '@ekagram/sync-client/testing'
import { AccountService, type AccountDeps } from './accountService'
import type { AuthApi } from './authApi'
import type { StoredSession } from './tokenStore'

const alice = { id: 'alice', email: 'alice@example.com', name: 'Alice' }
const bob = { id: 'bob', email: 'bob@example.com', name: 'Bob' }

function setup(options: { stored?: StoredSession; syncEnabled?: boolean; owner?: string } = {}) {
  const server = new FakeServer()
  const network = new FakeNetwork(server)
  const storage = new MemoryStorage()
  const statuses: AccountStatus[] = []
  let stored = options.stored ?? null
  let syncEnabled = options.syncEnabled ?? false
  let owner: string | null = options.owner ?? null
  let changeListener: (() => void) | null = null
  const tokensSeen: (string | null)[] = []

  const auth = {
    signIn: vi.fn(async ({ email }: { email: string }) =>
      email === bob.email
        ? { ok: true as const, value: { token: 'bob-token', user: bob } }
        : email === alice.email
          ? { ok: true as const, value: { token: `alice-token-${auth.signIn.mock.calls.length}`, user: alice } }
          : { ok: false as const, reason: 'invalid_credentials' as const }
    ),
    signUp: vi.fn(async () => ({ ok: true as const, value: null })),
    signOut: vi.fn(async () => {})
  }
  const db = {
    isSyncEnabled: () => syncEnabled,
    getSyncAccountId: () => owner,
    enableSync: vi.fn((accountId: string) => {
      syncEnabled = true
      owner = accountId
    }),
    disableSync: vi.fn(() => {
      syncEnabled = false
      storage.outbox = []
      storage.cursor = '0'
    }),
    setLocalChangeListener: (listener: (() => void) | null) => {
      changeListener = listener
    }
  }
  const deps: AccountDeps = {
    auth: auth as unknown as AuthApi,
    session: {
      load: () => stored,
      save: (s) => {
        stored = s
      },
      clear: () => {
        stored = null
      }
    },
    db,
    storage,
    transport: (token) => ({
      push: (m) => {
        tokensSeen.push(token())
        return network.push(m)
      },
      pull: (since, limit) => {
        tokensSeen.push(token())
        return network.pull(since, limit)
      }
    }),
    onStatus: (s) => statuses.push(s),
    onSessionNotSaved: vi.fn()
  }
  const service = new AccountService(deps)
  return {
    service,
    deps,
    server,
    network,
    storage,
    statuses,
    auth,
    db,
    tokensSeen,
    stored: () => stored,
    changed: () => changeListener?.()
  }
}

const task = (id: string, title: string): SyncMutation => ({
  mutationId: `m-${id}-${title}`,
  op: 'upsert',
  entity: 'task',
  data: {
    id,
    title,
    dueDate: '2026-01-01',
    completed: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    estimatedPomodoros: 1,
    completedPomodoros: 0,
    priority: false,
    subtasks: [],
    recurrence: null,
    projectId: null,
    tags: [],
    order: 0,
    updatedAt: new Date().toISOString()
  }
})

afterEach(() => {
  vi.useRealTimers()
})

describe('AccountService', () => {
  it('starts in local mode with nothing stored', () => {
    const { service, statuses, db } = setup()
    service.init()
    expect(statuses.at(-1)).toEqual({ user: null, sync: null })
    expect(db.enableSync).not.toHaveBeenCalled()
  })

  it('signs in, switches the database to sync mode and syncs', async () => {
    const t = setup()
    t.service.init()
    t.storage.write(task('t1', 'Made before signing in'))

    expect(await t.service.signIn({ email: alice.email, password: 'pw' })).toEqual({ ok: true })
    await t.service.syncNow()

    expect(t.db.enableSync).toHaveBeenCalledOnce()
    expect(t.stored()).toEqual({ token: 'alice-token-1', user: alice })
    expect([...t.server.live('task').keys()]).toEqual(['t1'])
    expect(t.tokensSeen.every((tok) => tok === 'alice-token-1')).toBe(true)
    expect(t.statuses.at(-1)).toMatchObject({ user: alice, sync: { state: 'idle', pending: 0 } })
    t.service.shutdown()
  })

  it('changes nothing when signing in fails', async () => {
    const t = setup()
    t.service.init()
    expect(await t.service.signIn({ email: 'nobody@example.com', password: 'pw' })).toEqual({
      ok: false,
      reason: 'invalid_credentials'
    })
    expect(t.db.enableSync).not.toHaveBeenCalled()
    expect(t.stored()).toBeNull()
  })

  it('pushes local changes soon after they happen', async () => {
    vi.useFakeTimers()
    const t = setup()
    t.service.init()
    await t.service.signIn({ email: alice.email, password: 'pw' })
    await vi.advanceTimersByTimeAsync(0)
    t.storage.write(task('t2', 'New'))
    t.changed()
    await vi.advanceTimersByTimeAsync(2000)
    expect(t.server.live('task').has('t2')).toBe(true)
    t.service.shutdown()
  })

  it('resumes syncing after a restart', async () => {
    const t = setup({ stored: { token: 'kept', user: alice }, syncEnabled: true })
    t.storage.write(task('t3', 'Pending before quitting'))
    t.service.init()
    await t.service.syncNow()
    expect(t.server.live('task').has('t3')).toBe(true)
    expect(t.db.enableSync).not.toHaveBeenCalled() // nothing to re-upload
    expect(t.tokensSeen[0]).toBe('kept')
    t.service.shutdown()
  })

  it('takes a new token after the session expired, without uploading everything again', async () => {
    const t = setup()
    t.service.init()
    await t.service.signIn({ email: alice.email, password: 'pw' })
    await t.service.syncNow()
    t.network.failNext({ kind: 'status', status: 401 })
    await t.service.syncNow()
    expect(t.statuses.at(-1)?.sync?.state).toBe('unauthorized')

    await t.service.signIn({ email: alice.email, password: 'pw' })
    await t.service.syncNow()
    expect(t.db.enableSync).toHaveBeenCalledOnce()
    expect(t.tokensSeen.at(-1)).toBe('alice-token-2')
    expect(t.statuses.at(-1)?.sync?.state).toBe('idle')
    t.service.shutdown()
  })

  it("refuses another account while this device holds the first one's data, signed in or not", async () => {
    const t = setup()
    t.service.init()
    await t.service.signIn({ email: alice.email, password: 'pw' })
    expect(await t.service.signIn({ email: bob.email, password: 'pw' })).toEqual({ ok: false, reason: 'other_account' })
    expect(t.auth.signOut).toHaveBeenCalledWith('bob-token') // the session just created is ended
    expect(t.stored()?.user).toEqual(alice)

    await t.service.signOut()
    expect(await t.service.signIn({ email: bob.email, password: 'pw' })).toEqual({ ok: false, reason: 'other_account' })
    expect(t.db.enableSync).toHaveBeenCalledOnce()
    expect(t.statuses.at(-1)).toEqual({ user: null, sync: null })

    // The account the data belongs to can always come back.
    expect(await t.service.signIn({ email: alice.email, password: 'pw' })).toEqual({ ok: true })
    t.service.shutdown()
  })

  it("drops a stored session that doesn't match the account owning the data", () => {
    const t = setup({ stored: { token: 'bob-token', user: bob }, owner: alice.id })
    t.service.init()
    expect(t.stored()).toBeNull()
    expect(t.statuses.at(-1)).toEqual({ user: null, sync: null })
  })

  it('stays signed in for this run when the session cannot be saved', async () => {
    const t = setup()
    t.deps.session.save = () => {
      throw new Error('disk full')
    }
    t.service.init()
    expect(await t.service.signIn({ email: alice.email, password: 'pw' })).toEqual({ ok: true })
    await t.service.syncNow()
    expect(t.deps.onSessionNotSaved).toHaveBeenCalled()
    expect(t.statuses.at(-1)).toMatchObject({ user: alice, sync: { state: 'idle' } })
    t.service.shutdown()
  })

  it('ignores an engine still finishing after sign-out: no writes, no status', async () => {
    const t = setup()
    t.service.init()
    await t.service.signIn({ email: alice.email, password: 'pw' })
    await t.service.syncNow()
    t.server.writeDirect(task('late', 'Arrives after sign-out'))
    let release!: () => void
    const realPull = t.network.pull.bind(t.network)
    vi.spyOn(t.network, 'pull').mockImplementationOnce(async (since, limit) => {
      await new Promise<void>((resolve) => (release = resolve))
      return realPull(since, limit)
    })
    const inFlight = t.service.syncNow()
    await new Promise((resolve) => setTimeout(resolve, 0))
    vi.useFakeTimers()
    const signingOut = t.service.signOut()
    await vi.advanceTimersByTimeAsync(5000)
    await signingOut
    vi.useRealTimers()
    release()
    await inFlight
    expect(t.storage.records.has('task:late')).toBe(false)
    expect(t.statuses.at(-1)).toEqual({ user: null, sync: null })
  })

  it('completes sign-out even if the last push fails outright', async () => {
    const t = setup()
    t.service.init()
    await t.service.signIn({ email: alice.email, password: 'pw' })
    await t.service.syncNow()
    vi.spyOn(t.storage, 'outboxSize').mockRejectedValue(new Error('database locked'))
    await t.service.signOut()
    expect(t.stored()).toBeNull()
    expect(t.db.disableSync).toHaveBeenCalled()
  })

  it('signs out: pushes what it can, ends the session and returns to local mode', async () => {
    const t = setup()
    t.service.init()
    await t.service.signIn({ email: alice.email, password: 'pw' })
    t.storage.write(task('t4', 'Last edit'))
    await t.service.signOut()

    expect(t.server.live('task').has('t4')).toBe(true)
    expect(t.auth.signOut).toHaveBeenCalledWith('alice-token-1')
    expect(t.db.disableSync).toHaveBeenCalledOnce()
    expect(t.stored()).toBeNull()
    expect(t.statuses.at(-1)).toEqual({ user: null, sync: null })
  })

  it("doesn't wait forever to sign out when the server is unreachable", async () => {
    vi.useFakeTimers()
    const t = setup()
    t.service.init()
    await t.service.signIn({ email: alice.email, password: 'pw' })
    await vi.advanceTimersByTimeAsync(0)
    const hung = new Promise<never>(() => {})
    vi.spyOn(t.network, 'push').mockReturnValue(hung)
    t.storage.write(task('t5', 'Stuck'))
    const signingOut = t.service.signOut()
    await vi.advanceTimersByTimeAsync(5000)
    await signingOut
    expect(t.stored()).toBeNull()
    expect(t.db.disableSync).toHaveBeenCalled()
  })
})
