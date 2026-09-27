# @ekagram/api

The Ekagram backend: accounts, sync and the REST API used by the desktop, web and Android apps. Fastify with zod validation (schemas come from `@ekagram/contract`), structured pino logs. See [ADR 0002](../../docs/adr/0002-backend-stack.md).

## Running locally

```bash
npm run infra:up                         # Postgres, Mailpit and S3 storage in Docker (deploy/docker)
cp apps/api/.env.example apps/api/.env   # DATABASE_URL for that stack; NODE_ENV=development
npm run db:migrate -w @ekagram/api       # apply migrations
npm run db:seed -w @ekagram/api          # optional: demo data for user "demo-user"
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

| Variable       | Default      | Notes                                                                             |
| -------------- | ------------ | --------------------------------------------------------------------------------- |
| `NODE_ENV`     | `production` | `development` enables pretty logs. Unset means production, the safe choice.       |
| `HOST`         | `0.0.0.0`    |                                                                                   |
| `PORT`         | `3000`       |                                                                                   |
| `DATABASE_URL` | _required_   | `postgres://…`; the local stack's URL is in `.env.example`                        |
| `LOG_LEVEL`    | `info`       | `fatal` … `trace`, or `silent`                                                    |
| `TRUST_PROXY`  | `false`      | `true` only behind a proxy you control, so client IPs come from `X-Forwarded-For` |

## Database

Postgres through [Drizzle ORM](https://orm.drizzle.team); the schema is `src/db/schema.ts`, and SQL migrations live in `drizzle/`.

- **Sync conventions (ADR 0004):** every synced table is keyed by `(user_id, id)` (ids are client-generated, so scoping them to the user means accounts can't collide or probe each other), carries `updated_at` and a `deleted_at` tombstone, and a `server_version` that a **database trigger** bumps from one global sequence on every insert and update - no write path can forget it. Before taking a version the trigger takes a transaction-scoped lock on the row's user, so each user's write transactions commit in version order (different users never wait on each other); otherwise a pull cursor could move past a version whose transaction commits later. There are no foreign keys between synced entities (sync may deliver a task before its project).
- **Changing the schema:** edit `schema.ts`, run `db:generate`, review the SQL, commit it. Anything Drizzle can't express (triggers, functions) goes in a custom migration: `npx drizzle-kit generate --custom --name <what>`. Never edit a migration that has shipped.
- **Deploys** run `node dist/migrate.js` as the release command, so a failing migration stops the release before the new version takes traffic.
- **Resetting locally:** `npm run infra:down -- -v && npm run infra:up`, then `db:migrate` (Drizzle has no down migrations).
- `src/db/mappers.ts` converts rows ⇄ contract entities (Date ⇄ ISO strings); sync and tombstone columns never leave the database layer.

## Tests

`npm test -w @ekagram/api` runs both projects. The `db` project starts one Postgres 18 container per run with [Testcontainers](https://testcontainers.com) (Docker must be running), migrates a template database, and gives each test file its own clone via `createTestDatabase()` (`src/test/db.ts`). Name such files `*.db.test.ts`. Without Docker, run `npx vitest run --project unit`.

## Conventions

- **Health:** `GET /healthz` (liveness, never touches dependencies) and `GET /readyz` (every registered `ReadinessCheck` must answer within 2 s, otherwise 503 naming the failing one). Neither is logged at `info`.
- **Errors:** every non-2xx response has the body `{ error: { code, message, details?, requestId } }` (`apiErrorSchema` in the contract). Throw `AppError` for expected failures. Only `AppError` and Fastify's own errors (bad JSON, 413, 415, …) show their message; any other error keeps its status but gets a generic message, and anything unexpected becomes `500 internal`, logged in full, so internals never reach clients. Validation failures are `400 validation_failed` with one `details` entry per field: a display `path` (`body.title`, `querystring.limit`) and exact `segments` (`['body', 'items', 1, 'title']`) for mapping back to form fields.
- **Request ids:** each response carries `x-request-id`, reused from the incoming header when it's a short plain token, otherwise generated. It appears in every log line for that request and in error bodies.
- **Routes** declare zod schemas for their input and output. Responses are serialized through the schema, so a handler can't leak fields it didn't declare.
- **Shutdown:** `SIGTERM`/`SIGINT` stops accepting connections and lets in-flight requests finish (up to 10 s).
