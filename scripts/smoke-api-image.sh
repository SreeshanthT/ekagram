#!/usr/bin/env bash
# Smoke-tests a built API image the way a deploy runs it: against a throwaway Postgres, apply the
# migrations with the release command, start the server, then check it becomes healthy, reports the
# database ready, runs as a non-root user, and shuts down gracefully on SIGTERM (as sent by
# `docker stop`, Fly.io and Kubernetes).
# Usage: scripts/smoke-api-image.sh <image>
set -euo pipefail

image="${1:?usage: $0 <image>}"
id="ekagram-smoke-$$"
network="$id-net"
db="$id-db"
api="$id-api"
port="${SMOKE_PORT:-3999}"
database_url="postgres://ekagram:ekagram@$db:5432/ekagram"
# Everything the server needs at startup in production (NODE_ENV defaults to production in the image).
server_env=(
  -e DATABASE_URL="$database_url"
  -e BETTER_AUTH_SECRET=smoke-test-secret-that-is-long-enough
  -e SMTP_URL=smtp://localhost:1025
  -e PUBLIC_URL="http://localhost:$port"
  -e AI_PROVIDER=off
)

cleanup() {
  docker rm -f "$api" "$db" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
}
trap cleanup EXIT

fail() {
  echo "FAIL: $*" >&2
  docker logs "$api" 2>&1 | tail -20 >&2 || true
  exit 1
}

docker network create "$network" >/dev/null
docker run -d --name "$db" --network "$network" \
  -e POSTGRES_USER=ekagram -e POSTGRES_PASSWORD=ekagram -e POSTGRES_DB=ekagram \
  --health-cmd 'pg_isready -h 127.0.0.1 -U ekagram -d ekagram' --health-interval 1s --health-retries 60 \
  postgres:18-alpine >/dev/null
for _ in $(seq 1 60); do
  [ "$(docker inspect -f '{{.State.Health.Status}}' "$db")" = "healthy" ] && break
  sleep 1
done
[ "$(docker inspect -f '{{.State.Health.Status}}' "$db")" = "healthy" ] || fail "postgres never became healthy"

docker run --rm --network "$network" -e DATABASE_URL="$database_url" "$image" node dist/migrate.js ||
  fail "release command (migrate) failed"
echo "ok: migrations applied by the release command"

docker run -d --name "$api" --network "$network" "${server_env[@]}" -p "$port:3000" "$image" >/dev/null

status=starting
for _ in $(seq 1 60); do
  status="$(docker inspect -f '{{.State.Health.Status}}' "$api")"
  [ "$status" = "healthy" ] && break
  [ "$(docker inspect -f '{{.State.Running}}' "$api")" = "true" ] || fail "container exited"
  sleep 1
done
[ "$status" = "healthy" ] || fail "container never became healthy (status: $status)"
echo "ok: container healthy"

body="$(curl -fsS "http://127.0.0.1:$port/healthz")" || fail "/healthz request failed"
[ "$body" = '{"status":"ok"}' ] || fail "unexpected /healthz body: $body"
ready="$(curl -fsS "http://127.0.0.1:$port/readyz")" || fail "/readyz not ready"
[ "$ready" = '{"status":"ok","checks":{"database":"ok"}}' ] || fail "unexpected /readyz body: $ready"
echo "ok: /healthz and /readyz (database reachable)"

user="$(docker exec "$api" id -u)"
[ "$user" != "0" ] || fail "server runs as root"
echo "ok: runs as uid $user"

docker stop -t 15 "$api" >/dev/null
exit_code="$(docker inspect -f '{{.State.ExitCode}}' "$api")"
[ "$exit_code" = "0" ] || fail "exit code $exit_code after SIGTERM (expected 0)"
docker logs "$api" 2>&1 | grep -q '"signal":"SIGTERM"' || fail "no graceful-shutdown log line after SIGTERM"
echo "ok: graceful shutdown on SIGTERM"
