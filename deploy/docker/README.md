# Docker

## Local development stack (`compose.dev.yml`)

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

Storage uses [SeaweedFS](https://github.com/seaweedfs/seaweedfs) because MinIO no longer publishes container images. Like R2, it rejects unsigned requests.

To run the API's **production image** inside the stack as well:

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
