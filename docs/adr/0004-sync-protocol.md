# 0004. Offline-first sync protocol

- Status: Accepted
- Date: 2026-09-25

## Context

Every client keeps a local store (SQLite, IndexedDB, Room) and must keep working offline. In remote mode, changes have to converge across devices. The existing desktop data already uses UUID ids, `updatedAt` and soft deletes on tasks.

## Decision

- Every syncable record carries:
  - a client-generated `id uuid`
  - `updated_at`
  - a `deleted_at` tombstone
  - a server-assigned `server_version` from one global Postgres sequence
- **Push:** `POST /sync/push` takes a batch of mutations, each with an idempotency id. The server resolves conflicts per record by **last-write-wins** on `updated_at`, then assigns a new `server_version`.
- **Pull:** `GET /sync/pull?since=<cursor>` returns changed records and tombstones in `server_version` order, plus the next cursor.
- Entity types (tasks, projects, sessions, filters, settings, notes, events) register with a **sync registry**, so adding one needs no protocol change.
- Clients use `packages/sync-client` (TS) or its Kotlin equivalent: an outbox of pending mutations, a pull loop with backoff, and pluggable storage adapters.
- **Live notices (#245):** `GET /sync/events` is a Server-Sent Events stream.
  - **What it sends:** `ready` when it opens, then a bare `changed` whenever the account's data changes, a ping every 25 s, and `reconnect` (with a jittered delay) before the server closes it. Notices carry no data; a device that hears one runs its normal push and pull.
  - **Where notices come from:** the trigger that assigns `server_version` also calls `pg_notify`. Each API replica holds one `LISTEN` connection and passes notices on to its open streams; a stream never holds a database connection.
  - **Polling:** stays as the fallback. It runs every 60 s, or every 5 min while the stream is open.
  - **Turning it off:** `SYNC_LIVE=false` removes the route, and devices go back to polling.
- The running timer is not synced live in v1. Completed focus sessions are.
- Tombstones are purged after a retention window, and a client whose cursor is older than that window does a full resync.

## Consequences

- Simple, predictable behaviour that is easy to test and to implement on Android.
- Concurrent edits to one record from two devices keep only the latest write. Field-level merging can be added per entity later if users need it.
- Counters such as `completedPomodoros` must be derived from, or reconciled with, the synced focus sessions rather than trusted as blind last-write-wins values.
