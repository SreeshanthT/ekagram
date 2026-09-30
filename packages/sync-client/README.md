# @ekagram/sync-client

The offline-first sync engine for TypeScript clients (desktop, web). It implements the client side of [ADR 0004](../../docs/adr/0004-sync-protocol.md) against `POST /sync/push` and `GET /sync/pull`. The server side is described in [apps/api](../../apps/api/README.md#sync).

```ts
import { createApiClient } from '@ekagram/api-client'
import { SyncEngine, createHttpTransport } from '@ekagram/sync-client'

const engine = new SyncEngine({
  storage, // a SyncStorage adapter over the app's local database
  transport: createHttpTransport(createApiClient({ baseUrl, token })),
  online // an OnlineMonitor: navigator.onLine on the web, net.isOnline in Electron
})
engine.onStatus((status) => showSyncStatus(status)) // idle | syncing | offline | error | unauthorized | stopped
engine.onDropped(({ mutation, reason }) => warn(reason)) // e.g. a plan limit
engine.start()

// Whenever the app writes a record, it also queues the mutation in the same local transaction, then:
engine.notifyChange()
```

## What the engine does

- **Push, then pull.** It pushes the outbox in batches that fit the server's limits (500 mutations and 4 MiB). Then it pulls every change after the stored cursor, page by page.
- **When it syncs:**
  - on `start()`
  - about a second after local changes (bursts are debounced into one push)
  - when the network comes back
  - every `pollIntervalMs` (60 s by default)
  - on `syncNow()`
- **Failures:**
  - Retries back off exponentially with jitter, from 1 s up to 5 min, and honor `Retry-After` (up to an hour).
  - Anything unexpected, such as an answer from a proxy, a storage error or a listener that throws, is retried the same way. The engine never stops without saying so in its status.
  - Going offline waits for the online monitor.
  - A `401` stops the engine (`unauthorized`) until `syncNow()`, for example after signing in again. Network flaps don't restart it with the expired session, and a `syncNow()` made while an attempt is still running always gets its own attempt.
- **Push results:**
  - `applied` and `stale` mutations leave the outbox. A `stale` result's `current` record, the server's winning version, is applied locally.
  - A `413` shrinks the batch, and the smaller size is kept for the rest of that push.
  - Mutations the server can never accept are dropped and reported through `onDropped`: rejected by a plan limit, pointed at by a validation error, or too large even alone. **The local record keeps the change the server never took.** The `onDropped` handler decides what to do: undo it, or keep it and show it as not synced.
- **Resync:** when a pull answers with `reset`, the engine marks every record unconfirmed and confirms each one it receives. The last page deletes the rest, except records with queued changes, in the same transaction as the final cursor. The `r…` cursor makes an interrupted resync resume rather than start over.

## Writing a storage adapter

`SyncStorage` (`src/storage.ts`) lists what the engine relies on. The short version:

- **Write the record and queue its mutation in one local transaction.**
- **Remove mutations only when the engine says so,** after the server answered. A crash before that just means a retry, which the server recognizes by mutation id, so nothing is duplicated.
- **Store pulled changes and their cursor in one transaction**, so nothing is skipped or applied twice.
- **Queued local edits win locally:** skip a pulled change only if the record has a queued mutation written later, because that edit wins on the server too. Otherwise apply the server's copy even when its timestamp is older than the local one: the server clamps clocks that run ahead, so a local timestamp means nothing once its edit is acknowledged.
- **Resyncs must survive a restart:** `beginReset` and the confirmations are durable, and `completeReset` prunes in the same transaction as the final cursor.

`MemoryStorage` is the reference implementation. The desktop SQLite adapter comes with the desktop sign-in (#120), and the IndexedDB adapter with the web app.

## Tests

`npm test -w @ekagram/sync-client` runs against a fake server (`src/testing/`) with the same semantics as the API, behind a network that can go offline, fail with any status, or lose a response after the server applied it. The tests cover:

- paging, and the local last-write-wins rule
- adopting stale records
- batching by count and by size
- offline-then-online, lost responses (applied exactly once), and restarts mid-sync and mid-resync
- backoff and Retry-After, an expired session, 413/400/limit drops
- debouncing and polling
- a seeded convergence test with two devices on a flaky network (60 more seeds passed locally)

`apps/api/src/sync/sync-client.db.test.ts` runs two real engines against the real API and Postgres.
