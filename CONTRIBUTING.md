# Contributing to Ekagram

Thanks for your interest in improving Ekagram! This is an npm-workspaces + [Turborepo](https://turborepo.com/) monorepo; today it holds the Electron + React + TypeScript desktop app, with web, admin, API and shared packages to follow (see [the architecture](docs/architecture/README.md)).

## Getting set up

```bash
npm install
npm run dev
```

Run commands from the repo root. `npm run dev` starts electron-vite in watch mode and launches the desktop app with hot reload.

## Before opening a PR

Run the same checks CI runs (Turborepo runs each across every workspace and caches unchanged ones):

```bash
npm run lint
npm run format:check
npm run typecheck
npm test
npm run build
```

`npm run lint:fix` and `npm run format` will auto-fix most issues.

## Project layout

- `apps/desktop` — the Electron desktop app:
  - `src/main` — Electron main process: windows, the timer engine, SQLite persistence, IPC handlers.
  - `src/preload` — the context-bridge API exposed to the renderer.
  - `src/renderer` — the window entry points and `electronAdapter`, which implements `PlatformApi` over the preload bridge.
- `apps/api` — the backend (Fastify). `npm run infra:up` starts its local services in Docker and `npm run dev:api` runs it; see its [README](apps/api/README.md).
- `deploy/` — Docker images and the local development stack ([deploy/docker](deploy/docker/README.md)).
- `packages/api-client` — `@ekagram/api-client`, the typed HTTP client for the API, generated from `apps/api/openapi.json`. After changing an API route, run `npm run openapi -w @ekagram/api && npm run generate -w @ekagram/api-client` (CI fails otherwise).
- `packages/contract` — `@ekagram/contract`, the shared zod schemas and types every app and the API use. Change a data shape or limit here, never locally; see its [README](packages/contract/README.md).
- `packages/core` — `@ekagram/core`, pure platform-independent logic: the timer state machine, date bucketing, recurrence and stats. No I/O, and time is always injectable. Its [golden fixtures](packages/core/fixtures/README.md) define behaviour for every platform.
- `packages/ui` — `@ekagram/ui`, the React UI shared by desktop and web: screens, Zustand stores, hooks, i18n and sounds/backgrounds. It reaches the platform only through `PlatformApi` (registered by each app with `configurePlatform`), and hides desktop-only controls based on `platform.capabilities`.
- `branding/` — logo sources shared by every app; `npm run build:icons -w apps/desktop` regenerates the desktop icons from it.

Add a dependency to the workspace that uses it, e.g. `npm install <pkg> -w apps/desktop`; only repo-wide tooling (Prettier, Turborepo) belongs in the root `package.json`.

## Guidelines

- Keep PRs focused — one feature or fix per PR is easier to review than a bundle of unrelated changes.
- Match the existing code style — ESLint and Prettier are configured and enforced in CI, and `npm run lint:fix`/`npm run format` will handle most of it for you.
- Add or update tests next to the code you change. Pure logic belongs in `packages/core`; if you change its behaviour on purpose, regenerate the fixtures with `npm run fixtures:update -w @ekagram/core` and commit the JSON diff.
- Use the PR template's test plan checklist to describe how you verified your change.

## Reporting bugs / requesting features

Open an issue using the appropriate template — it'll prompt you for the details that make triage faster.
