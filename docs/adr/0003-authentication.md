# 0003. Self-hosted authentication with Better Auth

- Status: Accepted
- Date: 2026-09-25

## Context

Remote mode needs accounts on web (cookie sessions), desktop and Android (bearer tokens), plus an `admin` role. Managed providers charge per monthly active user, and native apps would need their SDKs.

## Decision

Use **Better Auth**, running inside `apps/api` and storing its data in our Postgres. It covers:

- email/password, with email verification and password reset
- Google OAuth: system-browser flow on desktop, Credential Manager on Android
- the bearer-token plugin for native clients, and HTTP-only cookies for web and admin
- session listing and revocation (the device list)
- a `role` field (`user` | `admin`), enforced by the API

## Consequences

- No per-user vendor cost, and user data stays in our database.
- We own the security of the auth flows: rate limiting, secure token storage on clients, and a security review before launch.
- Account deletion (GDPR) and data export are features we have to build.
