# 0009. Content catalog and admin dashboard

- Status: Accepted
- Date: 2026-09-25

## Context

Ambient sounds, chimes and timer backgrounds are currently bundled into the app. The team wants to publish new ones without a release, manage users and subscriptions, and control features remotely.

## Decision

- **Catalog:** sounds, chimes and timer themes are served by a `/catalog` API.
  - Files live in **Cloudflare R2** behind a CDN. Metadata lives in Postgres: name, category, free or Pro, published flag, version, sort order.
  - Clients cache assets for offline use (desktop on disk, web in Cache Storage, Android in app storage) and keep the current bundled defaults as a fallback.
- **Uploads:** presigned URLs. The server validates type, size and duration, and a pg-boss job normalizes audio loudness.
- **Admin dashboard:** `apps/admin`, a separate SPA on the `admin.` subdomain. The API enforces the `admin` role and requires re-authentication for sensitive actions. It provides:
  - content management
  - user management: suspend, force sign-out, complimentary Pro, GDPR delete
  - a subscription and revenue overview (Razorpay + Play) with webhook inspection
  - remote config and feature flags: ads, limits, AI kill switch, minimum client version
  - announcements
  - an **audit log** of every admin action
  - analytics: DAU/MAU, focus minutes, conversions, AI cost

## Consequences

- New content ships without releasing any app.
- Admin is a high-value target, so it is isolated, fully audited, and included in the pre-launch security review.

## Amendment (2026-10-16): synthesized soundscapes (#274)

- The catalog also holds items that have **no file**: `soundscape` (an ambient preset of one of the
  synthesis engines: nature, ocean, fire, café, noise, binaural, meditation, clocks) and `synth-chime`
  (a synthesized end sound). Each one is a **recipe** (JSON: the engine, the preset, every layer's
  level, and drift). The apps synthesize it live with `@ekagram/soundscape`.
- The engines, their layers and their default presets live in `@ekagram/contract/soundscapes`. The API
  checks every recipe against them, and the dashboard's Reset goes back to them. A unique index keeps
  one item per preset and per end sound.
- Admins tune recipes globally on the dashboard's Soundscapes page. A changed recipe bumps the item's
  `version`. Tier, publishing, the audit log and the step-up work as they do for other items.
- **Pro trust model:** the recipe ships in the public `GET /catalog`, and Pro is enforced by the apps
  (`catalog.pro`), as their pickers already do. A recipe is a few numbers for an engine that runs on the
  client anyway, so a server gate wouldn't protect anything that it doesn't already ship.
- Older apps don't see these items: `readCatalog` drops types it doesn't know. Android ignores them
  until it has a port of the engine.
