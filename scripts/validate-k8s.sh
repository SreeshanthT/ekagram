#!/usr/bin/env bash
# Renders every Kustomize overlay and validates it against the Kubernetes schemas (kubeconform, with
# the CRDs catalog for ExternalSecret), then checks the deployable overlays point at a real image.
# Needs kubectl (for kustomize) and kubeconform on PATH.
# Usage: scripts/validate-k8s.sh
set -euo pipefail

root="$(dirname "$0")/../deploy/k8s/overlays"
kubernetes_version="${KUBERNETES_VERSION:-1.34.0}"
status=0

for overlay in "$root"/*/; do
  name="$(basename "$overlay")"
  echo "== $name"
  rendered="$(kubectl kustomize "$overlay")"
  echo "$rendered" | kubeconform -strict -summary \
    -kubernetes-version "$kubernetes_version" \
    -schema-location default \
    -schema-location 'https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json' ||
    status=1

  # Every overlay must map the base's placeholder image; staging and prod must pull from a registry.
  if echo "$rendered" | grep -Eq 'image: ekagram-api(:latest)?$'; then
    echo "error: $name leaves the placeholder image 'ekagram-api' unmapped" >&2
    status=1
  fi
  if [ "$name" != kind ] && echo "$rendered" | grep -E '^\s+image: ' | grep -vq 'image: ghcr.io/'; then
    echo "error: $name deploys an image that isn't from ghcr.io" >&2
    status=1
  fi
done

exit "$status"
