import type { SyncChange, SyncMutation, SyncMutationResult, SyncPullResult, SyncPushResult } from '@ekagram/contract'
import { mutationRecordId, recordKey } from '../storage'
import type { SyncTransport, TransportResult } from '../transport'

// Test doubles for the sync-client tests: a server with the same observable semantics as the API's
// (last write wins, idempotent mutation ids, stale results with the current record, watermark resets
// with `r` cursors), and a network in front of it that can go offline, fail, or lose responses.

interface ServerRecord {
  change: Omit<SyncChange, 'version'> & { updatedAt: string }
  version: bigint
}

const ms = (iso: string) => Date.parse(iso)

export class FakeServer {
  private readonly records = new Map<string, ServerRecord>()
  private readonly results = new Map<string, SyncMutationResult>()
  private version = 0n
  private watermark = 0n
  /** Every mutation actually applied, for "applied exactly once" checks. */
  readonly applied: SyncMutation[] = []
  /** Plan limits on live records per entity, like the API's (#119): a create past one is rejected. */
  limits: Partial<Record<SyncChange['entity'], number>> = {}

  push(mutations: SyncMutation[]): SyncPushResult {
    const results = mutations.map((m) => {
      const previous = this.results.get(m.mutationId)
      const result = previous ?? this.apply(m)
      this.results.set(m.mutationId, result)
      if (result.status !== 'stale') return result
      const current = this.records.get(recordKey(m.entity, mutationRecordId(m)))
      return { ...result, current: current ? this.toChange(current) : null }
    })
    return { results }
  }

  pull(cursor: string, limit: number): SyncPullResult {
    const resuming = cursor.startsWith('r')
    const since = BigInt(resuming ? cursor.slice(1) : cursor)
    const reset = resuming || (since > 0n && since < this.watermark)
    const from = reset && !resuming ? 0n : since
    const all = [...this.records.values()]
      .filter((r) => r.version > from)
      .sort((a, b) => (a.version < b.version ? -1 : 1))
    const page = all.slice(0, limit)
    const hasMore = all.length > limit
    const last = page.at(-1)?.version ?? from
    const next = !reset ? `${last}` : hasMore ? `r${last}` : `${last > this.watermark ? last : this.watermark}`
    return { changes: page.map((r) => this.toChange(r)), cursor: next, hasMore, reset }
  }

  /** Like the retention job: forget every tombstone and raise the watermark. */
  purgeTombstones(): void {
    for (const [key, record] of this.records) {
      if (record.change.deleted) {
        if (record.version > this.watermark) this.watermark = record.version
        this.records.delete(key)
      }
    }
  }

  /** Live records of one entity: id → data. */
  live(entity: SyncChange['entity']): Map<string, unknown> {
    return new Map(
      [...this.records.values()]
        .filter((r) => r.change.entity === entity && !r.change.deleted)
        .map((r) => [r.change.id, r.change.data])
    )
  }

  /** A write made by another client, straight on the server. */
  writeDirect(mutation: SyncMutation): void {
    this.apply(mutation)
  }

  private apply(m: SyncMutation): SyncMutationResult {
    const key = recordKey(m.entity, mutationRecordId(m))
    const existing = this.records.get(key)
    const updatedAt = m.op === 'delete' ? m.updatedAt : m.data.updatedAt
    const stale = { mutationId: m.mutationId, status: 'stale' as const, version: null }
    if (
      m.op === 'delete'
        ? !existing || ms(existing.change.updatedAt) >= ms(updatedAt)
        : existing && ms(existing.change.updatedAt) >= ms(updatedAt)
    ) {
      return stale
    }
    const limit = this.limits[m.entity]
    if (m.op === 'upsert' && limit !== undefined && (!existing || existing.change.deleted)) {
      if (this.live(m.entity).size >= limit) {
        return { mutationId: m.mutationId, status: 'rejected', version: null, reason: 'limit_reached' }
      }
    }
    this.version++
    this.records.set(key, {
      version: this.version,
      change: {
        entity: m.entity,
        id: mutationRecordId(m),
        updatedAt,
        deleted: m.op === 'delete',
        data: m.op === 'delete' ? null : m.data
      } as ServerRecord['change']
    })
    this.applied.push(m)
    return { mutationId: m.mutationId, status: 'applied', version: `${this.version}` }
  }

  private toChange(r: ServerRecord): SyncChange {
    return { ...r.change, version: `${r.version}` } as SyncChange
  }
}

type Fault =
  | { kind: 'status'; status: number; body?: unknown; retryAfterMs?: number }
  /** The server does the work, but the response never arrives (a crash, a dropped connection). */
  | { kind: 'lost-response' }

/** A transport to a FakeServer over an unreliable network. */
export class FakeNetwork implements SyncTransport {
  online = true
  readonly requests: { endpoint: 'push' | 'pull'; size: number }[] = []
  private readonly faults: Fault[] = []

  constructor(
    readonly server: FakeServer,
    /** Requests larger than this many mutations get a 413. */
    private readonly maxMutations = Infinity
  ) {}

  /** The next requests fail in this way, in order. */
  failNext(...faults: Fault[]): void {
    this.faults.push(...faults)
  }

  async push(mutations: SyncMutation[]): Promise<TransportResult<SyncPushResult>> {
    this.requests.push({ endpoint: 'push', size: mutations.length })
    if (!this.online) return { ok: false, kind: 'network' }
    if (mutations.length > this.maxMutations) return { ok: false, kind: 'http', status: 413 }
    return this.deliver(() => this.server.push(structuredClone(mutations)))
  }

  async pull(since: string, limit: number): Promise<TransportResult<SyncPullResult>> {
    this.requests.push({ endpoint: 'pull', size: limit })
    if (!this.online) return { ok: false, kind: 'network' }
    return this.deliver(() => this.server.pull(since, limit))
  }

  private deliver<T>(handle: () => T): TransportResult<T> {
    const fault = this.faults.shift()
    if (fault?.kind === 'status') {
      return {
        ok: false,
        kind: 'http',
        status: fault.status,
        error: fault.body as never,
        retryAfterMs: fault.retryAfterMs
      }
    }
    const data = handle()
    if (fault?.kind === 'lost-response') return { ok: false, kind: 'network' }
    return { ok: true, data: structuredClone(data) }
  }
}

/** An OnlineMonitor the test flips by hand. */
export class FakeOnline {
  private listeners = new Set<(online: boolean) => void>()
  constructor(private online = true) {}
  isOnline = () => this.online
  subscribe = (listener: (online: boolean) => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  set(online: boolean) {
    this.online = online
    for (const l of this.listeners) l(online)
  }
}
