# Ekagram platform architecture

Ekagram is growing from a local-only Electron desktop app into a multi-platform product: desktop, web, Android, a backend with accounts and sync, and an admin dashboard. This document is the reference for how those pieces fit together. The reasoning behind each major choice lives in the [ADRs](../adr/).

## Goals

- **Local mode stays first-class.** Without an account, every client works fully offline with a local store. Ads may be shown when the device is online, but never during a focus or break session.
- **Remote mode** adds an account, sync across devices, AI features and server-managed content. The free tier is limited. Pro (subscription) removes the limits and ads.
- **One UI codebase for desktop and web.** The React UI talks to the platform only through `PlatformApi`, so desktop (Electron IPC) and web (REST + IndexedDB) share every screen.
- **Identical behaviour across platforms.** The timer, recurrence, date grouping and stats logic is pure TypeScript with golden test fixtures, and Android runs those same fixtures against its Kotlin port.

## System overview

```
                 ┌──────────── packages/contract (zod → OpenAPI 3.1) ────────────┐
                 │                                                               │
 Desktop (Electron)      Web (Vite SPA/PWA)     Android (Kotlin/Compose)   Admin (apps/admin)
 SQLite local store      IndexedDB local store  Room local store           admin-only SPA
 packages/ui + core      packages/ui + core     Kotlin port, parity-tested        │
 sync-client (TS)        sync-client (TS)       WorkManager sync                  │
        └──────────────── HTTPS/JSON (bearer / cookie) ───────────────┴───────────┘
                                   │
                     apps/api — Fastify + zod type provider
                     Better Auth · Drizzle ORM · pg-boss jobs · Razorpay/Play webhooks
                     AI gateway (Claude API, SSE) · content catalog · admin routes
                          │                                    │
                PostgreSQL 16 (Neon)          Cloudflare R2 + CDN (audio, themes)
```

## Repositories

| Repository                                                                      | Contents                                            |
| ------------------------------------------------------------------------------- | --------------------------------------------------- |
| [`SreeshanthT/ekagram`](https://github.com/SreeshanthT/ekagram)                 | Monorepo: desktop, web, admin, API, shared packages |
| [`SreeshanthT/ekagram-android`](https://github.com/SreeshanthT/ekagram-android) | Native Android app (Kotlin + Jetpack Compose)       |

### Monorepo layout (target)

npm workspaces + Turborepo.

```
apps/
  desktop/        Electron app (current code, moved as-is)
  web/            Vite + React SPA/PWA
  admin/          Admin dashboard SPA (admin.<domain>, admin role only)
  api/            Fastify backend
packages/
  contract/       zod schemas + types → generated OpenAPI 3.1 spec
  core/           Pure logic: timer state machine, recurrence, dateGroups, stats, time + golden fixtures
  ui/             Shared React screens, stores, i18n — talks only to PlatformApi
  sync-client/    Storage-agnostic sync engine with SQLite and IndexedDB adapters
deploy/
  docker/         compose for local dev and self-hosting
  k8s/            Kustomize base + staging/prod overlays
  fly/            Fly.io app configs
docs/
  architecture/   This document
  adr/            Architecture decision records
```

## Clients

### Desktop (`apps/desktop`)

The current app, unchanged apart from its imports: Electron main process with the timestamp-based timer engine, SQLite through `node:sqlite`, and the tray, mini window and global shortcuts. `electronAdapter` implements `PlatformApi` over IPC. In remote mode it signs in through the system browser and syncs through `packages/sync-client`.

### Web (`apps/web`)

A Vite + React SPA that renders `packages/ui` through a `webAdapter`:

- **Local mode:** an IndexedDB (Dexie) store implements `PlatformApi` directly.
- **Remote mode:** the same IndexedDB store acts as a cache, kept in sync by `sync-client` through a REST client generated from the contract.
- **Timer:** runs in a Web Worker with the same timestamp model as desktop, plus the Notifications API and Wake Lock.
- **Desktop-only features:** hidden by `PlatformApi` capability flags or replaced (backup becomes a file download and upload, focus mode becomes fullscreen).
- Installable as a PWA.

### Android (`ekagram-android`)

Built natively with Kotlin, Jetpack Compose, Material 3, MVVM/UDF, Hilt, Room, DataStore and WorkManager.

- **Timer:** a foreground service with an exact alarm for the end of each phase, and recovery after the process is killed.
- **API client:** generated with Ktor from the published OpenAPI spec.
- **Payments and ads:** Play Billing for subscriptions, AdMob with UMP consent for ads.

### Admin (`apps/admin`)

A separate SPA on its own subdomain, so admin code never ships in the public bundle. The API enforces the `admin` role on every admin route and requires re-authentication for sensitive actions. It covers:

- the content catalog: sounds, chimes, timer themes
- user management
- the subscription and revenue overview
- remote config and feature flags
- announcements
- the audit log and analytics

## Backend (`apps/api`)

- **Framework:** Fastify with `fastify-type-provider-zod`, and env config validated with zod. The OpenAPI 3.1 spec is generated from `packages/contract`, and Scalar serves the docs at `/docs`.
- **Operations:** pino logs, `/healthz` and `/readyz`, one standard error envelope, rate limiting, a CORS allowlist and security headers.
- **Data:** PostgreSQL 16 through Drizzle ORM, with drizzle-kit migrations.
- **Auth:** Better Auth, self-hosted in our Postgres:
  - email/password with verification and reset
  - Google OAuth
  - bearer tokens for native clients
  - session revocation and a device list
  - a `role` field (`user`/`admin`)
- **Jobs:** pg-boss, backed by Postgres (no Redis), handles emails, webhook processing, reminders, audio normalization and cleanup.
- **Object storage:** Cloudflare R2 behind a CDN holds catalog assets and backups. Uploads use presigned URLs.

### Data model conventions

Every syncable table has:

- `id uuid`, generated on the client so records can be created offline
- `user_id`
- `updated_at`
- `deleted_at`, a tombstone instead of a hard delete
- `server_version bigint`, taken from one global sequence

Syncable entities: tasks, projects, focus sessions, saved filters, settings, notes, events.

### Sync protocol

See [ADR 0004](../adr/0004-sync-protocol.md).

- `POST /sync/push` takes a batch of mutations, each with an idempotency id. Conflicts are resolved per record by last-write-wins.
- `GET /sync/pull?since=<cursor>` returns changed records and tombstones in `server_version` order.
- Entity types register with a sync registry, so new features (notes, events) plug in without changing the protocol.
- The running timer is not synced live in v1. Only completed focus sessions sync.

## Feature domains before v1.0

| Domain            | Summary                                                                                                                                                                                                                |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Notes             | Normal and sticky notes, Markdown with edit and preview, optionally linked to a task or event, quick capture                                                                                                           |
| Events & Calendar | `events` entity with RRULE recurrence and reminders; month, week, day and agenda views; tasks on the calendar; time-blocking; server-side Google Calendar two-way sync                                                 |
| AI assistant      | Task breakdown into subtasks, note drafting and summarizing, "Ask doubts" chat about a task or note. The server proxies the Claude API, with metered quotas and opt-in consent ([ADR 0008](../adr/0008-ai-gateway.md)) |
| Content catalog   | Sounds, chimes and timer themes managed from admin, served from R2 and the CDN, cached offline by clients, with bundled defaults kept ([ADR 0009](../adr/0009-content-catalog-and-admin.md))                           |

## Modes, plans and monetization

|              | Local mode                         | Remote mode, Free        | Remote mode, Pro         |
| ------------ | ---------------------------------- | ------------------------ | ------------------------ |
| Account      | No                                 | Yes                      | Yes                      |
| Storage      | On-device only                     | On-device cache + server | On-device cache + server |
| Sync         | —                                  | Yes, with limits         | Unlimited                |
| AI assistant | —                                  | Small monthly quota      | Larger quota             |
| Ads          | Yes, when online, never in-session | Yes, never in-session    | No                       |

- **Web and desktop payments:** Razorpay Subscriptions. The server creates the subscription and the client opens Razorpay Checkout. Webhooks are verified by HMAC and made idempotent, and they update the entitlements.
- **Android payments:** Google Play Billing, which Play policy requires. The server verifies purchases and handles RTDN webhooks.
- **Entitlements:** one `entitlements` table. Pro bought on any platform unlocks every platform.
- **Ads:** AdSense on web (with a CMP consent banner) and AdMob with UMP on Android. Desktop shows a house/sponsor banner, because AdSense isn't permitted inside a packaged app.

See [ADR 0007](../adr/0007-monetization.md).

## Deployment

| Component     | Target                                                                                             |
| ------------- | -------------------------------------------------------------------------------------------------- |
| API           | Docker image → GHCR → Fly.io (`ekagram-api-staging` on merge to `main`, `ekagram-api` on `v*` tag) |
| Database      | Neon Postgres (separate staging and prod, point-in-time recovery) + scheduled `pg_dump` to R2      |
| Web, admin    | Cloudflare Pages, with a preview deploy for each PR                                                |
| Assets        | Cloudflare R2 + CDN                                                                                |
| Desktop       | Existing GitHub Actions release workflow (electron-builder → GitHub Releases, auto-update)         |
| Android       | GitHub Actions → signed AAB → Gradle Play Publisher (internal track, then production)              |
| Observability | Sentry on every app, plus an uptime monitor                                                        |

Two further setups are kept ready for later, though not used at first: a `deploy/docker/compose.prod.yml` for a single VPS, and Kustomize manifests in `deploy/k8s`. CI validates the manifests with kubeconform and a kind smoke test so they don't drift. See [ADR 0005](../adr/0005-hosting-and-deployment.md).

## Roadmap

| Milestone | Scope                                |
| --------- | ------------------------------------ |
| v0.7.0    | Monorepo & shared core               |
| v0.8.0    | Backend API foundation               |
| v0.9.0    | Deployment & infrastructure          |
| v0.10.0   | Sync & remote mode                   |
| v0.11.0   | Web app                              |
| v0.12.0   | Subscriptions & ads                  |
| v0.13.0   | Notes & quick capture                |
| v0.14.0   | Events & calendar                    |
| v0.15.0   | AI assistant                         |
| v0.16.0   | Admin dashboard & content management |
| v1.0.0    | Launch                               |

Android follows the same order in its own repo: foundation → timer and tasks → accounts and sync → monetization → notes and calendar → AI and catalog → Play release.
