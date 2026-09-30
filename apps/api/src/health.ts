import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'

/** A dependency that must be reachable before the API should receive traffic (e.g. the database). */
export interface ReadinessCheck {
  name: string
  check: () => Promise<void>
}

const CHECK_TIMEOUT_MS = 2000

async function runCheck({ check }: ReadinessCheck): Promise<'ok' | 'fail'> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), CHECK_TIMEOUT_MS)
  })
  try {
    await Promise.race([check(), timeout])
    return 'ok'
  } catch {
    return 'fail'
  } finally {
    clearTimeout(timer)
  }
}

const readinessSchema = z.object({
  status: z.enum(['ok', 'unavailable']),
  checks: z.record(z.string(), z.enum(['ok', 'fail']))
})

/**
 * `/healthz` - liveness: the process is up and serving. Never touches dependencies, so a database
 * outage doesn't get healthy instances restarted.
 * `/readyz` - readiness: every registered dependency answers within 2s; 503 otherwise.
 */
export const healthRoutes: FastifyPluginAsyncZod<{ readinessChecks: ReadinessCheck[] }> = async (
  app,
  { readinessChecks }
) => {
  app.get(
    '/healthz',
    {
      schema: { response: { 200: z.object({ status: z.literal('ok') }) } },
      logLevel: 'warn',
      // Polled by the platform and touches nothing, so it isn't rate limited. /readyz (which reaches
      // the database) keeps the default budget, far above any health checker's rate.
      config: { rateLimitBudget: false }
    },
    async () => ({ status: 'ok' as const })
  )

  app.get(
    '/readyz',
    { schema: { response: { 200: readinessSchema, 503: readinessSchema } }, logLevel: 'warn' },
    async (_request, reply) => {
      const results = await Promise.all(readinessChecks.map(async (c) => [c.name, await runCheck(c)] as const))
      const checks = Object.fromEntries(results)
      const ready = results.every(([, result]) => result === 'ok')
      return reply.status(ready ? 200 : 503).send({ status: ready ? 'ok' : 'unavailable', checks })
    }
  )
}
