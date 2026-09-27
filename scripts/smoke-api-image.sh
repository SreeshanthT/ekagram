#!/usr/bin/env bash
# Smoke-tests a built API image: it becomes healthy, serves /healthz, runs as a non-root user, and
# shuts down gracefully on SIGTERM (as sent by `docker stop`, Fly.io and Kubernetes).
# Usage: scripts/smoke-api-image.sh <image>
set -euo pipefail

image="${1:?usage: $0 <image>}"
name="ekagram-api-smoke-$$"
port="${SMOKE_PORT:-3999}"

cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT

fail() {
  echo "FAIL: $*" >&2
  docker logs "$name" 2>&1 | tail -20 >&2 || true
  exit 1
}

docker run -d --name "$name" -p "$port:3000" "$image" >/dev/null

status=starting
for _ in $(seq 1 60); do
  status="$(docker inspect -f '{{.State.Health.Status}}' "$name")"
  [ "$status" = "healthy" ] && break
  [ "$(docker inspect -f '{{.State.Running}}' "$name")" = "true" ] || fail "container exited"
  sleep 1
done
[ "$status" = "healthy" ] || fail "container never became healthy (status: $status)"
echo "ok: container healthy"

body="$(curl -fsS "http://127.0.0.1:$port/healthz")" || fail "/healthz request failed"
[ "$body" = '{"status":"ok"}' ] || fail "unexpected /healthz body: $body"
echo "ok: /healthz"

user="$(docker exec "$name" id -u)"
[ "$user" != "0" ] || fail "server runs as root"
echo "ok: runs as uid $user"

docker stop -t 15 "$name" >/dev/null
exit_code="$(docker inspect -f '{{.State.ExitCode}}' "$name")"
[ "$exit_code" = "0" ] || fail "exit code $exit_code after SIGTERM (expected 0)"
docker logs "$name" 2>&1 | grep -q '"signal":"SIGTERM"' || fail "no graceful-shutdown log line after SIGTERM"
echo "ok: graceful shutdown on SIGTERM"
