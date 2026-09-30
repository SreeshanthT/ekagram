import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { SyncMutation } from '@ekagram/contract'
import { buildApp } from './app'
import { createAuth } from './auth/auth'
import { ConfigError, loadConfig } from './config'
import { createDatabase } from './db/client'
import { createMemoryMailer } from './mail/mailer'
import { createSignedInUser } from './test/factories'

// A load baseline for /sync (ADR 0004): simulated devices push batches of task edits and pull, over
// real HTTP against a real Postgres, for a fixed time. Rate limits are lifted: they'd measure the
// limiter, not sync. Run against the local stack (npm run infra:up, then db:migrate):
//   npm run load:sync -w @ekagram/api            (LOAD_USERS, LOAD_DEVICES, LOAD_SECONDS, LOAD_BATCH)
// It creates throwaway users; never point it at a database you care about.

const USERS = Number(process.env.LOAD_USERS ?? 20)
const DEVICES_PER_USER = Number(process.env.LOAD_DEVICES ?? 2)
const SECONDS = Number(process.env.LOAD_SECONDS ?? 20)
const BATCH = Number(process.env.LOAD_BATCH ?? 50)
const RECORDS_PER_USER = 200

function percentile(sorted: number[], p: number) {
  return sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]
}

async function main() {
  const config = loadConfig({ NODE_ENV: 'development', LOG_LEVEL: 'warn', ...process.env })
  if (config.env === 'production') throw new Error('Refusing to load-test with NODE_ENV=production')
  const database = createDatabase(config.databaseUrl, { max: 20 })
  const unlimited = { max: 1_000_000_000, windowMs: 60_000 }
  const app = await buildApp({
    config: { ...config, logLevel: 'warn' },
    db: database.db,
    auth: createAuth({ config, db: database.db, mailer: createMemoryMailer() }),
    rateLimits: { auth: unlimited, read: unlimited, write: unlimited }
  })
  await app.listen({ host: '127.0.0.1', port: 0 })
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`

  const latencies = { push: [] as number[], pull: [] as number[] }
  let mutations = 0
  let changes = 0
  let errors = 0
  const deadline = Date.now() + SECONDS * 1000

  async function device(headers: Record<string, string>, ids: string[]) {
    let cursor = '0'
    let clock = Date.now() - 60 * 60 * 1000
    while (Date.now() < deadline) {
      const batch: SyncMutation[] = Array.from({ length: BATCH }, () => {
        const id = ids[Math.floor(Math.random() * ids.length)]
        const updatedAt = new Date((clock += 1)).toISOString()
        return {
          mutationId: randomUUID(),
          op: 'upsert',
          entity: 'task',
          data: {
            id,
            title: `Load ${updatedAt}`,
            dueDate: '2026-01-14',
            completed: false,
            createdAt: updatedAt,
            completedAt: null,
            estimatedPomodoros: 2,
            completedPomodoros: 0,
            priority: false,
            subtasks: [],
            recurrence: null,
            projectId: null,
            tags: ['load'],
            order: 0,
            updatedAt
          }
        }
      })
      let started = performance.now()
      const pushed = await fetch(`${url}/sync/push`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ mutations: batch })
      })
      latencies.push.push(performance.now() - started)
      if (pushed.ok) mutations += batch.length
      else errors++
      await pushed.arrayBuffer()

      for (let more = true; more && Date.now() < deadline;) {
        started = performance.now()
        const res = await fetch(`${url}/sync/pull?since=${cursor}&limit=500`, { headers })
        latencies.pull.push(performance.now() - started)
        if (!res.ok) {
          errors++
          break
        }
        const page = (await res.json()) as { changes: unknown[]; cursor: string; hasMore: boolean }
        changes += page.changes.length
        cursor = page.cursor
        more = page.hasMore
      }
    }
  }

  const users = await Promise.all(Array.from({ length: USERS }, () => createSignedInUser(database.db)))
  console.log(
    `Load: ${USERS} users x ${DEVICES_PER_USER} devices, ${BATCH}-mutation pushes over ${RECORDS_PER_USER} records each, ${SECONDS}s`
  )
  await Promise.all(
    users.flatMap((user) => {
      const ids = Array.from({ length: RECORDS_PER_USER }, () => randomUUID())
      return Array.from({ length: DEVICES_PER_USER }, () => device(user.headers, ids))
    })
  )

  for (const [name, values] of Object.entries(latencies)) {
    const sorted = [...values].sort((a, b) => a - b)
    console.log(
      `${name.padEnd(4)}  ${String(values.length).padStart(6)} requests  ${(values.length / SECONDS).toFixed(1).padStart(7)}/s` +
        `  p50 ${percentile(sorted, 50).toFixed(1)} ms  p95 ${percentile(sorted, 95).toFixed(1)} ms  p99 ${percentile(sorted, 99).toFixed(1)} ms`
    )
  }
  console.log(
    `mutations applied ${(mutations / SECONDS).toFixed(0)}/s, changes pulled ${(changes / SECONDS).toFixed(0)}/s, errors ${errors}`
  )

  await app.close()
  await database.close()
}

main().catch((err) => {
  console.error(err instanceof ConfigError ? err.message : err)
  process.exit(1)
})
