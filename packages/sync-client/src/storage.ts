import type { SyncChange, SyncEntity, SyncMutation } from '@ekagram/contract'

/** Identifies one synced record across entity types, e.g. in `pruneAfterReset`. */
export const recordKey = (entity: SyncEntity, id: string) => `${entity}:${id}`

/** The record a mutation writes: its id, or the key of a setting. */
export const mutationRecordId = (m: SyncMutation) =>
  m.op === 'delete' ? m.id : m.entity === 'setting' ? m.data.key : (m.data as { id: string }).id

/**
 * Where a client keeps its synced records, its outbox and its cursor: SQLite on desktop, IndexedDB on
 * the web, memory in tests. The engine relies on these guarantees:
 *
 * - **The outbox is written with the record.** When the app changes a record, it writes the record and
 *   queues the mutation in one local transaction, so a crash can't keep one without the other.
 * - **Mutations leave the outbox only when acknowledged** (`removeFromOutbox`, after the server
 *   answered). A crash before that means a retry, which the server recognises by mutation id.
 * - **Pulled changes and their cursor are stored together** (`applyChanges` with a cursor), so after
 *   a crash the next pull neither skips nor re-applies anything.
 * - **Queued local edits win locally.** A pulled change is skipped only if the record has a queued
 *   mutation written later (that edit will win on the server too). Otherwise the server's copy is
 *   applied even if its timestamp is older: the server clamps clocks that run ahead, so a local
 *   timestamp means nothing once its edit was acknowledged.
 */
export interface SyncStorage {
  /** The cursor after the last applied pull page: "0" before the first. */
  getCursor(): Promise<string>

  /** Up to `limit` queued mutations, oldest first. */
  peekOutbox(limit: number): Promise<SyncMutation[]>
  /** How many mutations are queued (shown as "pending" in the UI). */
  outboxSize(): Promise<number>
  /** Drops mutations the server has answered, or that can never be sent. */
  removeFromOutbox(mutationIds: string[]): Promise<void>

  /**
   * Applies changes and, with a cursor, stores it in the same transaction. Without a cursor: records
   * returned by a push, which don't move the cursor. A change is skipped only when the record has a
   * queued local change written later. During a resync, each change also confirms its record, and
   * `completeReset` finishes the resync in the same transaction: records still unconfirmed are
   * deleted, except those with queued mutations.
   */
  applyChanges(changes: SyncChange[], cursor?: string, options?: { completeReset?: boolean }): Promise<void>

  /**
   * The server is resending everything (its record of deletions is gone): mark every synced record
   * unconfirmed. Durable, so a resync interrupted by a crash resumes where it stopped.
   */
  beginReset(): Promise<void>
}
