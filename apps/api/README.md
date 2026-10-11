# @ekagram/api

The Ekagram backend: accounts, sync and the REST API used by the desktop, web and Android apps. Fastify with zod validation (schemas come from `@ekagram/contract`), structured pino logs. See [ADR 0002](../../docs/adr/0002-backend-stack.md).

## Running locally

**All in Docker (nothing else to install):** `npm run stack:up` from the repo root starts the services, applies migrations, loads the demo account and runs the API from source; edits reload automatically. See [deploy/docker](../../deploy/docker/README.md#full-stack-in-docker-dev-profile).

**API on the host** (Node 22.9+), with only the services in Docker:

```bash
npm run infra:up                         # Postgres, Mailpit and S3 storage in Docker (deploy/docker)
cp apps/api/.env.example apps/api/.env   # DATABASE_URL for that stack; NODE_ENV=development
npm run db:migrate -w @ekagram/api       # apply migrations
npm run db:seed -w @ekagram/api          # optional: demo account demo@ekagram.local / ekagram-demo-1234
npm run dev:api                          # from the repo root; restarts on change
```

The production image is built from `apps/api/Dockerfile`; see [deploy/docker](../../deploy/docker/README.md).

The server listens on `http://localhost:3000` by default.

| Script (`-w @ekagram/api`) | What it does                                                       |
| -------------------------- | ------------------------------------------------------------------ |
| `dev`                      | Run from source with `tsx`, reloading on change; loads `.env`      |
| `build`                    | Bundle to `dist/server.js` (esbuild; workspace packages inlined)   |
| `start`                    | Run the built bundle                                               |
| `test`                     | Vitest: `unit` project (no Docker) and `db` project (needs Docker) |
| `db:generate`              | Create a migration from changes to `src/db/schema.ts`              |
| `db:migrate`               | Apply pending migrations to `DATABASE_URL`                         |
| `db:seed`                  | Insert demo data (refuses when `NODE_ENV=production`)              |
| `db:studio`                | Browse the database with Drizzle Studio                            |

## Configuration

Environment variables, validated at startup (`src/config.ts`). Invalid values stop the server with a list of every problem.

| Variable                                                                                   | Default                            | Notes                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NODE_ENV`                                                                                 | `production`                       | `development` enables pretty logs. Unset means production, the safe choice.                                                                                              |
| `HOST`                                                                                     | `0.0.0.0`                          |                                                                                                                                                                          |
| `PORT`                                                                                     | `3000`                             |                                                                                                                                                                          |
| `DATABASE_URL`                                                                             | _required_                         | `postgres://…`; the local stack's URL is in `.env.example`                                                                                                               |
| `LOG_LEVEL`                                                                                | `info`                             | `fatal` … `trace`, or `silent`                                                                                                                                           |
| `TRUST_PROXY`                                                                              | `false`                            | Which proxies' `X-Forwarded-For` to believe: a hop count (`1` behind one ingress or platform edge), addresses/CIDRs, or `true` (only if the proxy overwrites the header) |
| `BETTER_AUTH_SECRET`                                                                       | _required_                         | At least 32 random characters (`openssl rand -base64 32`)                                                                                                                |
| `PUBLIC_URL`                                                                               | `http://localhost:3000`            | Where clients reach the API; used in email links and OAuth callbacks                                                                                                     |
| `TRUSTED_ORIGINS`                                                                          | _(none)_                           | Browser origins (web app, admin) allowed to call the API, comma-separated exact origins; https in production                                                             |
| `SMTP_URL`                                                                                 | Mailpit, `smtp://localhost:1025`   | Required in production, e.g. `smtps://resend:<key>@smtp.resend.com:465`                                                                                                  |
| `MAIL_FROM`                                                                                | `Ekagram <no-reply@ekagram.local>` |                                                                                                                                                                          |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                                                 | _(off)_                            | Google sign-in and Google Calendar sync; set both. Redirect URIs: `<PUBLIC_URL>/auth/callback/google` and `<PUBLIC_URL>/calendar/google/callback`                        |
| `CALENDAR_TOKEN_KEY`                                                                       | derived from `BETTER_AUTH_SECRET`  | Encrypts stored Google Calendar tokens: 32 bytes, base64 (`openssl rand -base64 32`)                                                                                     |
| `GOOGLE_ENDPOINTS_URL`                                                                     | _(Google)_                         | Development and tests only: a stand-in for Google (`npx tsx src/test/fakeGoogle.serve.ts 5199`)                                                                          |
| `DOCS_ENABLED`                                                                             | on, except production              | Serve the API reference at `/docs`                                                                                                                                       |
| `STORAGE_ENDPOINT`, `STORAGE_BUCKET`, `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY` | _(off)_                            | Object storage for the [content catalog](#content-catalog): any S3-compatible service, Cloudflare R2 in production. Set all four or none                                 |
| `STORAGE_PUBLIC_ENDPOINT`                                                                  | `STORAGE_ENDPOINT`                 | Where apps reach the storage, for the host in download links (the dev stack's API uses `http://s3:8333`, apps `http://localhost:8333`)                                   |
| `FFMPEG_PATH`, `FFPROBE_PATH`                                                              | `ffmpeg`, `ffprobe`                | The commands catalog uploads are checked and prepared with (the API image has both)                                                                                      |
| `STORAGE_REGION`                                                                           | `auto`                             | The bucket's region (R2 takes `auto`)                                                                                                                                    |

## Accounts

[Better Auth](https://better-auth.com) runs inside the API ([ADR 0003](../../docs/adr/0003-authentication.md)), storing users, sessions and accounts in Postgres. Its endpoints live under `/auth` and keep Better Auth's own response format, so its client libraries work unchanged.

| Endpoint                                                                      | Purpose                                                                                        |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `POST /auth/sign-up/email`                                                    | Create an account; sends a verification email (sign-in needs a verified email)                 |
| `POST /auth/sign-in/email`                                                    | Sign in; sets the session cookie **and** returns a bearer token in the `set-auth-token` header |
| `POST /auth/sign-in/social`                                                   | Start Google sign-in (when configured)                                                         |
| `POST /auth/request-password-reset`, `POST /auth/reset-password`              | Password reset by emailed link; a reset signs out every session                                |
| `GET /auth/list-sessions`, `POST /auth/revoke-session`, `POST /auth/sign-out` | Devices and sessions                                                                           |
| `GET /me`                                                                     | The signed-in account (`accountSchema` in the contract), or 401                                |

- **Web and admin** use the HTTP-only session cookie. **Desktop and Android** send `Authorization: Bearer <token>`, using the token from `set-auth-token`.
- **Protecting a route:** add `onRequest: app.requireUser` (401 without a valid session) or `app.requireAdmin` (also 403 unless `role = admin`), then read the user with `currentUser(request)`. Use `onRequest`, not `preHandler`: it runs before the body is parsed and validated, so anonymous callers get a 401 instead of validation errors that reveal the schema.
- **Abuse protection:** rate limits are stored in Postgres, so they hold across instances, with tight budgets on sign-in, sign-up, password reset and verification emails. They key on the client IP as Fastify determines it: the API overwrites any client-sent `X-Forwarded-For` before Better Auth sees it, so the limits can't be dodged by spoofing that header. Behind a proxy, set `TRUST_PROXY` to the number of proxy hops (usually `1`), so the address comes from the entry the nearest proxy added, not one the client wrote.
- **Roles and bans** come from Better Auth's admin plugin (`role` and `banned` on `users`); banned users can't sign in.
- **Deleting a user** deletes all their data, because every table references `users` with `ON DELETE CASCADE`.
- **Migrations and seeding** only need `DATABASE_URL` (not the auth secret or SMTP), so a release command can run with the database credentials alone.

## Resources

All require a signed-in user (401 otherwise) and only ever see that user's own records: another user's id is answered with **404**, never 403, so ids can't be probed. Bodies and responses use the contract's schemas (`packages/contract/src/resources.ts`).

| Endpoint                                           | Notes                                                                                                                                                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /tasks`, `GET /tasks/:id`                     | Live tasks. Lists page by id: `?limit` (≤ 500, default 100) and `?after=<nextCursor>`                                                                                                                  |
| `POST /tasks`                                      | 201. Optional client-generated `id`: repeating the create returns the same task (200)                                                                                                                  |
| `PATCH /tasks/:id`                                 | Partial update; `updatedAt`/`createdAt` are always set by the server                                                                                                                                   |
| `DELETE /tasks/:id`, `POST /tasks/:id/restore`     | Soft delete (tombstone) and undo, like the desktop app                                                                                                                                                 |
| `POST /tasks/:id/complete-recurring`               | Marks a recurring task done and creates `nextOccurrence`, atomically. The row is locked: a second completion is a 409, except a retry with the same `nextOccurrence.id`, which returns the same result |
| `GET/POST /projects`, `DELETE /projects/:id`       | Deleting a project unlinks its tasks                                                                                                                                                                   |
| `GET/POST /filters`, `DELETE /filters/:id`         | Saved tag filters                                                                                                                                                                                      |
| `GET/POST /notes`, `GET/PATCH/DELETE /notes/:id`   | Notes and sticky notes                                                                                                                                                                                 |
| `GET/POST /events`, `GET/PATCH/DELETE /events/:id` | Calendar events (deleting a series deletes its overrides)                                                                                                                                              |
| `GET /sessions`, `POST /sessions`                  | Focus sessions; `?from`/`?to` filter by start time. A session linked to a task adds one to its `completedPomodoros` (once, even if the create is retried)                                              |
| `GET /settings`, `PATCH /settings`                 | Effective settings (defaults + changes). Send **only the settings the user changed**, so a device with an out-of-date copy can't undo another device's edit; invalid values are rejected               |

Reads never return tombstones, and there's no "changed since" filter: tracking changes incrementally, deletions included, is what sync (v0.10.0) is for. Dates must be real calendar dates (`2026-02-30` is rejected) and timestamps ISO 8601.

## Sync

The offline-first protocol from [ADR 0004](../../docs/adr/0004-sync-protocol.md), in `src/sync/`. Shapes are in `@ekagram/contract` (`sync.ts`).

- **`POST /sync/push`** takes up to 500 mutations and 4 MiB (`SYNC_PUSH_MAX_*` in the contract; clients split their outbox to fit), applied in order in one transaction:
  - A mutation is an **upsert** of a whole record, or a **delete** (a tombstone).
  - Entities: `task`, `project`, `focusSession`, `savedFilter`, `note`, `event`, and `setting`, which merges per key and can't be deleted.
  - Each record keeps the write with the newest `updatedAt` (**last write wins**). The comparison and the write happen in one statement (`INSERT … ON CONFLICT DO UPDATE … WHERE stored < incoming`).
  - Timestamps ahead of the server's clock are clamped to now, so a fast clock can't win forever.
- **Results:** each mutation gets one, and every status is final, so the client drops the mutation from its outbox.
  - `applied`: comes with the record's new `version`.
  - `stale`: a newer write already won. It comes with **`current`**, the server's record: the client's cursor may already be past that version, so a pull wouldn't bring it back.
  - `rejected`: comes with a `reason`. `limit_reached` means the account's plan doesn't allow another record of that kind (see [Plans and limits](#plans-and-limits)). Limits are asked only before a push would add a live record (creating one, or reviving a deleted one).
- **Idempotency:** results are stored by `mutationId` (`sync_mutations`), so a retried push returns the same results without applying anything again. Pushes for one user run one at a time (the same advisory lock the version trigger takes).
- **`GET /sync/pull?since=<cursor>&limit=`** returns changes and tombstones in `version` order, with the next `cursor` and `hasMore`. All reads happen in one repeatable-read snapshot. The version trigger makes a user's versions visible in order, so a snapshot never has a gap that a cursor could skip.
- **Retention:** every 6 hours (`src/server.ts`; one instance per round, through an advisory lock), tombstones and idempotency records older than 30 days are purged, and each affected user's **watermark** is raised to the highest purged version. Tombstones age from when the server received the delete, so a delete made offline long ago still gets the full window. A pull whose cursor is below the watermark would miss deletions, so it starts over from the beginning with `reset: true`. Its pages return `r…` cursors that continue the resync, the last page's cursor is past the watermark, and afterwards the client drops every synced record it didn't receive. Cursors are opaque to clients: store the one each pull returns and send it back.
- **Adding an entity** (notes, events): a table with the sync columns and the version trigger, a contract schema, an entry in `src/sync/registry.ts`, and the entity name in `syncEntitySchema`.
- **Known limits:**
  - Last write wins is per record, so concurrent edits to different fields of one task keep only the newer edit.
  - `completedPomodoros` is a plain field under last write wins, so two devices finishing sessions on one task at once can undercount (ADR 0004 suggests deriving it from sessions).
  - A device offline for longer than the retention window can bring a deleted record back by pushing an old edit of it.

**Tests** (`src/sync/sync.db.test.ts`) cover:

- ordering, paging, isolation between accounts, last write wins, tombstones, stale results, clamping, settings, idempotency (including concurrent retries), validation, plan limits and retention
- a model-based convergence test: two simulated devices make random interleaved edits, deletes, pushes (some concurrent) and pulls, and must end up identical to a reference model where the newest write wins (5 seeds in CI; 40 more passed locally)

**Load baseline:** `npm run load:sync -w @ekagram/api` runs against the local database with rate limits lifted. On a Windows 11 dev machine with Docker Desktop and Postgres 18:

| Scenario             | Push (50 mutations)    | Pull                 | Throughput                 |
| -------------------- | ---------------------- | -------------------- | -------------------------- |
| 1 user, 1 device     | p50 100 ms, p95 140 ms | p50 24 ms, p95 38 ms | ~400 mutations/s           |
| 20 users × 2 devices | p50 1.3 s, p95 2.0 s   | p50 0.6 s, p95 1.0 s | ~990 mutations/s, 0 errors |

Each mutation is currently its own statement. Under concurrency the 20-connection pool and each user's serialized pushes dominate, so set-based batching is the next step if this becomes a bottleneck.

## Google Calendar

Each account can connect a Google Calendar (#146). The server keeps it in sync, so every app gets the result.

| Endpoint                        | What it does                                                                                                                                               |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /calendar/google`          | Whether it's connected, to which Google account, and how syncing is going                                                                                  |
| `POST /calendar/google/connect` | Returns Google's consent page. `returnTo` is where Google's answer is handed back: a page on a trusted origin, or the desktop's loopback listener          |
| `GET /calendar/google/callback` | Where Google sends the browser. Public, and uses nothing up: it hands the answer on to `returnTo`                                                          |
| `POST /calendar/google/finish`  | The signed-in app finishes with that answer. Only the account that started can finish, so a shared consent link can't attach a calendar to another account |
| `DELETE /calendar/google`       | Disconnects: deletes the tokens and revokes them at Google                                                                                                 |

- **Sync:** `src/calendar/sync.ts` runs every 30 s for accounts that are due: every 2 minutes, or 15 with push notifications as a safety net. `POST /calendar/google/sync` makes an account due now, and `POST /calendar/google/webhook` receives Google's push notifications, which need an https `PUBLIC_URL`.
  - **Google → Ekagram:** each change is applied as a sync mutation dated with Google's `updated`, so the later edit wins.
  - **Ekagram → Google:** changes are found by server version from a cursor.
  - **Tasks:** tasks that aren't done go to an "Ekagram tasks" calendar. Title and date edits made there come back.
  - **Repeating events:** overrides become Google exceptions; exdates become EXDATEs.
  - **Skipped events:** repeats Ekagram can't express (RDATE, HOURLY, and similar) are left out and counted.
  - **Disconnecting:** deletes the links and the tasks calendar.
- **Permissions:** consent asks for `calendar.events` (the person's events) and `calendar.app.created` (the calendar Ekagram makes for tasks), with offline access. It uses PKCE.
- **Tokens:** stored AES-256-GCM encrypted, bound to their account, and removed with the account.
- **Google Cloud console setup:**
  - Add the redirect URI `<PUBLIC_URL>/calendar/google/callback` to the OAuth client.
  - Add both scopes to the consent screen.

## AI

Every AI request goes through the API (ADR 0008), so no key reaches an app. Providers are interchangeable (#147):

| `AI_PROVIDER` | What it is                                                                           | Key                  | Default model                            |
| ------------- | ------------------------------------------------------------------------------------ | -------------------- | ---------------------------------------- |
| `ollama`      | A model on this computer ([ollama.com](https://ollama.com)). The development default | none                 | `qwen2.5:7b`                             |
| `groq`        | Hosted; free tier                                                                    | `GROQ_API_KEY`       | `llama-3.3-70b-versatile`                |
| `gemini`      | Google AI Studio; free tier                                                          | `GEMINI_API_KEY`     | `gemini-2.5-flash`                       |
| `openrouter`  | Many models behind one key; free models                                              | `OPENROUTER_API_KEY` | `meta-llama/llama-3.3-70b-instruct:free` |
| `cerebras`    | Hosted; free tier                                                                    | `CEREBRAS_API_KEY`   | `llama-3.3-70b`                          |
| `anthropic`   | Claude (paid)                                                                        | `ANTHROPIC_API_KEY`  | `claude-opus-5-5`                        |
| `off`         | AI disabled (the kill switch); routes answer 503                                     |                      |                                          |

**Picking a provider:**

- Production must set `AI_PROVIDER`; tests have AI off unless they turn it on.
- `AI_MODEL` and `AI_BASE_URL` override the first provider's model and address.
- `OLLAMA_URL` moves Ollama wherever it's used. The dev stack sets it to the host: `http://host.docker.internal:11434/v1`.
- `AI_FALLBACK` (e.g. `gemini,openrouter`) is tried in turn when a provider is rate limited or down. Free tiers' limits are shared by every user of the account.
- **Free tiers change:** check a provider's current limits and whether it uses prompts to train before relying on it. Notes and tasks are users' private content.

**Local setup:**

1. Install Ollama for Windows/macOS/Linux.
2. Run `ollama pull qwen2.5:7b` (≈4.7 GB; `llama3.2:3b` on a lighter machine).
3. Run `npm run stack:up`.

Or run Ollama in Docker instead of installing it: uncomment the `ollama` and `ollama-pull` services and the `ollama-data` volume in `deploy/docker/compose.dev.yml`, then `npm run stack:up`. The first run downloads the model; `OLLAMA_MODEL` picks another one (set `AI_MODEL` to match). It uses the CPU unless the GPU block there is uncommented too.

Check it with `POST /ai/check`, signed in: it streams a one-line greeting.

**Requests:**

- `GET /ai/status` says what's answering.
- `POST /ai/:feature` streams Server-Sent Events: `delta` (`{ text }`), or for a structured feature one validated `result` (`{ value }`). Then comes `done` (provider, model, tokens) or `error` (`ai_busy`, `ai_unavailable`, `ai_invalid_output`, `ai_failed`).
- Features: `check`; `breakdown` (a task into subtasks with pomodoro estimates; JSON, asked again once if it doesn't fit); `note_draft` and `note_rewrite` (summarize or tidy; streamed Markdown); `note_tasks` (the tasks in a note; JSON).
- `ask` ("Ask doubts" about a task or note): the conversation is kept per task or note, sent back within a budget, and the note is cut to its start. `GET` / `DELETE /ai/chats/:kind/:id` read and clear it.
- `assistant` (the floating assistant, #229-#231): answers `{reply, actions[]}` (JSON, validated). Actions create, change or delete tasks, events and notes, naming existing items by the handles of the workspace the app sends (never ids); days and times are the person's words, worked out by the app. The API never writes those records: the app shows each action as a card and applies only what the person applies. Its conversation is `assistant/main`: the person's messages, and its replies kept with a "Proposed: …" line per action (never the workspace).

**Metering and quota:**

- Each request is a row in `ai_usage`: feature, provider, model, tokens, cost in micro-dollars (0 for Ollama and free tiers), status and latency.
- The plan's `ai.requestsPerMonth` (Free 20, Pro 500) counts this UTC calendar month's requests that didn't fail. Over it: `403 limit_reached`.

## Plans and limits

Free and Pro (#119, [ADR 0007](../../docs/adr/0007-monetization.md)), in `src/entitlements/`. Everything a plan can limit is listed once, with its defaults, in `LIMIT_CATALOG` (`@ekagram/contract`, `entitlements.ts`). Admins change the values without a release.

- **Resolving a limit:** an account's own override (unless expired), else its plan's value as an admin set it (`plan_limits`), else the catalog default. The plan is Pro while the account's `entitlements` row says so and its period hasn't ended; otherwise free.
- **Enforced now:**
  - `projects.active`, `tasks.active`, `savedFilters.active` and `notes.active` (sticky notes count as notes), both on sync push (result `limit_reached`) and on REST creates and restores (`403 limit_reached`)
  - `devices.synced` on every sync request. The sessions that synced first hold the slots, and a later one gets `403 device_limit` until one of them signs out or expires. This limits devices that keep an offline copy; online use through the REST routes (the web app) isn't counted.
  - `ai.requestsPerMonth` on every AI request (`403 limit_reached`), counting this UTC month's requests that didn't fail (see [AI](#ai))
  - `catalog.pro` when a Pro catalog item's file is asked for (`403 pro_required`; see [Content catalog](#content-catalog))

  The other limits (history range, events, ads) are defined, editable and returned to clients, and get enforced when their features ship.

- **Over a limit** (a downgrade, or a lowered limit): nothing is deleted or hidden. Existing records can still be edited and deleted, but no new ones are added until the account is under the limit.
- **`GET /me/entitlements`:** the plan, every limit, current use and `overLimit`.
- **Admin** (role `admin`; every change goes to `admin_audit_log` with what it replaced):

  | Route                                         |                                                                                                           |
  | --------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
  | `GET /admin/plans`                            | every limit: kind, whether enforced, defaults and each plan's value                                       |
  | `PATCH /admin/plans/:plan/limits`             | change some of a plan's limits: `{ "projects.active": 10 }` (null = unlimited)                            |
  | `GET /admin/users/:id/entitlements`           | an account's plan, limits and use                                                                         |
  | `PUT` / `DELETE /admin/users/:id/entitlement` | give or end Pro without payment (`{ "plan": "pro", "periodEnd": null }`); refused for a paid subscription |
  | `PUT` / `DELETE /admin/users/:id/limits/:key` | one account's own limit: `{ "value": 20, "reason": "…", "expiresAt": null }`                              |

  The admin panel's screen comes with v0.16; until then use `/docs` or curl with an admin's bearer token:

  ```sh
  curl -X PATCH localhost:3000/admin/plans/free/limits -H "authorization: Bearer $TOKEN"     -H 'content-type: application/json' -d '{"projects.active": 10}'
  ```

- Plan values are cached for 30 seconds per instance, and an instance's own admin writes clear its cache at once.

## Content catalog

Sounds, chimes and timer themes the team publishes (#154, [ADR 0009](../../docs/adr/0009-content-catalog-and-admin.md)), in `src/catalog/`. Files are in object storage (`src/storage/`); item details are in the `catalog_items` table.

- **`GET /catalog`:** every published item, to anyone. Cached for 5 minutes, with an ETag (`If-None-Match` gets a `304`); each instance keeps its copy for 15 seconds, and an admin's change on it clears that at once. An item's `version` changes when its file does.
- **`GET /catalog/:id/asset`:** `{ url, expiresAt }`, a presigned link to the file that works for 10 minutes. A Pro item needs the `catalog.pro` limit, which Pro has (and which an admin can give a plan or one account): signed out gets `401`, otherwise `403 pro_required`. Without storage configured it's `503 unavailable`. The bucket itself is private, so files are only reachable through these links.
- **Admin** (each change needs a recent step-up and is audited as `catalog.*`): `GET/POST /admin/catalog`, `PUT /admin/catalog/:id` (name, category, tier, order; the type is fixed once there's a file), `PUT /admin/catalog/:id/published`, and `DELETE /admin/catalog/:id`. An item can be published only once it has a file, which the database enforces too, and deleted only once unpublished, its file going with it. The dashboard's Content page does all of this.
- **Files** (#155; starting an upload needs a recent step-up, only the admin who started it can finish it, and the file it becomes is audited as `catalog.file`):
  1. `POST /admin/catalog/:id/uploads` with `{ mime, sizeBytes }` checks the type and size against `CATALOG_UPLOAD_RULES` (`@ekagram/contract`) and returns a presigned `PUT` (30 minutes). The browser sends the file straight to storage, so the bucket needs a CORS rule allowing `PUT` from the admin's origin, and `GET` from the web app's origin for the apps' downloads (#156). SeaweedFS allows both by default; set them on R2.
  2. `POST /admin/catalog/:id/uploads/:uploadId/complete` checks the object arrived with the announced size and type, and queues it.
  3. The worker (`src/catalog/processing.ts`, started by `src/server.ts` at once and every 30 s) runs `ffprobe` on the file: what it really holds, and its length or dimensions. Audio is brought to −16 LUFS (EBU R128) and stored as MP3; images are kept as they are. The result becomes the item's file under a new key, with `version` one higher, and the old file and the upload are removed. ffmpeg runs only on local files (`-protocol_whitelist file`), with a time limit.
  4. A file that isn't right fails with a reason the dashboard shows. A server-side failure is tried again, up to 3 times. Any instance may process: uploads are claimed (`FOR UPDATE SKIP LOCKED`), and one left by a stopped worker is taken again after 10 minutes. A newer upload replaces any still on its way.

  `GET /admin/catalog/:id/file` gives a preview link to any item's file. `PUT /admin/catalog/order` sets the order (`{ ids }`, audited as `catalog.reorder`). The API image includes ffmpeg; elsewhere, `FFMPEG_PATH` and `FFPROBE_PATH` point at them.

- **Local storage:** the dev stack's `s3` service, whose `ekagram-catalog` bucket is created on start. For another S3-compatible service in development, `npm run storage:setup -w @ekagram/api` creates the configured bucket.

## API reference (OpenAPI)

The OpenAPI 3.1 document is generated from the same zod schemas the routes validate with, so it can't drift from what the API actually accepts and returns.

- **`openapi.json`** is committed. Regenerate it after changing a route or schema: `npm run openapi -w @ekagram/api`. A unit test and CI both fail if the committed file is out of date, and CI lints it (`npm run openapi:lint`, Redocly) and publishes it as the `openapi` build artifact, which the Android app generates its client from.
- **`/docs`** serves an interactive reference (Scalar). It's on by default except in production; set `DOCS_ENABLED=true` to turn it on there.
- **Every route needs an entry in `ROUTE_DOCS`** (`src/openapi-spec.ts`): its `operationId` (the method name in generated clients, so don't rename casually), summary, tag and whether it needs a signed-in user. A test fails if a route is missing or an entry is stale. Every operation also documents the error envelope as its `4XX`/`5XX` response.
- Better Auth's `/auth` endpoints are left out; see the Accounts section.
- **TypeScript clients** (web, admin) use `@ekagram/api-client` (`packages/api-client`), typed from this document: regenerate its types with `npm run generate -w @ekagram/api-client`.

## Database

Postgres through [Drizzle ORM](https://orm.drizzle.team); the schema is `src/db/schema.ts`, and SQL migrations live in `drizzle/`.

- **Sync conventions (ADR 0004):** every synced table is keyed by `(user_id, id)` (ids are client-generated, so scoping them to the user means accounts can't collide or probe each other), carries `updated_at` and a `deleted_at` tombstone, and a `server_version` that a **database trigger** bumps from one global sequence on every insert and update - no write path can forget it. Before taking a version the trigger takes a transaction-scoped lock on the row's user, so each user's write transactions commit in version order (different users never wait on each other); otherwise a pull cursor could move past a version whose transaction commits later. There are no foreign keys between synced entities (sync may deliver a task before its project).
- **Changing the schema:** edit `schema.ts`, run `db:generate`, review the SQL, commit it. Anything Drizzle can't express (triggers, functions) goes in a custom migration: `npx drizzle-kit generate --custom --name <what>`. Never edit a migration that has shipped.
- **Deploys** run `node dist/migrate.js` as the release command, so a failing migration stops the release before the new version takes traffic.
- **Resetting locally:** `npm run infra:down -- -v && npm run infra:up`, then `db:migrate` (Drizzle has no down migrations).
- `src/db/mappers.ts` converts rows ⇄ contract entities (Date ⇄ ISO strings); sync and tombstone columns never leave the database layer.

## Security

`src/security.ts`, registered before every route:

- **Rate limits** per client IP (IPv6 by /64), by budget: `auth` 60/min for `/auth/*` (in front of Better Auth's own stricter limits on sign-in, sign-up and emails, which are stored in Postgres), `read` 300/min for GET, `write` 120/min for everything else. A route picks another budget, or opts out, with `config: { rateLimitBudget }`; only `/healthz` opts out. Limits run before the auth guards, so a flood never costs session lookups. Over budget is `429 rate_limited` with `Retry-After`. Counters are in memory, per instance.
- **CORS:** only the API's own origin and `TRUSTED_ORIGINS` (exact http(s) origins; https only in production), with credentials. Requests without an `Origin` (Android, the desktop main process, servers) aren't affected. A state-changing request from any other origin, including `Origin: null` from a `file://` page such as the desktop renderer, is refused with `403` before it runs, since CORS alone would only hide the response. So desktop API calls belong in the main process. Custom-scheme origins (e.g. app deep links for OAuth) aren't supported yet. Preflights aren't rate limited: like `/healthz`, they touch nothing.
- **Headers** (helmet): a CSP that allows nothing (the API serves JSON), `nosniff`, HSTS, no referrer, framing denied (CSP `frame-ancestors` and `X-Frame-Options: DENY`). `/docs` drops only the CSP.
- **Body size:** 512 KiB by default, 64 KiB on `/auth/*`; oversized is `413 payload_too_large`. Routes that need more (uploads, sync) set their own `bodyLimit`.
- **Authorization:** a test sweeps every registered route and expects `401` without a session, except an explicit public list in `src/security.test.ts`. See the checklist in [CONTRIBUTING](../../CONTRIBUTING.md#adding-an-api-route).

## Tests

`npm test -w @ekagram/api` runs both Vitest projects; `npm run test:coverage -w @ekagram/api` also writes a coverage report to `coverage/` (open `coverage/index.html`).

- **`unit`** (`*.test.ts`): no dependencies. Run it alone with `npx vitest run --project unit` when Docker isn't available.
- **`db`** (`*.db.test.ts`): needs Docker. [Testcontainers](https://testcontainers.com) starts one Postgres 18 per run and migrates a template database with the real migrations. Each test file then gets its own clone of that template through `createTestDatabase()` (`src/test/db.ts`), so files can't see each other's data and can run in parallel. Tests within a file share their database, so each one works with its own fresh users (the factories generate unique ids) rather than relying on an empty table.
- **Helpers** (`src/test/`):
  - `createTestApp(testDb)` builds the complete app (accounts and every resource) with test config, an in-memory mailer and rate limits no suite will reach (every `inject()` comes from one address). Rate-limit tests pass their own `rateLimits`. Unit tests use `testConfig(UNUSED_DATABASE_URL)`.
  - Factories arrange state directly in the database, with no HTTP calls and no password hashing:
    - `createSignedInUser(db, { admin? })` returns `{ id, headers }`, ready for `app.inject({ headers })`. `createSession` adds a session (optionally expired) for an existing user. Sessions get the real lifetime, so Better Auth doesn't renew them on first use.
    - `createTask`, `createProject`, `createSavedFilter` and `createFocusSession` accept any contract fields as overrides. They validate the result against the contract, so a bad override fails right there, and return the entity as the API serializes it. They insert exactly that state; route side effects aren't applied (e.g. recording a session doesn't bump the task's pomodoros).
    - `setSettings` stores or replaces settings for a user.
    - `createAccount` makes an email + password account, for tests of the sign-in flow itself.
- **CI** runs the API tests in their own `api-tests` job, with coverage. The totals appear on the run's summary page, the HTML report is uploaded as the `api-coverage` artifact, and the job fails if coverage drops below the thresholds in `vitest.config.ts`.

## Conventions

- **Health:** `GET /healthz` (liveness, never touches dependencies) and `GET /readyz` (every registered `ReadinessCheck` must answer within 2 s, otherwise 503 naming the failing one). Neither is logged at `info`.
- **Errors:** every non-2xx response has the body `{ error: { code, message, details?, requestId } }` (`apiErrorSchema` in the contract). Throw `AppError` for expected failures. Only `AppError` and Fastify's own errors (bad JSON, 413, 415, …) show their message; any other error keeps its status but gets a generic message, and anything unexpected becomes `500 internal`, logged in full, so internals never reach clients. Validation failures are `400 validation_failed` with one `details` entry per field: a display `path` (`body.title`, `querystring.limit`) and exact `segments` (`['body', 'items', 1, 'title']`) for mapping back to form fields.
- **Request ids:** each response carries `x-request-id`, reused from the incoming header when it's a short plain token, otherwise generated. It appears in every log line for that request and in error bodies.
- **Routes** declare zod schemas for their input and output. Responses are serialized through the schema, so a handler can't leak fields it didn't declare.
- **Shutdown:** `SIGTERM`/`SIGINT` stops accepting connections and lets in-flight requests finish (up to 10 s).
