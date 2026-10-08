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

## Amendment (2026-10-08): provider-neutral

The gateway isn't tied to the Claude API.

- **Providers:**
  - one OpenAI-compatible adapter serves Ollama (local), Groq, Google Gemini, OpenRouter and Cerebras
  - Claude goes through Anthropic's SDK
  - `AI_PROVIDER` picks the provider, and `AI_FALLBACK` lists providers to try in turn on rate limits or outages
- **Development** defaults to **Ollama** on the developer's machine: free, private, no key.
- **Production** must name its provider. It starts on a **free hosted tier** (Groq suggested, with Gemini and OpenRouter as fallbacks) until AI spend is justified; Claude is a configuration change away.
- **Structured outputs** don't rely on provider features. The answer is asked for as JSON (schema-enforced where the provider supports it), validated with zod, and asked for once more with the problem if it doesn't fit.
- **Privacy:** before a free tier serves real users, its terms on using prompts for training must be checked, and the consent text (#151) must say where content goes. Google's free Gemini tier, for one, may use prompts to improve its products.
- **Cost:** `ai_usage` records the provider and model of every request, and cost is 0 where the tier is free.
