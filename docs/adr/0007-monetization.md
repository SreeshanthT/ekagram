# 0007. Razorpay + Google Play Billing + ads

- Status: Accepted
- Date: 2026-09-25

## Context

The product has a free tier (local mode, and a limited remote mode) and a Pro subscription. Payments on web and desktop go through **Razorpay**. Play policy requires Google Play Billing for digital subscriptions sold inside an Android app. Issue #5 found that AdSense is not permitted inside a packaged Electron app.

## Decision

- **Entitlements:** one `entitlements` table is the source of truth. Pro bought on any platform unlocks every platform.
- **Razorpay (web and desktop):**
  - Subscriptions API with monthly and yearly Pro Plans. The server creates the subscription, and the client opens Checkout (checkout.js on web, the hosted link in the system browser on desktop).
  - The client verifies the payment signature for an instant unlock. HMAC-verified webhooks (`X-Razorpay-Signature`) are the source of truth: `subscription.activated`, `.charged`, `.pending`, `.halted`, `.cancelled`, `.completed`. A `webhook_events` table makes them idempotent.
  - Our own "Manage subscription" screen shows status and the next charge, and cancels at the end of the cycle, because Razorpay has no hosted customer portal.
  - Test mode runs on staging. INR comes first; international cards need Razorpay's international payments activated.
- **Google Play Billing (Android):** the server verifies purchases and handles Real-Time Developer Notifications through Pub/Sub.
- **Ads:** shown only to Free and local-mode users, and **never during an active session**, all behind a remote feature flag.
  - Web: AdSense with a CMP consent banner.
  - Android: AdMob with UMP.
  - Desktop: a house/sponsor banner.

## Consequences

- Two payment providers are reconciled into one entitlement model, and admin shows both.
- Razorpay requires business KYC and activation before going live.
- Free-tier limits are enforced by the server, and remote config can change them without a release.
