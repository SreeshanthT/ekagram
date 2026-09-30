import type { SyncChange, SyncEntity, SyncMutation } from '@ekagram/contract'
import { mutationRecordId, recordKey, type SyncStorage } from './storage'

export interface StoredRecord {
  entity: SyncEntity
  id: string
  updatedAt: string
  deleted: boolean
  /** The entity (for a setting, `{ key, value, updatedAt }`); null for a tombstone. */
  data: unknown
}

const newer = (a: string, b: string) => Date.parse(a) > Date.parse(b)

/**
 * `SyncStorage` in memory: the reference implementation of the adapter contract, used by tests and
 * as the model for the SQLite and IndexedDB adapters. `write` is what an app's data layer does on
 * every local change.
 */
export class MemoryStorage implements SyncStorage {
  readonly records = new Map<string, StoredRecord>()
  outbox: SyncMutation[] = []
  cursor = '0'
  /** Keys still unconfirmed during a resync. */
  private unconfirmed: Set<string> | null = null

  /** A local change: update the record and queue the mutation, together. */
  write(mutation: SyncMutation): void {
    this.put(mutation.entity, mutationRecordId(mutation), toRecord(mutation))
    this.outbox.push(mutation)
  }

  /** Live records of one entity, keyed by id. */
  live(entity: SyncEntity): Map<string, unknown> {
    return new Map(
      [...this.records.values()].filter((r) => r.entity === entity && !r.deleted).map((r) => [r.id, r.data])
    )
  }

  async getCursor() {
    return this.cursor
  }

  async peekOutbox(limit: number) {
    return this.outbox.slice(0, limit)
  }

  async outboxSize() {
    return this.outbox.length
  }

  async removeFromOutbox(mutationIds: string[]) {
    const done = new Set(mutationIds)
    this.outbox = this.outbox.filter((m) => !done.has(m.mutationId))
  }

  async applyChanges(changes: SyncChange[], cursor?: string, options: { completeReset?: boolean } = {}) {
    const queued = this.queuedKeys()
    for (const change of changes) {
      const key = recordKey(change.entity, change.id)
      this.unconfirmed?.delete(key)
      const local = this.records.get(key)
      if (local && queued.has(key) && newer(local.updatedAt, change.updatedAt)) continue
      this.records.set(key, {
        entity: change.entity,
        id: change.id,
        updatedAt: change.updatedAt,
        deleted: change.deleted,
        data: change.data
      })
    }
    if (options.completeReset) {
      for (const key of this.unconfirmed ?? []) if (!queued.has(key)) this.records.delete(key)
      this.unconfirmed = null
    }
    if (cursor !== undefined) this.cursor = cursor
  }

  async beginReset() {
    this.unconfirmed = new Set(this.records.keys())
  }

  private queuedKeys() {
    return new Set(this.outbox.map((m) => recordKey(m.entity, mutationRecordId(m))))
  }

  private put(entity: SyncEntity, id: string, record: Omit<StoredRecord, 'entity' | 'id'>) {
    this.records.set(recordKey(entity, id), { entity, id, ...record })
  }
}

function toRecord(m: SyncMutation): Omit<StoredRecord, 'entity' | 'id'> {
  if (m.op === 'delete') return { updatedAt: m.updatedAt, deleted: true, data: null }
  return { updatedAt: m.data.updatedAt, deleted: false, data: m.data }
}
