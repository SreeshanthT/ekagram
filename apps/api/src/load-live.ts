import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { sql } from 'drizzle-orm'
import { buildApp } from './app'
import { createAuth } from './auth/auth'
import { ConfigError, loadConfig } from './config'
import { createDatabase } from './db/client'
import { createMemoryMailer } from './mail/mailer'
import { createSyncHub, createSyncListener } from './sync/live'
import { createSession, createSignedInUser } from './test/factories'

// A load check for real-time sync (#245): every simulated device holds a live stream open, then a
// sample of users change something on one device and the time until their other device hears of it
// is measured. Reports notice latency, memory and the database connections in use. Rate limits are
// lifted. Run against a throwaway database (it creates users):
//   npm run load:live -w @ekagram/api            (LOAD_USERS, LOAD_DEVICES, LOAD_SAMPLES)

const USERS = Number(process.env.LOAD_USERS ?? 1000)
const DEVICES_PER_USER = Number(process.env.LOAD_DEVICES ?? 2)
const SAMPLES = Number(process.env.LOAD_SAMPLES ?? 200)

function percentile(sorted: number[], p: number) {
  return sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]
}

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(0)} MB`

async function main() {
  const config = loadConfig({ NODE_ENV: 'development', LOG_LEVEL: 'warn', ...process.env })
  if (config.env === 'production') throw new Error('Refusing to load-test with NODE_ENV=production')
  const database = createDatabase(config.databaseUrl, { max: 20 })
  const unlimited = { max: 1_000_000_000, windowMs: 60_000 }
  const hub = createSyncHub()
  const app = await buildApp({
    config: { ...config, logLevel: 'warn' },
    db: database.db,
    auth: createAuth({ config, db: database.db, mailer: createMemoryMailer() }),
    rateLimits: { auth: unlimited, read: unlimited, write: unlimited },
    live: { hub }
  })
  const listener = createSyncListener({ databaseUrl: config.databaseUrl, hub, log: app.log })
  await listener.start()
  await app.listen({ host: '127.0.0.1', port: 0 })
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`

  console.log(`Live load: ${USERS} users x ${DEVICES_PER_USER} devices, ${SAMPLES} sampled changes`)
  const users = await Promise.all(
    Array.from({ length: USERS }, async () => {
      const first = await createSignedInUser(database.db)
      const others = await Promise.all(
        Array.from({ length: DEVICES_PER_USER - 1 }, () => createSession(database.db, first.id))
      )
      return [first, ...others].map((s) => s.headers)
    })
  )

  global.gc?.()
  const before = process.memoryUsage()
  /** Per user, the time each of its devices last heard "changed". */
  const heard = new Map<number, number[]>()
  const aborts: AbortController[] = []
  let refused = 0
  const opened = performance.now()
  // Opened 100 at a time, as devices spread their connects (jittered) rather than all in one instant;
  // a single burst of thousands only measures the operating system's accept queue.
  const connects = users.flatMap((devices, u) => devices.map((headers, d) => ({ headers, u, d })))
  for (let i = 0; i < connects.length; i += 100) {
    await Promise.all(
      connects.slice(i, i + 100).map(async ({ headers, u, d }) => {
        const abort = new AbortController()
        aborts.push(abort)
        const res = await fetch(`${url}/sync/events`, { headers, signal: abort.signal })
        if (!res.ok || !res.body) {
          refused++
          return
        }
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let ready!: () => void
        const isReady = new Promise<void>((resolve) => (ready = resolve))
        void (async () => {
          try {
            for (;;) {
              const { done, value } = await reader.read()
              if (done) break
              const text = decoder.decode(value, { stream: true })
              if (text.includes('event: ready')) ready()
              if (text.includes('event: changed')) {
                const times = heard.get(u) ?? []
                times[d] = performance.now()
                heard.set(u, times)
              }
            }
          } catch {
            // Closed at the end.
          }
        })()
        await isReady
      })
    )
  }
  console.log(`streams open ${hub.size()} (refused ${refused}) in ${((performance.now() - opened) / 1000).toFixed(1)}s`)
  global.gc?.()
  const open = process.memoryUsage()
  const [{ connections }] = (
    await database.db.execute(
      sql`SELECT count(*)::int AS connections FROM pg_stat_activity WHERE datname = current_database()`
    )
  ).rows as { connections: number }[]

  // Changes from device 0 of a sample of users: how long until device 1 hears of it.
  const latencies: number[] = []
  let missed = 0
  for (let i = 0; i < SAMPLES; i++) {
    const u = Math.floor(Math.random() * USERS)
    heard.delete(u)
    const at = new Date(Date.now() - 1000).toISOString()
    const started = performance.now()
    const res = await fetch(`${url}/sync/push`, {
      method: 'POST',
      headers: { ...users[u][0], 'content-type': 'application/json' },
      body: JSON.stringify({
        mutations: [
          {
            mutationId: randomUUID(),
            op: 'upsert',
            entity: 'project',
            data: { id: randomUUID(), name: 'Load', color: '#4f46e5', createdAt: at, updatedAt: at }
          }
        ]
      })
    })
    await res.arrayBuffer()
    const deadline = started + 5000
    while (!heard.get(u)?.[1] && performance.now() < deadline) await new Promise((r) => setTimeout(r, 2))
    const at1 = heard.get(u)?.[1]
    if (at1) latencies.push(at1 - started)
    else missed++
  }

  const sorted = latencies.sort((a, b) => a - b)
  console.log(
    `notice latency (push sent -> other device heard)  p50 ${percentile(sorted, 50).toFixed(1)} ms  ` +
      `p95 ${percentile(sorted, 95).toFixed(1)} ms  p99 ${percentile(sorted, 99).toFixed(1)} ms  missed ${missed}`
  )
  console.log(
    `memory with streams open (server and simulated clients in one process): rss ${mb(open.rss)} ` +
      `(+${mb(open.rss - before.rss)}), heap ${mb(open.heapUsed)} (+${mb(open.heapUsed - before.heapUsed)})`
  )
  console.log(`database connections in use: ${connections} (pool max 20, plus 1 listener)`)

  for (const abort of aborts) abort.abort()
  await app.close()
  await listener.close()
  await database.close()
}

main().catch((err) => {
  console.error(err instanceof ConfigError ? err.message : err)
  process.exit(1)
})
