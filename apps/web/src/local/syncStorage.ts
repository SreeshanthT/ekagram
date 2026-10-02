import type { DeletableSyncEntity, SyncChange, SyncEntity, SyncMutation } from '@ekagram/contract'
import { recordKey, type SyncStorage } from '@ekagram/sync-client'
import type { Table } from 'dexie'
import type { LocalDatabase } from './db'

// The web's SyncStorage (ADR 0004, packages/sync-client), the IndexedDB twin of the desktop's SQLite
// adapter (apps/desktop/src/main/sync/storage.ts): the outbox the store fills on every write, the
// cursor in kv, and pulled changes written into the record tables in one transaction with the cursor.
// Writes made here are never queued (they came from the server).

const CURSOR_KEY = 'sync.cursor'

const newer = (a: string, b: string) => Date.parse(a) > Date.parse(b)

export function createIndexedDbSyncStorage(
  db: LocalDatabase,
  {
    onRemoteChanges,
    isOpen = () => true
  }: {
    /** Pulled records were written: reload what's shown. */
    onRemoteChanges: () => void
    /** False once the account's database is being closed (signing out): late calls do nothing. */
    isOpen?: () => boolean
  }
): SyncStorage {
  const tables: Record<DeletableSyncEntity, Table> = {
    task: db.tasks,
    project: db.projects,
    focusSession: db.sessions,
    savedFilter: db.filters
  }
  const all = [db.tasks, db.projects, db.sessions, db.filters, db.settings, db.outbox, db.unconfirmed, db.held, db.kv]

  const queued = async (entity: SyncEntity, id: string) =>
    (await db.outbox.where('[entity+recordId]').equals([entity, id]).count()) > 0

  async function apply(change: SyncChange, now: string, resetting: boolean) {
    if (resetting) await db.unconfirmed.delete(recordKey(change.entity, change.id))
    if (change.entity === 'setting') {
      const local = await db.settings.get(change.id)
      if (local && newer(local.updatedAt, change.updatedAt) && (await queued('setting', change.id))) return
      if (change.deleted || !change.data) return // settings are never deleted
      await db.settings.put({ key: change.data.key, value: change.data.value, updatedAt: change.data.updatedAt })
      return
    }

    // The server has the record: it's no longer held back by a plan limit.
    await db.held.delete([change.entity, change.id])
    const table = tables[change.entity]
    const local = (await table.get(change.id)) as { updatedAt: string; createdAt?: string } | undefined
    // A local edit still waiting to be pushed, and written later, wins (the server will agree).
    if (local && newer(local.updatedAt, change.updatedAt) && (await queued(change.entity, change.id))) return

    if (change.deleted) {
      // deletedAt is when this device learned of it: local tombstones are purged 30 days after that.
      if (local) await table.update(change.id, { deletedAt: now, updatedAt: change.updatedAt })
      return
    }
    if (change.entity === 'savedFilter') {
      // Filters have no creation time in the contract: keep the local one when there is one.
      await table.put({ ...change.data, createdAt: local?.createdAt ?? change.data!.updatedAt, deletedAt: null })
    } else {
      await table.put({ ...change.data, deletedAt: null })
    }
  }

  /** Deletes records a resync didn't confirm, unless a local change to them is still queued or the
   *  server refused them for a plan limit (they were never on the server). */
  async function completeReset() {
    for (const { key } of await db.unconfirmed.toArray()) {
      const split = key.indexOf(':')
      const entity = key.slice(0, split) as SyncEntity
      const id = key.slice(split + 1)
      if (await queued(entity, id)) continue
      if (entity === 'setting') {
        await db.settings.delete(id)
        continue
      }
      if (await db.held.get([entity, id])) continue
      await tables[entity].delete(id)
    }
    await db.unconfirmed.clear()
  }

  return {
    async getCursor() {
      return ((await db.kv.get(CURSOR_KEY))?.value as string | undefined) ?? '0'
    },

    async peekOutbox(limit) {
      return (await db.outbox.orderBy('seq').limit(limit).toArray()).map((row) => row.mutation as SyncMutation)
    },

    outboxSize: () => db.outbox.count(),

    async removeFromOutbox(mutationIds) {
      if (!isOpen()) return
      await db.outbox.where('mutationId').anyOf(mutationIds).delete()
    },

    async applyChanges(changes, cursor, options = {}) {
      if (!isOpen()) return
      const now = new Date().toISOString()
      await db.transaction('rw', all, async () => {
        const resetting = (await db.unconfirmed.count()) > 0
        for (const change of changes) await apply(change, now, resetting)
        if (options.completeReset) await completeReset()
        if (cursor !== undefined) await db.kv.put({ key: CURSOR_KEY, value: cursor })
      })
      if (changes.length > 0 || options.completeReset) onRemoteChanges()
    },

    async beginReset() {
      if (!isOpen()) return
      await db.transaction('rw', all, async () => {
        await db.unconfirmed.clear()
        const keys: { key: string }[] = []
        for (const [entity, table] of Object.entries(tables)) {
          for (const id of (await table.toCollection().primaryKeys()) as string[]) {
            keys.push({ key: recordKey(entity as SyncEntity, id) })
          }
        }
        for (const key of (await db.settings.toCollection().primaryKeys()) as string[]) {
          keys.push({ key: recordKey('setting', key) })
        }
        await db.unconfirmed.bulkPut(keys)
      })
    }
  }
}
