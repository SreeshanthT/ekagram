# 0001. Monorepo for desktop, web, admin and API

- Status: Accepted
- Date: 2026-09-25

## Context

Ekagram is adding a web client, an admin dashboard and a backend next to the existing Electron app. The renderer already reaches the platform only through `PlatformApi` (`src/renderer/src/adapters/platform.ts`), which was designed so a REST-backed web adapter could reuse the whole UI. The API and every TypeScript client must agree on the same types and validation rules.

## Decision

- Turn this repository (renamed from `Pomodoro` to `ekagram`) into a monorepo using **npm workspaces + Turborepo**:
  - `apps/desktop`, `apps/web`, `apps/admin`, `apps/api`
  - `packages/contract`, `packages/core`, `packages/ui`, `packages/sync-client`
- Keep Android in its own repository (`ekagram-android`), because its toolchain (Gradle) is different. It consumes the OpenAPI spec that `packages/contract` publishes, and the golden fixtures from `packages/core`.

## Consequences

- A change to the contract, the API and the UI can land in a single PR, and type errors surface at build time.
- CI runs only the affected workspaces (Turborepo caching).
- Moving the desktop app under `apps/desktop` is a one-time cost, and the desktop release workflow must be updated.
- Android can't import TS code, so cross-platform parity depends on generated clients and shared fixtures rather than shared source.
