# 0005. Managed PaaS hosting, container-ready

- Status: Accepted
- Date: 2026-09-25

## Context

A small team needs low running costs and little ops work now, and the option to move to a VPS or Kubernetes later without rewriting the deployment.

## Decision

- **API:** a multi-stage Docker image pushed to GHCR and deployed to **Fly.io**.
  - `ekagram-api-staging` deploys on merge to `main`, and `ekagram-api` deploys on `v*` tags.
  - Migrations run as the Fly `release_command`.
- **Database:** **Neon** Postgres, with separate staging and prod projects and point-in-time recovery, plus a scheduled `pg_dump` to R2.
- **Web and admin:** **Cloudflare Pages**, with preview deploys for each PR.
- **Assets:** **Cloudflare R2** + CDN.
- **Observability:** Sentry, plus an uptime monitor.
- **Future options, kept working:**
  - `deploy/docker/compose.prod.yml` (api, web, admin, postgres, minio, caddy) for a single VPS or self-hosting
  - `deploy/k8s` Kustomize base + staging/prod overlays: Deployment, Service, Ingress, HPA, migration Job, ExternalSecrets placeholder
  - CI validates both with kubeconform and a kind smoke test so they don't drift

## Consequences

- Hosting starts on free or low-cost tiers and scales with usage.
- Every service is a container from the start, so moving hosts is a configuration change.
- There are several vendors to manage (Fly, Neon, Cloudflare), and their secrets live in GitHub environments.
