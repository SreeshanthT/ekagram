import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { AccountStatus, DeletableSyncEntity, Entitlements, SyncMutation } from '@ekagram/contract'
import { MemoryStorage, mutationRecordId } from '@ekagram/sync-client'
import { FakeNetwork, FakeServer } from '@ekagram/sync-client/testing'
import { AccountService, type AccountDeps } from './accountService'
import type { AuthApi } from './authApi'
import type { StoredSession } from './tokenStore'

const alice = { id: 'alice', email: 'alice@example.com', name: 'Alice' }
const bob = { id: 'bob', email: 'bob@example.com', name: 'Bob' }
/** Alice's account, deleted and created again: the same email (written differently), a new id. */
const aliceAgain = { id: 'alice-2', email: 'Alice@Example.com', name: 'Alice' }

function setup(options: { stored?: StoredSession; syncEnabled?: boolean; owner?: string; ownerEmail?: string } = {}) {
  const server = new FakeServer()
  const network = new FakeNetwork(server)
  const storage = new MemoryStorage()
  const statuses: AccountStatus[] = []
  let stored = options.stored ?? null
  let syncEnabled = options.syncEnabled ?? false
  let owner: string | null = options.owner ?? null
  let ownerEmail: string | null = options.ownerEmail ?? null
  let uploadTotal: number | null = null
  let changeListener: (() => void) | null = null
  /** Records held back for a plan limit, as `entity:id`. */
  const held = new Set<string>()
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
    getSyncAccountEmail: () => ownerEmail,
    setSyncAccountEmail: vi.fn((email: string) => {
      ownerEmail = email
    }),
    enableSync: vi.fn((accountId: string, email?: string) => {
      syncEnabled = true
      owner = accountId
      ownerEmail = email ?? null
    }),
    disableSync: vi.fn(() => {
      syncEnabled = false
      storage.outbox = []
      storage.cursor = '0'
    }),
    countLocalRecords: () => [...storage.records.values()].filter((r) => !r.deleted && r.entity !== 'setting').length,
    hasLocalData: () => storage.records.size > 0 || storage.outbox.length > 0,
    getUploadTotal: () => uploadTotal,
    setUploadTotal: (total: number | null) => {
      uploadTotal = total
    },
    releaseSyncAccount: vi.fn(() => {
      syncEnabled = false
      owner = null
      ownerEmail = null
      storage.outbox = []
      storage.cursor = '0'
    }),
    resetLocalData: vi.fn(() => {
      storage.records.clear()
      storage.outbox = []
      storage.cursor = '0'
      syncEnabled = false
      owner = null
      ownerEmail = null
    }),
    setLocalChangeListener: (listener: (() => void) | null) => {
      changeListener = listener
    },
    holdRecord: vi.fn((entity: DeletableSyncEntity, id: string) => {
      held.add(`${entity}:${id}`)
    }),
    heldCounts: () => {
      const counts: Partial<Record<DeletableSyncEntity, number>> = {}
      for (const key of held) {
        const record = storage.records.get(key)
        const entity = key.split(':')[0] as DeletableSyncEntity
        if (record && !record.deleted) counts[entity] = (counts[entity] ?? 0) + 1
      }
      return counts
    },
    requeueHeld: vi.fn((room: Partial<Record<DeletableSyncEntity, number | null>>) => {
      let queued = 0
      const taken: Partial<Record<DeletableSyncEntity, number>> = {}
      for (const key of [...held]) {
        const entity = key.split(':')[0] as DeletableSyncEntity
        const max = room[entity]
        if (max === undefined || (max !== null && (taken[entity] ?? 0) >= max)) continue
        held.delete(key)
        const record = storage.records.get(key)
        if (!record || record.deleted) continue
        taken[entity] = (taken[entity] ?? 0) + 1
        storage.outbox.push({
          mutationId: `requeue-${key}-${queued}`,
          op: 'upsert',
          entity,
          data: record.data
        } as SyncMutation)
        queued++
      }
      if (queued > 0) changeListener?.()
      return queued
    })
  }
  // The server side of /me: one account's deletion date, shared by every token.
  let deletionScheduledFor: string | null = null
  // The server side of /me/entitlements: unlimited unless a test says otherwise.
  let entitlements: Entitlements = {
    plan: 'free',
    source: null,
    periodEnd: null,
    limits: {} as Entitlements['limits'],
    usage: {},
    overLimit: []
  }
  let calendarReturnTo = ''
  const accountApi = {
    getMe: vi.fn(async () => ({ ok: true as const, value: { deletionScheduledFor } })),
    getEntitlements: vi.fn(async () => ({ ok: true as const, value: entitlements })),
    exportData: vi.fn(async () => ({ ok: true as const, value: { format: 'ekagram-export' } })),
    listDevices: vi.fn(async () => ({ ok: true as const, value: [{ id: 's1', current: true }] })),
    revokeDevice: vi.fn(async () => ({ ok: true as const, value: null })),
    requestDeletion: vi.fn(async () => {
      deletionScheduledFor ??= '2026-10-16T00:00:00.000Z'
      return { ok: true as const, value: { deletionScheduledFor } }
    }),
    cancelDeletion: vi.fn(async () => {
      deletionScheduledFor = null
      return { ok: true as const, value: null }
    }),
    getCalendar: vi.fn(async () => ({ ok: true as const, value: { connected: false } })),
    connectCalendar: vi.fn(async (returnTo: string) => {
      calendarReturnTo = returnTo
      return { ok: true as const, value: { url: 'https://accounts.google.test/consent?state=s1' } }
    }),
    finishCalendar: vi.fn(async () => ({ ok: true as const, value: { outcome: 'connected', connection: {} } })),
    disconnectCalendar: vi.fn(async () => ({ ok: true as const, value: null })),
    syncCalendar: vi.fn(async () => ({ ok: true as const, value: null })),
    getAiStatus: vi.fn(async () => ({ ok: true as const, value: { available: true, consented: false } })),
    giveAiConsent: vi.fn(async () => ({ ok: true as const, value: null })),
    withdrawAiConsent: vi.fn(async () => ({ ok: true as const, value: null })),
    getAiChat: vi.fn(async () => ({ ok: true as const, value: { messages: [] } })),
    clearAiChat: vi.fn(async () => ({ ok: true as const, value: null })),
    runAi: vi.fn(async (_feature: string, _input: unknown, onDelta: (text: string) => void) => {
      onDelta('Hi')
      return {
        ok: true as const,
        text: 'Hi',
        value: null,
        done: { provider: 'groq', model: 'm', usage: { inputTokens: 1, outputTokens: 1 } }
      }
    })
  }
  const deps: AccountDeps = {
    auth: auth as unknown as AuthApi,
    accountApi: () => accountApi as never,
    googleSignIn: vi.fn(async () => ({ ok: true as const, value: { token: 'google-token', user: alice } })),
    providers: vi.fn(async () => ({ google: true })),
    openExternal: vi.fn(async () => {}),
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
    backup: vi.fn(() => '/backups/before-sync.sqlite'),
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
    onLocalDataReplaced: vi.fn(),
    onSessionNotSaved: vi.fn()
  }
  const service = new AccountService(deps)
  return {
    service,
    deps,
    accountApi,
    /** Where the last calendar connect asked Google's answer to come back to. */
    calendarReturnTo: () => calendarReturnTo,
    scheduleDeletionOnServer: (date: string | null) => {
      deletionScheduledFor = date
    },
    setEntitlements: (next: Partial<Entitlements>) => {
      entitlements = { ...entitlements, ...next }
    },
    held,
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
    expect(statuses.at(-1)).toEqual({ user: null, sync: null, choice: null, plan: null })
    expect(db.enableSync).not.toHaveBeenCalled()
  })

  it('signs in on an empty computer without asking anything, and syncs', async () => {
    const t = setup()
    t.service.init()
    t.server.writeDirect(task('t1', 'Already in the account'))

    expect(await t.service.signIn({ email: alice.email, password: 'pw' })).toEqual({ ok: true })
    await t.service.syncNow()

    expect(t.db.enableSync).toHaveBeenCalledOnce()
    expect(t.deps.backup).not.toHaveBeenCalled()
    expect(t.stored()).toEqual({ token: 'alice-token-1', user: alice })
    expect([...t.storage.live('task').keys()]).toEqual(['t1'])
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

  describe('Google sign-in', () => {
    it('signs in the same way as with a password, from the token the browser handoff produced', async () => {
      const t = setup()
      t.service.init()
      expect(await t.service.providers()).toEqual({ google: true })
      expect(await t.service.signInWithGoogle()).toEqual({ ok: true })
      expect(t.stored()).toEqual({ token: 'google-token', user: alice })
      expect(t.db.enableSync).toHaveBeenCalledWith(alice.id, alice.email)
      t.service.shutdown()
    })

    it('asks about data on this computer, like any first sign-in', async () => {
      const t = setup()
      t.service.init()
      t.storage.write(task('mine', 'Made before signing in'))
      expect(await t.service.signInWithGoogle()).toMatchObject({ ok: 'choose' })
      t.service.cancelSignIn()
    })

    it('cancels a sign-in waiting on the browser', async () => {
      const t = setup()
      t.service.init()
      vi.mocked(t.deps.googleSignIn).mockImplementationOnce(
        (signal) =>
          new Promise((resolve) =>
            signal.addEventListener('abort', () => resolve({ ok: false, reason: 'cancelled' }), { once: true })
          )
      )
      const waiting = t.service.signInWithGoogle()
      t.service.cancelGoogleSignIn()
      expect(await waiting).toEqual({ ok: false, reason: 'cancelled' })
      expect(t.stored()).toBeNull()
    })

    it('reports no Google when the server can’t say', async () => {
      const t = setup()
      vi.mocked(t.deps.providers).mockRejectedValueOnce(new Error('offline'))
      expect(await t.service.providers()).toEqual({ google: false })
    })
  })

  describe('account management', () => {
    it("shows a deletion scheduled elsewhere as soon as it's signed in, and lets it be cancelled", async () => {
      const t = setup()
      t.scheduleDeletionOnServer('2026-10-16T00:00:00.000Z')
      t.service.init()
      await t.service.signIn({ email: alice.email, password: 'pw' })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(t.service.getStatus().user?.deletionScheduledFor).toBe('2026-10-16T00:00:00.000Z')

      expect(await t.service.cancelDeletion()).toEqual({ ok: true })
      expect(t.statuses.at(-1)?.user?.deletionScheduledFor).toBeNull()
      expect(await t.service.requestDeletion()).toEqual({ ok: true })
      expect(t.statuses.at(-1)?.user?.deletionScheduledFor).toBe('2026-10-16T00:00:00.000Z')
      t.service.shutdown()
    })

    it('passes export and devices through as the current session, and refuses when signed out', async () => {
      const t = setup()
      t.service.init()
      expect(await t.service.exportData()).toEqual({ ok: false, reason: 'unavailable' })
      expect(await t.service.listDevices()).toEqual({ ok: false, reason: 'unavailable' })
      expect(await t.service.requestDeletion()).toEqual({ ok: false, reason: 'unavailable' })

      await t.service.signIn({ email: alice.email, password: 'pw' })
      expect(await t.service.exportData()).toMatchObject({ ok: true, value: { format: 'ekagram-export' } })
      expect(await t.service.listDevices()).toEqual({ ok: true, devices: [{ id: 's1', current: true }] })
      expect(await t.service.revokeDevice('s2')).toEqual({ ok: true })
      expect(t.accountApi.revokeDevice).toHaveBeenCalledWith('s2')
      t.service.shutdown()
    })

    it('reads the AI status and gives or withdraws consent, as this account', async () => {
      const t = setup()
      t.service.init()
      expect(await t.service.aiStatus()).toEqual({ ok: false, reason: 'session_expired' })
      expect(await t.service.runAi('check', {}, () => {}, new AbortController().signal)).toEqual({
        ok: false,
        reason: 'session_expired',
        partial: ''
      })
      await t.service.signIn({ email: alice.email, password: 'pw' })
      expect(await t.service.aiStatus()).toEqual({ ok: true, status: { available: true, consented: false } })
      expect(await t.service.giveAiConsent(['groq'])).toEqual({ ok: true })
      expect(t.accountApi.giveAiConsent).toHaveBeenCalledWith(1, ['groq'])
      expect(await t.service.withdrawAiConsent()).toEqual({ ok: true })
      expect(await t.service.aiChat({ kind: 'task', id: 't1' })).toEqual({ ok: true, chat: { messages: [] } })
      expect(await t.service.clearAiChat({ kind: 'task', id: 't1' })).toEqual({ ok: true })
      const deltas: string[] = []
      const run = await t.service.runAi('check', {}, (text) => deltas.push(text), new AbortController().signal)
      expect(run).toMatchObject({ ok: true, text: 'Hi' })
      expect(deltas).toEqual(['Hi'])
      t.service.shutdown()
    })

    it('connects Google Calendar through the browser, finishing as this account, and disconnects it', async () => {
      const t = setup()
      t.service.init()
      expect(await t.service.connectCalendar()).toEqual({ ok: false, reason: 'unavailable' })
      await t.service.signIn({ email: alice.email, password: 'pw' })
      expect(await t.service.calendar()).toEqual({ ok: true, connection: { connected: false } })

      // The browser (here: a request to the loopback listener) brings Google's answer back.
      vi.mocked(t.deps.openExternal).mockImplementationOnce(async () => {
        void fetch(`${t.calendarReturnTo()}?calendar_state=s1&calendar_code=c1`)
      })
      expect(await t.service.connectCalendar()).toEqual({ ok: true, outcome: 'connected' })
      expect(t.deps.openExternal).toHaveBeenCalledWith('https://accounts.google.test/consent?state=s1')
      expect(t.accountApi.finishCalendar).toHaveBeenCalledWith('s1', 'c1')
      expect(t.calendarReturnTo()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/calendar$/)

      // Given up on: cancelling stops the wait.
      vi.mocked(t.deps.openExternal).mockImplementationOnce(async () => {
        setTimeout(() => t.service.cancelConnectCalendar(), 0)
      })
      expect(await t.service.connectCalendar()).toEqual({ ok: true, outcome: 'cancelled' })

      expect(await t.service.syncCalendar()).toEqual({ ok: true })
      expect(t.accountApi.syncCalendar).toHaveBeenCalled()
      expect(await t.service.disconnectCalendar()).toEqual({ ok: true })
      t.service.shutdown()
    })
  })

  describe('account management, when things change underneath', () => {
    it('ignores a profile read that started before a local deletion request', async () => {
      const t = setup()
      t.service.init()
      await t.service.signIn({ email: alice.email, password: 'pw' })
      await new Promise((resolve) => setTimeout(resolve, 0))
      let release!: () => void
      t.accountApi.getMe.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => (release = resolve))
        return { ok: true as const, value: { deletionScheduledFor: null } }
      })
      const refreshing = t.service.refresh()
      await t.service.requestDeletion()
      release()
      await refreshing
      expect(t.service.getStatus().user?.deletionScheduledFor).toBe('2026-10-16T00:00:00.000Z')
      t.service.shutdown()
    })

    it('re-reads the account after signing in again with an expired session', async () => {
      const t = setup()
      t.service.init()
      await t.service.signIn({ email: alice.email, password: 'pw' })
      await t.service.syncNow()
      t.network.failNext({ kind: 'status', status: 401 })
      await t.service.syncNow()
      t.scheduleDeletionOnServer('2026-10-16T00:00:00.000Z')
      await t.service.signIn({ email: alice.email, password: 'pw' })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(t.service.getStatus().user?.deletionScheduledFor).toBe('2026-10-16T00:00:00.000Z')
      t.service.shutdown()
    })

    it('asks to sign in again when an account request finds the session gone', async () => {
      const t = setup()
      t.service.init()
      await t.service.signIn({ email: alice.email, password: 'pw' })
      await t.service.syncNow()
      t.accountApi.listDevices.mockResolvedValueOnce({ ok: false, reason: 'session_expired' } as never)
      t.network.failNext({ kind: 'status', status: 401 })
      expect(await t.service.listDevices()).toEqual({ ok: false, reason: 'session_expired' })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(t.statuses.at(-1)?.sync?.state).toBe('unauthorized')
      t.service.shutdown()
    })

    it('returns to local mode, keeping the data, once the account has been erased', async () => {
      const t = setup()
      t.service.init()
      await t.service.signIn({ email: alice.email, password: 'pw' })
      t.storage.write(task('kept', 'Still here'))
      t.scheduleDeletionOnServer('2020-01-01T00:00:00.000Z') // the grace period is long over
      await t.service.refresh()
      t.network.failNext({ kind: 'status', status: 401 }, { kind: 'status', status: 401 })
      await t.service.syncNow()
      expect(t.db.releaseSyncAccount).toHaveBeenCalledOnce()
      expect(t.stored()).toBeNull()
      expect(t.statuses.at(-1)).toEqual({ user: null, sync: null, choice: null, plan: null })
      expect(t.storage.live('task').has('kept')).toBe(true)
      // Any account can now take this data, merging it.
      expect(await t.service.signIn({ email: bob.email, password: 'pw' })).toMatchObject({
        ok: 'choose',
        choice: { kind: 'existing_data' }
      })
      t.service.cancelSignIn()
    })
  })

  describe('first sign-in with data on this computer', () => {
    it('asks first, and cancelling ends the waiting session without touching anything', async () => {
      const t = setup()
      t.service.init()
      t.storage.write(task('mine', 'Made before signing in'))
      expect(await t.service.signIn({ email: alice.email, password: 'pw' })).toEqual({
        ok: 'choose',
        choice: { kind: 'existing_data', localRecords: 1 }
      })
      expect(t.db.enableSync).not.toHaveBeenCalled()
      // Every window (and a reopened Settings) can see the open question.
      expect(t.statuses.at(-1)).toEqual({
        user: null,
        sync: null,
        choice: { kind: 'existing_data', localRecords: 1 },
        plan: null
      })

      t.service.cancelSignIn()
      expect(t.auth.signOut).toHaveBeenCalledWith('alice-token-1')
      expect(t.statuses.at(-1)).toEqual({ user: null, sync: null, choice: null, plan: null })
      expect(await t.service.completeSignIn('merge')).toEqual({ ok: false, reason: 'invalid_input' })
      expect(t.deps.backup).not.toHaveBeenCalled()
    })

    it('merges: backs up, then uploads this computer’s records into the account', async () => {
      const t = setup()
      t.service.init()
      t.server.writeDirect(task('theirs', 'Already in the account'))
      t.storage.write(task('mine', 'Made before signing in'))
      await t.service.signIn({ email: alice.email, password: 'pw' })

      expect(await t.service.completeSignIn('merge')).toEqual({ ok: true, backupPath: '/backups/before-sync.sqlite' })
      await t.service.syncNow()
      expect(t.deps.backup).toHaveBeenCalledOnce()
      expect([...t.server.live('task').keys()].sort()).toEqual(['mine', 'theirs'])
      expect([...t.storage.live('task').keys()].sort()).toEqual(['mine', 'theirs'])
      t.service.shutdown()
    })

    it("replaces: backs up, then takes the account's data instead", async () => {
      const t = setup()
      t.service.init()
      t.server.writeDirect(task('theirs', 'Already in the account'))
      t.storage.write(task('mine', 'Made before signing in'))
      await t.service.signIn({ email: alice.email, password: 'pw' })

      await t.service.completeSignIn('replace')
      await t.service.syncNow()
      expect(t.deps.backup).toHaveBeenCalledOnce()
      expect(t.db.resetLocalData).toHaveBeenCalledOnce()
      expect([...t.server.live('task').keys()]).toEqual(['theirs'])
      expect([...t.storage.live('task').keys()]).toEqual(['theirs'])
      t.service.shutdown()
    })

    it("only lets another account start fresh, never merge, and ends the first account's session", async () => {
      const t = setup()
      t.service.init()
      await t.service.signIn({ email: alice.email, password: 'pw' })
      t.storage.write(task('alices', 'Alice’s task'))
      await t.service.syncNow()

      const result = await t.service.signIn({ email: bob.email, password: 'pw' })
      expect(result).toEqual({ ok: 'choose', choice: { kind: 'other_account', localRecords: 1 } })
      expect(t.stored()?.user).toEqual(alice) // nothing changes until the choice
      expect(await t.service.completeSignIn('merge')).toEqual({ ok: false, reason: 'invalid_input' })

      await t.service.signIn({ email: bob.email, password: 'pw' })
      await t.service.completeSignIn('replace')
      expect(t.auth.signOut).toHaveBeenCalledWith('alice-token-1')
      expect(t.db.resetLocalData).toHaveBeenCalledOnce()
      expect(t.stored()?.user).toEqual(bob)
      // Nothing of Alice's is queued for Bob's account. (This fake server keeps one dataset for
      // everyone, so the pull that follows isn't meaningful here; per-account isolation is the API's.)
      expect(t.storage.outbox).toEqual([])
      expect(t.storage.records.size).toBe(0)
      t.service.shutdown()
    })

    it('lets an account created again with the same email merge its earlier data (#239)', async () => {
      const t = setup()
      t.service.init()
      await t.service.signIn({ email: alice.email, password: 'pw' })
      t.storage.write(task('alices', 'Alice’s task'))
      await t.service.syncNow()

      // Alice's account is gone and set up again; her session here has stopped working.
      vi.mocked(t.auth.signIn).mockResolvedValueOnce({ ok: true, value: { token: 'again-token', user: aliceAgain } })
      const result = await t.service.signIn({ email: aliceAgain.email, password: 'pw' })
      expect(result).toEqual({ ok: 'choose', choice: { kind: 'same_email', localRecords: 1 } })
      expect(t.stored()?.user).toEqual(alice) // nothing changes until the choice

      expect(await t.service.completeSignIn('merge')).toMatchObject({ ok: true })
      expect(t.deps.backup).toHaveBeenCalledOnce()
      expect(t.auth.signOut).toHaveBeenCalledWith('alice-token-1')
      expect(t.db.resetLocalData).not.toHaveBeenCalled()
      expect(t.db.enableSync).toHaveBeenLastCalledWith(aliceAgain.id, aliceAgain.email)
      expect(t.stored()?.user).toEqual(aliceAgain)
      // Her task stays, and enableSync queues it for the new account (db.ts; tested in storage.test).
      expect(t.storage.live('task').has('alices')).toBe(true)
      t.service.shutdown()
    })

    it('knows the earlier account by its kept email after signing out, and backfills it', async () => {
      // A computer that synced before the email was kept: resuming keeps it.
      const resumed = setup({ stored: { token: 'alice-token', user: alice }, syncEnabled: true, owner: alice.id })
      resumed.service.init()
      expect(resumed.db.setSyncAccountEmail).toHaveBeenCalledWith(alice.email)
      resumed.service.shutdown()

      const t = setup({ owner: alice.id, ownerEmail: alice.email })
      t.service.init()
      t.storage.write(task('alices', 'Alice’s task'))
      vi.mocked(t.auth.signIn).mockResolvedValueOnce({ ok: true, value: { token: 'again-token', user: aliceAgain } })
      expect(await t.service.signIn({ email: aliceAgain.email, password: 'pw' })).toEqual({
        ok: 'choose',
        choice: { kind: 'same_email', localRecords: 1 }
      })
      expect(await t.service.completeSignIn('merge')).toMatchObject({ ok: true })
      expect(t.db.resetLocalData).not.toHaveBeenCalled()
      expect(t.db.enableSync).toHaveBeenCalledWith(aliceAgain.id, aliceAgain.email)
      expect(t.storage.live('task').has('alices')).toBe(true)
      t.service.shutdown()
    })

    it('still keeps someone else’s email from merging', async () => {
      const t = setup({ owner: alice.id, ownerEmail: alice.email })
      t.service.init()
      t.storage.write(task('alices', 'Alice’s task'))
      expect(await t.service.signIn({ email: bob.email, password: 'pw' })).toEqual({
        ok: 'choose',
        choice: { kind: 'other_account', localRecords: 1 }
      })
      expect(await t.service.completeSignIn('merge')).toEqual({ ok: false, reason: 'invalid_input' })
      t.service.shutdown()
    })

    it('starts fresh silently when the other account left no records behind', async () => {
      const t = setup({ owner: alice.id })
      t.service.init()
      expect(await t.service.signIn({ email: bob.email, password: 'pw' })).toEqual({ ok: true })
      expect(t.db.resetLocalData).toHaveBeenCalledOnce()
      expect(t.deps.backup).not.toHaveBeenCalled()
      t.service.shutdown()
    })

    it('keeps the choice open, changing nothing, when the backup cannot be written', async () => {
      const t = setup()
      t.service.init()
      t.storage.write(task('mine', 'Precious'))
      await t.service.signIn({ email: alice.email, password: 'pw' })
      vi.mocked(t.deps.backup).mockImplementationOnce(() => {
        throw new Error('disk full')
      })
      expect(await t.service.completeSignIn('replace')).toEqual({ ok: false, reason: 'backup_failed' })
      expect(t.db.resetLocalData).not.toHaveBeenCalled()
      expect(t.storage.live('task').has('mine')).toBe(true)
      expect(t.service.getStatus().choice).toEqual({ kind: 'existing_data', localRecords: 1 })
      // Retrying works once the backup can be written.
      expect(await t.service.completeSignIn('merge')).toMatchObject({ ok: true })
      t.service.shutdown()
    })

    it('asks even when this computer only has changed settings', async () => {
      const t = setup()
      t.service.init()
      t.storage.write({
        mutationId: 's1',
        op: 'upsert',
        entity: 'setting',
        data: { key: 'workDurationMin', value: 50, updatedAt: new Date().toISOString() }
      })
      expect(await t.service.signIn({ email: alice.email, password: 'pw' })).toEqual({
        ok: 'choose',
        choice: { kind: 'existing_data', localRecords: 0 }
      })
      t.service.cancelSignIn()
    })

    it('tells every window to reload after replacing this computer’s data', async () => {
      const t = setup()
      t.service.init()
      t.storage.write(task('mine', 'Old'))
      await t.service.signIn({ email: alice.email, password: 'pw' })
      await t.service.completeSignIn('replace')
      expect(t.deps.onLocalDataReplaced).toHaveBeenCalledOnce()
      t.service.shutdown()
    })

    it("pushes the current account's pending changes before starting fresh as another", async () => {
      const t = setup()
      t.service.init()
      await t.service.signIn({ email: alice.email, password: 'pw' })
      await t.service.syncNow()
      t.storage.write(task('unpushed', 'Alice’s last edit'))
      await t.service.signIn({ email: bob.email, password: 'pw' })
      await t.service.completeSignIn('replace')
      expect(t.server.applied.map(mutationRecordId)).toContain('unpushed')
      t.service.shutdown()
    })

    it('ends a sign-in still waiting for a choice when the app quits', async () => {
      const t = setup()
      t.service.init()
      t.storage.write(task('mine', 'Made before signing in'))
      await t.service.signIn({ email: alice.email, password: 'pw' })
      t.service.shutdown()
      expect(t.auth.signOut).toHaveBeenCalledWith('alice-token-1')
    })

    it('keeps upload progress across a restart', async () => {
      const t = setup()
      t.service.init()
      for (let i = 0; i < 3; i++) t.storage.write(task(`t${i}`, `Local ${i}`))
      vi.spyOn(t.network, 'push').mockResolvedValue({ ok: false, kind: 'network' })
      await t.service.signIn({ email: alice.email, password: 'pw' })
      await t.service.completeSignIn('merge')
      await t.service.syncNow()
      t.service.shutdown()
      const restarted = new AccountService(t.deps)
      restarted.init()
      expect(restarted.getStatus().sync?.upload).toEqual({ total: 3, remaining: 3 })
      restarted.shutdown()
    })

    it('shows upload progress for the first upload, then stops showing it', async () => {
      const t = setup()
      t.service.init()
      for (let i = 0; i < 3; i++) t.storage.write(task(`t${i}`, `Local ${i}`))
      await t.service.signIn({ email: alice.email, password: 'pw' })
      await t.service.completeSignIn('merge')
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(t.statuses.some((s) => s.sync?.upload?.total === 3)).toBe(true)
      await t.service.syncNow()
      expect(t.statuses.at(-1)?.sync?.upload).toBeNull()
      expect(t.service.getStatus().sync?.upload).toBeNull()
      t.service.shutdown()
    })
  })

  it("drops a stored session that doesn't match the account owning the data", () => {
    const t = setup({ stored: { token: 'bob-token', user: bob }, owner: alice.id })
    t.service.init()
    expect(t.stored()).toBeNull()
    expect(t.statuses.at(-1)).toEqual({ user: null, sync: null, choice: null, plan: null })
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
    expect(t.statuses.at(-1)).toEqual({ user: null, sync: null, choice: null, plan: null })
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
    expect(t.statuses.at(-1)).toEqual({ user: null, sync: null, choice: null, plan: null })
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

const project = (id: string): SyncMutation => ({
  mutationId: `m-project-${id}`,
  op: 'upsert',
  entity: 'project',
  data: { id, name: id, color: '#4f46e5', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
})

describe('plan limits', () => {
  it('keeps a record the server refuses for a limit, and uploads it once there is room', async () => {
    const t = setup()
    t.service.init()
    await t.service.signIn({ email: alice.email, password: 'pw' })
    await t.service.syncNow()
    t.server.limits.project = 1
    t.setEntitlements({ limits: { 'projects.active': 1 } as Entitlements['limits'], usage: { 'projects.active': 1 } })

    t.storage.write(project('p1'))
    t.storage.write(project('p2'))
    await t.service.syncNow()
    await vi.waitFor(() => expect(t.accountApi.getEntitlements).toHaveBeenCalled())

    // On the server: one. On this computer: both, the second held back and counted in the status.
    expect([...t.server.live('project').keys()]).toEqual(['p1'])
    expect([...t.storage.live('project').keys()].sort()).toEqual(['p1', 'p2'])
    expect(t.db.holdRecord).toHaveBeenCalledWith('project', 'p2')
    await vi.waitFor(() => expect(t.statuses.at(-1)?.plan).toMatchObject({ held: 1, entitlements: { plan: 'free' } }))
    // Settings opening asks again; still no room, so nothing goes back.
    await t.service.refresh()
    expect(t.db.requeueHeld).toHaveBeenLastCalledWith({ project: 0 })
    expect(t.storage.outbox).toEqual([])

    // The limit is raised: the next look at the plan uploads it.
    t.server.limits = {}
    t.setEntitlements({ limits: { 'projects.active': 10 } as Entitlements['limits'] })
    await t.service.refresh()
    expect(t.db.requeueHeld).toHaveBeenLastCalledWith({ project: 9 })
    await t.service.syncNow()
    expect([...t.server.live('project').keys()].sort()).toEqual(['p1', 'p2'])
    expect(t.statuses.at(-1)?.plan?.held).toBe(0)
    t.service.shutdown()
  })

  it('announces each record held back once, and a refused batch in one status', async () => {
    const t = setup()
    t.service.init()
    await t.service.signIn({ email: alice.email, password: 'pw' })
    await t.service.syncNow()
    t.server.limits.project = 0
    t.setEntitlements({ limits: { 'projects.active': 0 } as Entitlements['limits'], usage: { 'projects.active': 0 } })
    for (const id of ['a', 'b', 'c']) t.storage.write(project(id))
    const before = t.statuses.length
    await t.service.syncNow()
    await vi.waitFor(() => expect(t.statuses.at(-1)?.plan?.newlyHeld).toBe(3))
    // The three refusals arrive as one jump, not one status each (one toast, not three).
    const seen = new Set(t.statuses.slice(before).map((s) => s.plan?.newlyHeld))
    expect(seen.has(1) || seen.has(2)).toBe(false)

    // Queued again and refused again: already announced.
    t.db.requeueHeld({ project: null })
    await t.service.syncNow()
    await vi.waitFor(() => expect(t.statuses.at(-1)?.plan?.held).toBe(3))
    expect(t.statuses.at(-1)?.plan?.newlyHeld).toBe(3)
    t.service.shutdown()
  })

  it('reads the plan again a few seconds after a refusal, once for refusals that come together', async () => {
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const t = setup()
    onTestFinished(() => t.service.shutdown())
    t.service.init()
    await t.service.signIn({ email: alice.email, password: 'pw' })
    await vi.advanceTimersByTimeAsync(0)
    await t.service.syncNow()
    t.server.limits.project = 0
    t.setEntitlements({ limits: { 'projects.active': 0 } as Entitlements['limits'], usage: { 'projects.active': 0 } })
    const reads = t.accountApi.getEntitlements.mock.calls.length
    for (const id of ['a', 'b']) t.storage.write(project(id))
    await t.service.syncNow()
    await vi.advanceTimersByTimeAsync(0)
    // Not at once (the sign-in read was just now), but well before the minute-long recheck.
    expect(t.accountApi.getEntitlements.mock.calls.length).toBe(reads)
    await vi.advanceTimersByTimeAsync(5000)
    expect(t.accountApi.getEntitlements.mock.calls.length).toBe(reads + 1)
    // Nothing had room, so nothing was sent again and refused again.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(t.accountApi.getEntitlements.mock.calls.length).toBe(reads + 1)

    // Editing a note already held back is refused every time; that doesn't ask again.
    const held = project('a')
    t.storage.write({
      ...held,
      mutationId: 'm-edit-a',
      data: { ...(held as { data: object }).data, name: 'Renamed', updatedAt: new Date().toISOString() }
    } as SyncMutation)
    await t.service.syncNow()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(t.accountApi.getEntitlements.mock.calls.length).toBe(reads + 1)
  })

  it('reports a device over the plan limit without retrying it in a loop', async () => {
    const t = setup()
    t.service.init()
    await t.service.signIn({ email: alice.email, password: 'pw' })
    await t.service.syncNow()
    const message = 'Your plan syncs 2 devices at a time. Sign out another device to sync this one.'
    t.network.failNext({ kind: 'status', status: 403, body: { error: { code: 'device_limit', message } } })
    await t.service.syncNow()
    const sync = t.statuses.at(-1)!.sync!
    expect(sync).toMatchObject({ state: 'deviceLimit', error: message })
    t.service.shutdown()
  })

  it('has no plan in local mode', () => {
    const { service, statuses } = setup()
    service.init()
    expect(statuses.at(-1)?.plan).toBeNull()
  })
})
