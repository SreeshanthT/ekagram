# 0002. Node.js + TypeScript backend

- Status: Accepted
- Date: 2026-09-25

## Context

The existing codebase is TypeScript with zod validation. The backend has to serve REST for four clients, handle webhooks (Razorpay, Google Play), run background jobs, and stream AI responses.

## Decision

- **Server:** Fastify with `fastify-type-provider-zod`, reusing the zod schemas from `packages/contract` for request and response validation and for OpenAPI generation.
- **Data:** PostgreSQL 16 through **Drizzle ORM**, with drizzle-kit SQL migrations.
- **Jobs:** **pg-boss**, a Postgres-backed queue, so there's no Redis to run.
- **Logging and email:** pino for structured logs, Resend for transactional email.
- **Tests:** Vitest plus Testcontainers (a real Postgres) for integration tests.

## Consequences

- One language and one set of validation rules from the database to the UI.
- The OpenAPI spec is generated, not hand-written, so Android's client stays in step with the API.
- Postgres is the only piece of stateful infrastructure (R2 aside), which keeps both hosting and self-hosting simple.
- A dedicated queue (e.g. Redis/BullMQ) can replace pg-boss later if job volume demands it.
