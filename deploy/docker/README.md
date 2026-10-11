# Docker

## Full stack in Docker (`dev` profile)

Everything needed to work on the backend, with no cloud accounts and nothing to install but Docker. From the repo root:

```bash
npm run stack:up             # build, start, and follow the logs; Ctrl+C stops the containers
npm run stack:down           # remove them (data volumes are kept)
npm run stack:down -- -v     # remove them and wipe the database and storage
```

`stack:up` starts the services below, runs the one-off `migrate` container (migrations, then the demo account; both are safe to repeat), and then starts `api-dev`: the API from source (the `dev` target of `apps/api/Dockerfile`, `tsx watch`) with the settings from `apps/api/.env.example`.

| What           | Where                                                                |
| -------------- | -------------------------------------------------------------------- |
| API            | http://localhost:3000 (reference: http://localhost:3000/docs)        |
| Emails sent    | http://localhost:8025 (Mailpit)                                      |
| Demo account   | `demo@ekagram.local` / `ekagram-demo-1234`                           |
| Database       | `postgres://ekagram:ekagram@localhost:5432/ekagram` (any SQL client) |
| Object storage | http://localhost:8333                                                |

**Hot reload:** `stack:up` runs Compose in watch mode. Saving a file in `apps/api/src` or `packages/contract/src` copies it into the container and the API restarts within a few seconds. Changing a `package.json`, the lockfile or a `tsconfig` rebuilds the image. (Files are synced rather than mounted because file-change events from a Windows or macOS folder don't reliably reach a container.) After adding a migration (`npm run db:generate -w @ekagram/api`), apply it with `npm run stack:migrate` while the stack is running.

Prefer running Node on your machine instead? Use `npm run infra:up` below and `npm run dev:api`.

## Local development services (`compose.dev.yml`)

Infrastructure the API needs when running on your machine. From the repo root:

```bash
npm run infra:up     # start everything and wait until it's healthy
npm run infra:down   # stop everything, api profile included (volumes are kept; `-- -v` wipes them)
```

| Service    | Address                                    | Credentials                                            | Purpose                                             |
| ---------- | ------------------------------------------ | ------------------------------------------------------ | --------------------------------------------------- |
| `postgres` | `localhost:5432`                           | `ekagram` / `ekagram`, database `ekagram`              | Postgres 18, the API's database                     |
| `mailpit`  | SMTP `localhost:1025`, UI `localhost:8025` | none                                                   | Catches every email the API sends                   |
| `s3`       | `http://localhost:8333`                    | `ekagram` / `ekagram-dev-secret` (`seaweedfs-s3.json`) | S3-compatible storage standing in for Cloudflare R2 |

Storage uses [SeaweedFS](https://github.com/seaweedfs/seaweedfs) because MinIO no longer publishes container images. Like R2, it rejects unsigned requests. The content catalog's bucket, `ekagram-catalog`, is created by `stack:up`'s migrate step, or by `npm run storage:setup -w @ekagram/api` when the API runs on your machine.

To run the API's **production image** inside the stack as well (it uses port 3000 too, so not together with `stack:up`):

```bash
docker compose -f deploy/docker/compose.dev.yml --profile api up -d --build --wait
```

## API image (`apps/api/Dockerfile`)

Build from the repo root: `docker build -f apps/api/Dockerfile -t ekagram-api .`

- **Stages:** manifests only (so `npm ci` stays cached until dependencies change), then build, then production dependencies, then the runtime.
- **Runtime:** only the bundle plus the API's production dependencies; npm is removed.
- **Security:** runs as the unprivileged `node` user.
- **Health:** a `HEALTHCHECK` against `/healthz`.
- **Shutdown:** Node is PID 1 and handles `SIGTERM` itself, so `docker stop` and platform deploys let in-flight requests finish.
- **Size:** about 61 MB compressed (the download) and 271 MB unpacked. Most of it is the Node runtime; our code plus its dependencies are about 25 MB.

`scripts/smoke-api-image.sh <image>` checks a built image: it becomes healthy, serves `/healthz`, doesn't run as root, and exits 0 with a shutdown log line after `SIGTERM`. CI runs it on every push and PR.
