# 0008. Server-side AI gateway

- Status: Accepted
- Date: 2026-09-25

## Context

Planned AI features: breaking a task into subtasks with pomodoro estimates, creating and summarizing notes, and an "Ask doubts" chat about a task or note. API keys must never ship in a client, and cost has to be controlled per plan.

## Decision

- All AI requests go through `apps/api`, which calls the **Claude API**. The exact models are chosen when the gateway is built, weighing quality against cost for each feature.
- Responses stream to clients over SSE.
- Prompt templates are versioned in code. Structured outputs (for example, subtasks) are validated with zod before the client applies them, and the user previews and accepts every change.
- An `ai_usage` table meters tokens and cost. Quotas depend on the plan (Free is small, Pro is larger), and remote config holds a kill switch.
- **Privacy:** the user must opt in before any content is sent, there's a clear PII notice, and conversations can be cleared. User content is treated as untrusted input, with prompt-injection defenses.
- AI requires an account (remote mode), because it depends on the server.

## Consequences

- Keys, cost and abuse are controlled centrally, and every client gets the same behaviour.
- AI features don't work offline.
- AI spend becomes a running cost that must be watched in the admin analytics.
