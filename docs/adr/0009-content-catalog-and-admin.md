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
