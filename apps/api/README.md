# @ekagram/api

The Ekagram backend: accounts, sync and the REST API used by the desktop, web and Android apps. Fastify with zod validation (schemas come from `@ekagram/contract`), structured pino logs. See [ADR 0002](../../docs/adr/0002-backend-stack.md).

## Running locally

```bash
npm run infra:up                         # Postgres, Mailpit and S3 storage in Docker (deploy/docker)
cp apps/api/.env.example apps/api/.env   # optional: NODE_ENV=development gives pretty logs
npm run dev:api                          # from the repo root; restarts on change
```

The production image is built from `apps/api/Dockerfile`; see [deploy/docker](../../deploy/docker/README.md).

The server listens on `http://localhost:3000` by default.

| Script (`-w @ekagram/api`) | What it does                                                     |
| -------------------------- | ---------------------------------------------------------------- |
| `dev`                      | Run from source with `tsx`, reloading on change; loads `.env`    |
| `build`                    | Bundle to `dist/server.js` (esbuild; workspace packages inlined) |
| `start`                    | Run the built bundle                                             |
| `test`                     | Vitest, driving the app in-process with `app.inject()`           |

## Configuration

Environment variables, validated at startup (`src/config.ts`). Invalid values stop the server with a list of every problem.

| Variable      | Default      | Notes                                                                             |
| ------------- | ------------ | --------------------------------------------------------------------------------- |
| `NODE_ENV`    | `production` | `development` enables pretty logs. Unset means production, the safe choice.       |
| `HOST`        | `0.0.0.0`    |                                                                                   |
| `PORT`        | `3000`       |                                                                                   |
| `LOG_LEVEL`   | `info`       | `fatal` … `trace`, or `silent`                                                    |
| `TRUST_PROXY` | `false`      | `true` only behind a proxy you control, so client IPs come from `X-Forwarded-For` |

## Conventions

- **Health:** `GET /healthz` (liveness, never touches dependencies) and `GET /readyz` (every registered `ReadinessCheck` must answer within 2 s, otherwise 503 naming the failing one). Neither is logged at `info`.
- **Errors:** every non-2xx response has the body `{ error: { code, message, details?, requestId } }` (`apiErrorSchema` in the contract). Throw `AppError` for expected failures. Only `AppError` and Fastify's own errors (bad JSON, 413, 415, …) show their message; any other error keeps its status but gets a generic message, and anything unexpected becomes `500 internal`, logged in full, so internals never reach clients. Validation failures are `400 validation_failed` with one `details` entry per field: a display `path` (`body.title`, `querystring.limit`) and exact `segments` (`['body', 'items', 1, 'title']`) for mapping back to form fields.
- **Request ids:** each response carries `x-request-id`, reused from the incoming header when it's a short plain token, otherwise generated. It appears in every log line for that request and in error bodies.
- **Routes** declare zod schemas for their input and output. Responses are serialized through the schema, so a handler can't leak fields it didn't declare.
- **Shutdown:** `SIGTERM`/`SIGINT` stops accepting connections and lets in-flight requests finish (up to 10 s).
