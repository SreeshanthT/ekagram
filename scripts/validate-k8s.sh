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

  # Every overlay must map the base's placeholder image; staging and prod must pull from our registry.
  # Matches `image:` whether or not it starts a list item. (Collected first rather than piped into
  # grep -q, which can end the pipe early and, under pipefail, flip the result.)
  images="$(echo "$rendered" | sed -nE 's/^[[:space:]-]*image:[[:space:]]*"?([^"[:space:]]+)"?.*$/\1/p' | sort -u)"
  for image in $images; do
    case "$image" in
      ekagram-api | ekagram-api:latest)
        echo "error: $name leaves the placeholder image '$image' unmapped" >&2
        status=1
        ;;
      ghcr.io/sreeshantht/*) ;;
      *)
        if [ "$name" != kind ]; then
          echo "error: $name deploys $image, which isn't from ghcr.io/sreeshantht" >&2
          status=1
        fi
        ;;
    esac
  done
done

exit "$status"
