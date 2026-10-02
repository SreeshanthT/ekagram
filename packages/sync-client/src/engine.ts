import { SYNC_PULL_DEFAULT_LIMIT, SYNC_PUSH_MAX_BYTES, SYNC_PUSH_MAX_MUTATIONS } from '@ekagram/contract/constants'
import type { SyncChange, SyncMutation, SyncRejectionReason } from '@ekagram/contract'
import type { SyncStorage } from './storage'
import type { SyncTransport, TransportResult } from './transport'

export type SyncState =
  /** Nothing to do until the next poll or local change. */
  | 'idle'
  | 'syncing'
  /** No network; syncs when it's back. */
  | 'offline'
  /** The last attempt failed; retrying after `retryAt`. */
  | 'error'
  /** The server refused the credentials: sign in again (the engine waits for `syncNow`). */
  | 'unauthorized'
  /** Signed in, but the account's plan syncs fewer devices (#119): checks back now and then, and on
   *  `syncNow`, in case another device signed out. */
  | 'deviceLimit'
  | 'stopped'

export interface SyncStatus {
  state: SyncState
  /** Local changes not yet acknowledged by the server. */
  pending: number
  lastSyncedAt: string | null
  /** Why the last attempt failed. */
  error: string | null
  /** When the engine tries again after an error. */
  retryAt: string | null
}

/** Tells the engine whether the device is online (navigator.onLine, Electron's net.isOnline). */
export interface OnlineMonitor {
  isOnline(): boolean
  subscribe(listener: (online: boolean) => void): () => void
}

export interface SyncEngineOptions {
  storage: SyncStorage
  transport: SyncTransport
  online?: OnlineMonitor
  /** How often to pull when nothing happens locally. Default 60 s. */
  pollIntervalMs?: number
  /** Wait this long after a local change before pushing, to batch bursts of edits. Default 1 s. */
  debounceMs?: number
  /** First and largest delay between retries after failures. Default 1 s and 5 min. */
  backoff?: { initialMs: number; maxMs: number }
  pullLimit?: number
  /** How often to check back while over the device limit. Default 15 min. */
  deviceLimitRetryMs?: number
  /** Largest push, by count and by JSON size (the server's limits by default). */
  maxBatch?: { mutations: number; bytes: number }
  now?: () => Date
  random?: () => number
}

/**
 * A mutation the engine had to give up on: the server refused it (plan limit) or can't accept it.
 * The local record still has the change the server never took, so the app decides what to do with
 * it: undo it, or keep it and show it as not synced.
 */
export interface DroppedMutation {
  mutation: SyncMutation
  reason: SyncRejectionReason | 'invalid' | 'too_large'
}

type Failure =
  | { kind: 'network' }
  | { kind: 'unauthorized' }
  | { kind: 'deviceLimit'; message: string }
  | { kind: 'retry'; message: string; retryAfterMs?: number }

class SyncFailure extends Error {
  constructor(readonly failure: Failure) {
    super('message' in failure ? failure.message : failure.kind)
  }
}

/** The longest Retry-After the engine waits for. */
const MAX_RETRY_AFTER_MS = 60 * 60_000

const encoder = new TextEncoder()
const byteLength = (value: unknown) => encoder.encode(JSON.stringify(value)).length

/** A listener's error must not break syncing; it's reported, not thrown. */
function safely(call: () => void) {
  try {
    call()
  } catch (err) {
    console.error('Sync listener failed', err)
  }
}

/** The mutation indices a 400 validation error points at (`body.mutations[i]...`). */
function invalidIndices(error: unknown): number[] {
  const details = (error as { error?: { details?: { segments?: unknown[] }[] } } | undefined)?.error?.details
  if (!Array.isArray(details)) return []
  const indices = details
    .map((d) => d.segments)
    .filter((s): s is unknown[] => Array.isArray(s) && s[0] === 'body' && s[1] === 'mutations')
    .map((s) => s[2])
    .filter((i): i is number => typeof i === 'number')
  return [...new Set(indices)]
}

/**
 * Keeps a client's store in sync with the server (ADR 0004): pushes the outbox in batches, then pulls
 * every change after the stored cursor, on start, after local changes, when the network returns and
 * every `pollIntervalMs`. Failures back off exponentially (honouring Retry-After); an expired session
 * stops it until `syncNow`.
 *
 *   const engine = new SyncEngine({ storage, transport: createHttpTransport(api), online })
 *   engine.onStatus((s) => render(s))
 *   engine.start()
 *   // after every local write: engine.notifyChange()
 */
export class SyncEngine {
  private readonly storage: SyncStorage
  private readonly transport: SyncTransport
  private readonly online: OnlineMonitor | undefined
  private readonly pollIntervalMs: number
  private readonly deviceLimitRetryMs: number
  private readonly debounceMs: number
  private readonly backoff: { initialMs: number; maxMs: number }
  private readonly pullLimit: number
  private readonly maxBatch: { mutations: number; bytes: number }
  private readonly now: () => Date
  private readonly random: () => number

  private status: SyncStatus = { state: 'stopped', pending: 0, lastSyncedAt: null, error: null, retryAt: null }
  private readonly statusListeners = new Set<(status: SyncStatus) => void>()
  private readonly droppedListeners = new Set<(dropped: DroppedMutation) => void>()
  private running: Promise<void> | null = null
  /** A local change arrived during an attempt: go again if that attempt succeeded. */
  private rerun = false
  /** syncNow() was called during an attempt (e.g. after signing in again): go again regardless. */
  private rerunRequested = false
  private started = false
  /** stop() was called while an attempt was running: it ends as `stopped`, not `idle`. */
  private stopRequested = false
  private failures = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private unsubscribeOnline: (() => void) | null = null

  constructor(options: SyncEngineOptions) {
    this.storage = options.storage
    this.transport = options.transport
    this.online = options.online
    this.pollIntervalMs = options.pollIntervalMs ?? 60_000
    this.deviceLimitRetryMs = options.deviceLimitRetryMs ?? 15 * 60_000
    this.debounceMs = options.debounceMs ?? 1000
    this.backoff = options.backoff ?? { initialMs: 1000, maxMs: 5 * 60_000 }
    this.pullLimit = options.pullLimit ?? SYNC_PULL_DEFAULT_LIMIT
    this.maxBatch = options.maxBatch ?? { mutations: SYNC_PUSH_MAX_MUTATIONS, bytes: SYNC_PUSH_MAX_BYTES }
    this.now = options.now ?? (() => new Date())
    this.random = options.random ?? Math.random
  }

  getStatus(): SyncStatus {
    return this.status
  }

  /** Called on every status change; returns an unsubscribe function. */
  onStatus(listener: (status: SyncStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  /** Called for each mutation dropped from the outbox without being applied (e.g. a plan limit). */
  onDropped(listener: (dropped: DroppedMutation) => void): () => void {
    this.droppedListeners.add(listener)
    return () => this.droppedListeners.delete(listener)
  }

  /** Starts syncing: right away, then on changes, reconnects and the poll interval. */
  start(): void {
    if (this.started) return
    this.started = true
    this.stopRequested = false
    this.unsubscribeOnline =
      this.online?.subscribe((isOnline) => {
        // An expired session stays that way until syncNow(): reconnecting doesn't fix credentials.
        if (this.status.state === 'unauthorized') return
        if (isOnline) void this.syncNow()
        else if (!this.running) this.update({ state: 'offline' })
      }) ?? null
    void this.syncNow()
  }

  /** Stops scheduling; an attempt in progress finishes. */
  stop(): void {
    this.started = false
    this.stopRequested = this.running !== null
    this.clearTimer()
    this.unsubscribeOnline?.()
    this.unsubscribeOnline = null
    this.update({ state: 'stopped', retryAt: null })
  }

  /** A local record changed: push soon (debounced). */
  notifyChange(): void {
    void this.refreshPending()
    // Pushing can't help until the session (or the device's slot) is back: syncNow and the check-back do.
    if (!this.started || this.status.state === 'unauthorized' || this.status.state === 'deviceLimit') return
    if (this.running) {
      this.rerun = true
      return
    }
    this.schedule(this.debounceMs)
  }

  /** Syncs now (e.g. a "Sync now" button, or after signing in again). Resolves when done. */
  syncNow(): Promise<void> {
    if (this.running) {
      this.rerunRequested = true
      return this.running
    }
    this.clearTimer()
    this.stopRequested = false
    this.running = this.loop().finally(() => {
      this.running = null
    })
    return this.running
  }

  private async loop(): Promise<void> {
    for (;;) {
      this.rerun = false
      this.rerunRequested = false
      await this.cycle()
      if (this.stopRequested) return
      if (!this.rerunRequested && !(this.rerun && this.status.state === 'idle')) return
    }
  }

  private async cycle(): Promise<void> {
    if (this.online && !this.online.isOnline()) {
      this.update({ state: 'offline', pending: await this.storage.outboxSize() })
      return
    }
    this.update({ state: 'syncing', pending: await this.storage.outboxSize() })
    try {
      await this.pushAll()
      await this.pullAll()
      this.failures = 0
      this.update({
        state: 'idle',
        pending: await this.storage.outboxSize(),
        lastSyncedAt: this.now().toISOString(),
        error: null,
        retryAt: null
      })
      if (this.started) this.schedule(this.pollIntervalMs)
    } catch (err) {
      // Anything unexpected (a storage error, a malformed answer) is retried like a server error:
      // the engine must never stop without saying so.
      await this.fail(
        err instanceof SyncFailure
          ? err.failure
          : { kind: 'retry', message: err instanceof Error ? err.message : String(err) }
      )
    }
    // stop() was called while this attempt ran: whatever happened, it ends stopped.
    if (this.stopRequested) this.update({ state: 'stopped', retryAt: null })
  }

  private async fail(failure: Failure) {
    const pending = await this.storage.outboxSize()
    if (failure.kind === 'unauthorized') {
      this.update({ state: 'unauthorized', pending, error: 'Sign in again to keep syncing', retryAt: null })
      return
    }
    if (failure.kind === 'deviceLimit') {
      // Not a fault to back off from: nothing changes until another device signs out (or the plan does).
      this.failures = 0
      const retryAt = new Date(this.now().getTime() + this.deviceLimitRetryMs).toISOString()
      this.update({ state: 'deviceLimit', pending, error: failure.message, retryAt })
      if (this.started) this.schedule(this.deviceLimitRetryMs)
      return
    }
    if (failure.kind === 'network' && this.online && !this.online.isOnline()) {
      // The online monitor will say when to try again.
      this.update({ state: 'offline', pending, retryAt: null })
      return
    }
    this.failures++
    const exponential = Math.min(this.backoff.maxMs, this.backoff.initialMs * 2 ** (this.failures - 1))
    // Jitter spreads out the clients that all failed at once (an outage) so they don't return at once.
    let delay = Math.round(exponential * (0.5 + this.random() / 2))
    if (failure.kind === 'retry' && failure.retryAfterMs !== undefined) {
      // Honour the server's wish, within reason (and within what setTimeout can represent).
      delay = Math.max(delay, Math.min(failure.retryAfterMs, MAX_RETRY_AFTER_MS))
    }
    const error = failure.kind === 'network' ? 'Cannot reach the server' : failure.message
    this.update({ state: 'error', pending, error, retryAt: new Date(this.now().getTime() + delay).toISOString() })
    if (this.started) this.schedule(delay)
  }

  /** Pushes the whole outbox, batch by batch. */
  private async pushAll() {
    let limit = this.maxBatch.mutations
    for (;;) {
      const queued = await this.storage.peekOutbox(limit)
      if (queued.length === 0) return
      const batch = this.fitBytes(queued)
      if (batch.length === 0) {
        // A single mutation over the size limit can never be sent.
        await this.drop([{ mutation: queued[0], reason: 'too_large' }])
        continue
      }

      const result = await this.transport.push(batch)
      if (result.ok) {
        const stale: SyncChange[] = []
        const dropped: DroppedMutation[] = []
        result.data.results.forEach((r, i) => {
          if (r.status === 'stale' && r.current) stale.push(r.current)
          if (r.status === 'rejected') dropped.push({ mutation: batch[i], reason: r.reason ?? 'limit_reached' })
        })
        // The server's copies first, then the acknowledgements: a crash in between re-pushes, which the
        // server answers from its idempotency records.
        if (stale.length > 0) await this.storage.applyChanges(stale)
        await this.storage.removeFromOutbox(batch.map((m) => m.mutationId))
        for (const d of dropped) this.emitDropped(d)
        this.update({ pending: await this.storage.outboxSize() })
        // Keep the batch size that worked: a smaller limit found through 413s still applies.
        continue
      }

      if (result.kind === 'http' && result.status === 413) {
        if (batch.length === 1) await this.drop([{ mutation: batch[0], reason: 'too_large' }])
        else limit = Math.max(1, Math.floor(batch.length / 2))
        continue
      }
      if (result.kind === 'http' && result.status === 400) {
        const bad = invalidIndices(result.error).filter((i) => i < batch.length)
        if (bad.length > 0) {
          // Records this app version can't express to the server; keeping them would block the outbox.
          await this.drop(bad.map((i) => ({ mutation: batch[i], reason: 'invalid' as const })))
          continue
        }
      }
      throw new SyncFailure(this.failureOf(result))
    }
  }

  /** Pulls every change after the stored cursor, following resyncs through to the end. */
  private async pullAll() {
    let cursor = await this.storage.getCursor()
    for (;;) {
      const result = await this.transport.pull(cursor, this.pullLimit)
      if (!result.ok) throw new SyncFailure(this.failureOf(result))
      const page = result.data
      // A resync that starts now (not one resumed from an `r` cursor after a restart).
      if (page.reset && !cursor.startsWith('r')) await this.storage.beginReset()
      // The last page of a resync finishes it in the same transaction as its cursor: a crash can't
      // leave a normal cursor with the pruning undone.
      await this.storage.applyChanges(page.changes, page.cursor, { completeReset: page.reset && !page.hasMore })
      cursor = page.cursor
      if (!page.hasMore) return
    }
  }

  /** The longest prefix whose JSON fits the byte limit (with room for the envelope). */
  private fitBytes(queued: SyncMutation[]): SyncMutation[] {
    const budget = this.maxBatch.bytes - 64
    let used = 0
    let count = 0
    for (const m of queued) {
      used += byteLength(m) + 1
      if (used > budget) break
      count++
    }
    return queued.slice(0, count)
  }

  private failureOf(result: Exclude<TransportResult<unknown>, { ok: true }>): Failure {
    if (result.kind === 'network') return { kind: 'network' }
    if (result.status === 401) return { kind: 'unauthorized' }
    // The body is our error envelope, unless a proxy answered (HTML, text, anything).
    const envelope = result.error as { error?: { message?: unknown; code?: unknown } } | undefined
    const message =
      typeof envelope?.error?.message === 'string' ? envelope.error.message : `Server responded ${result.status}`
    if (result.status === 403 && envelope?.error?.code === 'device_limit') return { kind: 'deviceLimit', message }
    return { kind: 'retry', message, retryAfterMs: result.retryAfterMs }
  }

  private async drop(dropped: DroppedMutation[]) {
    await this.storage.removeFromOutbox(dropped.map((d) => d.mutation.mutationId))
    for (const d of dropped) this.emitDropped(d)
  }

  private emitDropped(dropped: DroppedMutation) {
    for (const listener of this.droppedListeners) safely(() => listener(dropped))
  }

  private async refreshPending() {
    const pending = await this.storage.outboxSize()
    if (pending !== this.status.pending) this.update({ pending })
  }

  private schedule(delayMs: number) {
    this.clearTimer()
    this.timer = setTimeout(() => {
      this.timer = null
      void this.syncNow()
    }, delayMs)
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private update(patch: Partial<SyncStatus>) {
    this.status = { ...this.status, ...patch }
    for (const listener of this.statusListeners) safely(() => listener(this.status))
  }
}
