# syntax=docker/dockerfile:1.7
# Production image for @ekagram/api (the default, last stage). Build from the repository root:
#   docker build -f apps/api/Dockerfile -t ekagram-api .
# The `dev` target runs the API from source with hot reload, for `npm run stack:up`:
#   docker build -f apps/api/Dockerfile --target dev -t ekagram-api-dev .
ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-alpine AS base
WORKDIR /app

# Workspace manifests only, so the install layers stay cached until dependencies change. Every
# workspace's package.json must be present for `npm ci` to accept the lockfile, but only the API's
# dependency tree is installed.
FROM base AS manifests
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/desktop/package.json apps/desktop/
COPY packages/contract/package.json packages/contract/
COPY packages/core/package.json packages/core/
COPY packages/ui/package.json packages/ui/
COPY packages/soundscape/package.json packages/soundscape/

# The API's full dependency tree, dev dependencies included: for building, and for the dev target.
FROM manifests AS deps
RUN npm ci --workspace=@ekagram/api --ignore-scripts --no-audit --no-fund

FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/contract packages/contract
COPY packages/core packages/core
COPY apps/api apps/api
RUN npm run build --workspace=@ekagram/api

FROM manifests AS prod-deps
# --omit=optional as well: packages flagged devOptional in the shared lockfile (e.g. typescript, an
# optional peer of the UI's i18next) survive --omit=dev alone. The API's runtime tree has no
# optional dependencies, so nothing it needs is dropped.
RUN npm ci --workspace=@ekagram/api --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund \
  && mkdir -p apps/api/node_modules \
  && npm cache clean --force

# Development: the source runs with `tsx watch` (pretty logs, restarts on change). compose.dev.yml
# syncs edits into the container, so the source is owned by the unprivileged user it runs as.
# Dependencies were installed for Linux above; the host's node_modules is never used.
FROM deps AS dev
# ffmpeg and ffprobe check and prepare catalog uploads (#155).
RUN apk add --no-cache ffmpeg
ENV NODE_ENV=development     PATH=/app/node_modules/.bin:/app/apps/api/node_modules/.bin:$PATH
COPY --chown=node:node tsconfig.base.json ./
COPY --chown=node:node packages/contract packages/contract
COPY --chown=node:node packages/core packages/core
COPY --chown=node:node apps/api apps/api
USER node
WORKDIR /app/apps/api
EXPOSE 3000
CMD ["tsx", "watch", "src/server.ts"]

FROM node:${NODE_VERSION}-alpine AS runtime
ENV NODE_ENV=production \
    PORT=3000
# The server needs only `node`: remove the package managers so they are not available to anything
# running in production. (They live in the base layers, so this does not shrink the download.)
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg
# ffmpeg and ffprobe check and prepare catalog uploads (#155).
RUN apk add --no-cache ffmpeg
# Same layout as the monorepo so module resolution finds hoisted and workspace-local packages alike.
WORKDIR /app/apps/api
COPY --from=prod-deps --chown=node:node /app/node_modules /app/node_modules
COPY --from=prod-deps --chown=node:node /app/apps/api/node_modules ./node_modules
COPY --from=build --chown=node:node /app/apps/api/dist ./dist
# SQL migrations, applied by `node dist/migrate.js` (the release command) before a new version serves.
COPY --chown=node:node apps/api/drizzle ./drizzle
COPY --chown=node:node apps/api/package.json ./package.json
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
# Node runs as PID 1 and handles SIGTERM itself (graceful shutdown in src/server.ts).
CMD ["node", "dist/server.js"]
