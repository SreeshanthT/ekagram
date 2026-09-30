# Kubernetes manifests

The API on Kubernetes, with [Kustomize](https://kustomize.io) (built into `kubectl`). Ekagram runs on a managed platform (ADR 0005); these manifests keep a Kubernetes path ready and tested. CI validates every overlay and deploys the `kind` overlay to a real cluster on each PR.

```
deploy/k8s/
  base/                 Deployment, Service, Ingress, HPA, PodDisruptionBudget, migration Job,
                        ServiceAccount, ConfigMap, ExternalSecret (placeholder)
  overlays/staging/     namespace ekagram-staging, image :main, 1–2 replicas, docs on
  overlays/prod/        namespace ekagram, image pinned to a release tag, 2–6 replicas
  overlays/kind/        throwaway cluster for CI and local trials (in-cluster Postgres, plain Secrets)
```

What the base sets up:

- **Pods** run as uid 1000 with a read-only root filesystem, no capabilities, the `RuntimeDefault` seccomp profile and no service account token. They're spread across nodes.
- **Probes:** the startup and liveness probes use `/healthz`, and the readiness probe uses `/readyz`, so a pod takes traffic only while it can reach the database.
- **Rolling updates** never drop below the current replica count. A 5 s `preStop` pause lets endpoint removal propagate before `SIGTERM`, and the server then drains for up to 10 s.
- **Configuration** comes from a generated ConfigMap, so changing a value rolls the pods. Secrets come from the `ekagram-api-secrets` Secret.
- **The migration Job** runs `node dist/migrate.js` with the release image. It's the counterpart of the managed platform's release command.

## Cluster prerequisites

| For             | Install                                                                                                                                                                      | Or                                                              |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Ingress and TLS | [ingress-nginx](https://kubernetes.github.io/ingress-nginx/), [cert-manager](https://cert-manager.io) with a `letsencrypt` ClusterIssuer (`letsencrypt-staging` for staging) | Patch the Ingress for your controller                           |
| Secrets         | [External Secrets Operator](https://external-secrets.io) and a `ClusterSecretStore` named `ekagram`                                                                          | Create the Secret by hand (below) and remove the ExternalSecret |
| Autoscaling     | [metrics-server](https://github.com/kubernetes-sigs/metrics-server)                                                                                                          | Without it, the HPA holds `minReplicas`                         |

## Configuration

Before a first deploy, edit the overlay:

- the hosts in `configMapGenerator` (`PUBLIC_URL`, `TRUSTED_ORIGINS`, `MAIL_FROM`) and in the Ingress patch; the placeholders are `example.com` until the domain is chosen (#109)
- the image tag (`images`)
- the secret manager keys (`ExternalSecret` patch)

Every variable is described in [apps/api/README.md](../../apps/api/README.md#configuration).

## Secrets

The `ekagram-api-secrets` Secret needs `DATABASE_URL`, `BETTER_AUTH_SECRET` and `SMTP_URL`. Add `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` to enable Google sign-in. With External Secrets Operator, the ExternalSecret keeps it in sync. Without it:

```bash
kubectl -n ekagram create secret generic ekagram-api-secrets \
  --from-literal=DATABASE_URL='postgres://…' \
  --from-literal=BETTER_AUTH_SECRET="$(openssl rand -base64 32)" \
  --from-literal=SMTP_URL='smtps://resend:<key>@smtp.resend.com:465'
```

Then delete `externalsecret.yaml` from your copy of the base, or drop it in the overlay with a `$patch: delete` patch (as `overlays/kind` does).

## Deploying

Migrations run before the new version takes traffic. They must also be compatible with the version still serving during the rollout (add first, remove in a later release), just as on the managed platform.

```bash
overlay=deploy/k8s/overlays/prod   # or staging
ns=ekagram                         # ekagram-staging for staging
kubectl kustomize "$overlay" > release.yaml

# 1. Migrate with the new image. Jobs are immutable, so the previous release's Job goes first.
kubectl -n "$ns" delete job ekagram-api-migrate --ignore-not-found
kubectl apply -f release.yaml -l app.kubernetes.io/component=migrate
kubectl -n "$ns" wait --for=condition=complete job/ekagram-api-migrate --timeout=10m

# 2. Roll out everything else.
kubectl apply -f release.yaml
kubectl -n "$ns" rollout status deployment/ekagram-api --timeout=5m
```

On the very first deploy, the namespace and Secret must exist before step 1. Either run `kubectl apply -f release.yaml` once, or create them by hand.

If the Job fails, read its logs with `kubectl -n "$ns" logs job/ekagram-api-migrate`. The running version keeps serving.

**Rolling back:** set the previous tag and deploy again (step 2 only). Migrations don't roll back; that's why each release must also work on the schema before it.

## Trying it locally (kind)

Needs Docker, [kind](https://kind.sigs.k8s.io) and kubectl.

```bash
kind create cluster --name ekagram
docker build -f apps/api/Dockerfile -t ekagram-api:ci .
scripts/smoke-k8s.sh ekagram-api:ci                # deploys overlays/kind and checks it
kubectl -n ekagram port-forward service/ekagram-api 8080:80   # then http://localhost:8080/healthz
kind delete cluster --name ekagram
```

`scripts/validate-k8s.sh` runs the same schema checks as CI. It needs [kubeconform](https://github.com/yannh/kubeconform).
