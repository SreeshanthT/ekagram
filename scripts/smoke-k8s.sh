#!/usr/bin/env bash
# Deploys a built API image to a kind cluster with the Kustomize manifests (deploy/k8s/overlays/kind)
# and checks it the way a cluster runs it: the migration Job completes, the Deployment rolls out and
# turns ready (so /readyz reached Postgres), and the Service answers /healthz and /readyz with the
# security headers on.
# Usage: scripts/smoke-k8s.sh <image>   (the kind cluster must exist; KIND_CLUSTER names it)
set -euo pipefail

image="${1:?usage: $0 <image>}"
cluster="${KIND_CLUSTER:-ekagram}"
namespace=ekagram
port="${SMOKE_PORT:-18080}"
overlay="$(dirname "$0")/../deploy/k8s/overlays/kind"
k() { kubectl --namespace "$namespace" "$@"; }

pf_pid=""
cleanup() { [ -n "$pf_pid" ] && kill "$pf_pid" 2>/dev/null || true; }
trap cleanup EXIT

fail() {
  echo "FAIL: $*" >&2
  echo "--- resources" >&2
  k get all >&2 || true
  echo "--- events" >&2
  k get events --sort-by=.lastTimestamp 2>&1 | tail -n 30 >&2 || true
  echo "--- migration logs" >&2
  k logs job/ekagram-api-migrate --all-containers >&2 || true
  echo "--- api logs" >&2
  k logs deployment/ekagram-api --all-containers >&2 || true
  exit 1
}

# The overlay deploys the image as ekagram-api:ci.
if [ "$image" != "ekagram-api:ci" ]; then docker tag "$image" ekagram-api:ci; fi
kind load docker-image ekagram-api:ci --name "$cluster"

kubectl apply -k "$overlay"

# `kubectl wait` can't stop on either of two conditions, so poll: a failed Job ends the wait at once.
job_state() {
  k get job ekagram-api-migrate -o jsonpath='{range .status.conditions[?(@.status=="True")]}{.type} {end}'
}
for _ in $(seq 1 150); do
  case "$(job_state)" in
    *Complete*) break ;;
    *Failed*) fail "migration job failed" ;;
  esac
  sleep 2
done
case "$(job_state)" in *Complete*) ;; *) fail "migration job did not complete in time" ;; esac
echo "ok: migrations applied by the Job"

k rollout status deployment/ekagram-api --timeout=180s || fail "deployment did not become ready"
echo "ok: deployment rolled out and ready (database reachable)"

k port-forward service/ekagram-api "$port:80" >/dev/null 2>&1 &
pf_pid=$!
for _ in $(seq 1 30); do
  kill -0 "$pf_pid" 2>/dev/null || fail "port-forward exited (is port $port in use? set SMOKE_PORT)"
  curl -fsS "http://127.0.0.1:$port/healthz" >/dev/null 2>&1 && break
  sleep 1
done

curl -fsS "http://127.0.0.1:$port/healthz" | grep -q '"ok"' || fail "/healthz through the Service"
curl -fsS "http://127.0.0.1:$port/readyz" | grep -q '"database":"ok"' || fail "/readyz through the Service"
echo "ok: /healthz and /readyz through the Service"

curl -fsSI "http://127.0.0.1:$port/healthz" | grep -qi '^x-content-type-options: nosniff' || fail "security headers"
echo "ok: security headers"
