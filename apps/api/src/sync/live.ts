import { SYNC_LIVE_HEARTBEAT_MS } from '@ekagram/contract/constants'
import type { FastifyBaseLogger } from 'fastify'
import pg from 'pg'

// Real-time sync (#245). Postgres tells every API replica which account changed (pg_notify from the
// sync-version trigger, drizzle/0016_sync_notify.sql); the hub passes that on to the account's open
// streams (GET /sync/events) as a bare "changed", and each device then syncs as usual. Notices carry
// no data. One listener connection per replica, however many streams: a stream never holds a
// database connection.

/** How the listening connection shows in pg_stat_activity. */
export const LISTENER_APPLICATION_NAME = 'ekagram-sync-listener'

/** The Postgres channels written by the triggers. */
export const SYNC_CHANNEL = 'ekagram_sync'
export const SESSION_END_CHANNEL = 'ekagram_session_end'

/** One device's open stream, as the hub sees it. */
export interface LiveStream {
  userId: string
  sessionId: string
  /** Something changed for this account. */
  changed(): void
  /** Close it; with `reconnectInMs`, first asking the device to come back after that long. */
  end(reconnectInMs?: number): void
}

export interface SyncHub {
  /** Adds an open stream; returns its removal. */
  add(stream: LiveStream): () => void
  /** The account's data changed: tell its streams, except the session that made the change. */
  changed(userId: string, originSession?: string): void
  /** Notices may have been missed (the listener reconnected): every stream should sync, spread over
   *  `spreadMs` so a replica's devices don't all pull in the same moment. */
  changedEverywhere(spreadMs: number): void
  /** The session ended (signed out): its stream closes. */
  endSession(sessionId: string): void
  /** Closes every stream, asking each device to reconnect after a jittered delay (shutdown). */
  closeAll(reconnectInMs: () => number): void
  size(): number
}

export function createSyncHub({ random = Math.random }: { random?: () => number } = {}): SyncHub {
  const byUser = new Map<string, Set<LiveStream>>()
  const bySession = new Map<string, Set<LiveStream>>()
  const index = (map: Map<string, Set<LiveStream>>, key: string, stream: LiveStream) => {
    let set = map.get(key)
    if (!set) map.set(key, (set = new Set()))
    set.add(stream)
  }
  const unindex = (map: Map<string, Set<LiveStream>>, key: string, stream: LiveStream) => {
    const set = map.get(key)
    set?.delete(stream)
    if (set?.size === 0) map.delete(key)
  }
  let count = 0
  return {
    add(stream) {
      index(byUser, stream.userId, stream)
      index(bySession, stream.sessionId, stream)
      count++
      let removed = false
      return () => {
        if (removed) return
        removed = true
        unindex(byUser, stream.userId, stream)
        unindex(bySession, stream.sessionId, stream)
        count--
      }
    },
    changed(userId, originSession) {
      for (const stream of byUser.get(userId) ?? []) if (stream.sessionId !== originSession) stream.changed()
    },
    changedEverywhere(spreadMs) {
      for (const streams of byUser.values()) {
        for (const stream of streams) setTimeout(() => stream.changed(), Math.round(random() * spreadMs)).unref?.()
      }
    },
    endSession(sessionId) {
      for (const stream of [...(bySession.get(sessionId) ?? [])]) stream.end()
    },
    closeAll(reconnectInMs) {
      for (const streams of [...byUser.values()]) for (const stream of [...streams]) stream.end(reconnectInMs())
    },
    size: () => count
  }
}

export interface SyncListener {
  /** Connects and listens; resolves once listening (or after the first failure, retrying in the background). */
  start(): Promise<void>
  close(): Promise<void>
}

/**
 * The replica's one listening connection, outside the pool. A dropped connection is reopened with
 * jittered backoff; once it's back, every stream is told to sync, as notices may have been missed.
 */
export function createSyncListener({
  databaseUrl,
  hub,
  log,
  random = Math.random,
  healthCheckMs = 30_000,
  catchUpSpreadMs = LIVE_DEFAULTS.reconnectSpreadMs
}: {
  databaseUrl: string
  hub: SyncHub
  log: FastifyBaseLogger
  random?: () => number
  /** How often the idle connection is checked (a dropped one may never say so). */
  healthCheckMs?: number
  /** After reconnecting, every stream is told to sync, spread over this long. */
  catchUpSpreadMs?: number
}): SyncListener {
  let client: pg.Client | null = null
  let closed = false
  let failures = 0
  let connectedBefore = false
  let retry: ReturnType<typeof setTimeout> | null = null
  let connecting = false

  // A LISTEN connection is idle: a NAT or a failover can drop it without an error ever arriving. A
  // query now and then (and TCP keepalive) finds out, and reconnects.
  const health = setInterval(() => {
    const current = client
    if (!current) return
    let timer: ReturnType<typeof setTimeout> | undefined
    void Promise.race([
      current.query('SELECT 1'),
      new Promise((_, reject) => (timer = setTimeout(() => reject(new Error('Health check timed out')), 10_000)))
    ])
      .catch((err) => {
        log.warn({ err }, 'Sync listener connection stopped answering')
        reconnect(current)
      })
      .finally(() => clearTimeout(timer))
  }, healthCheckMs)
  health.unref?.()

  const connect = async () => {
    if (connecting || closed) return
    connecting = true
    const next = new pg.Client({
      connectionString: databaseUrl,
      keepAlive: true,
      application_name: LISTENER_APPLICATION_NAME
    })
    next.on('notification', ({ channel, payload }) => {
      if (!payload) return
      if (channel === SYNC_CHANNEL) {
        const space = payload.indexOf(' ')
        const userId = space < 0 ? payload : payload.slice(0, space)
        const origin = space < 0 ? '' : payload.slice(space + 1)
        hub.changed(userId, origin || undefined)
      } else if (channel === SESSION_END_CHANNEL) hub.endSession(payload)
    })
    next.on('error', (err) => {
      log.warn({ err }, 'Sync listener connection failed')
      reconnect(next)
    })
    next.on('end', () => reconnect(next))
    try {
      await next.connect()
      await next.query(`LISTEN ${SYNC_CHANNEL}`)
      await next.query(`LISTEN ${SESSION_END_CHANNEL}`)
    } catch (err) {
      log.warn({ err }, 'Sync listener could not connect')
      connecting = false
      reconnect(next)
      return
    }
    connecting = false
    if (closed) {
      await next.end().catch(() => {})
      return
    }
    client = next
    failures = 0
    if (connectedBefore) hub.changedEverywhere(catchUpSpreadMs)
    connectedBefore = true
  }

  const reconnect = (from: pg.Client) => {
    if (closed || retry || connecting || (client && client !== from)) return
    client = null
    // A finished connection says nothing more: a late error or end from it must not start another
    // connect alongside the retry (it'd leak a connection and double every notice).
    from.removeAllListeners()
    from.on('error', () => {})
    void from.end().catch(() => {})
    failures++
    // 0.5 s doubling to 30 s, with jitter: replicas that lost the database at once don't all return at once.
    const delay = Math.min(30_000, 500 * 2 ** (failures - 1)) * (0.5 + random() / 2)
    retry = setTimeout(() => {
      retry = null
      void connect()
    }, delay)
  }

  return {
    start: connect,
    async close() {
      closed = true
      clearInterval(health)
      if (retry) clearTimeout(retry)
      const current = client
      client = null
      await current?.end().catch(() => {})
    }
  }
}

export interface LiveStreamOptions {
  heartbeatMs?: number
  /** Longest a stream stays open before the device is asked to reconnect (30 min), ± jitter (5 min). */
  maxLifetimeMs?: number
  lifetimeJitterMs?: number
  /** At most one "changed" per this long, per stream (300 ms): a burst of commits is one notice. */
  coalesceMs?: number
  /** Largest wait a device is asked to make before reconnecting (30 s): a replica's devices spread
   *  their reconnects over this long. Each connect checks the session and device place, about 120
   *  per second for one instance in the load check (load-live.ts), so a replica's ~1,000 streams need
   *  this much room. */
  reconnectSpreadMs?: number
  random?: () => number
}

export const LIVE_DEFAULTS = {
  heartbeatMs: SYNC_LIVE_HEARTBEAT_MS,
  maxLifetimeMs: 30 * 60_000,
  lifetimeJitterMs: 5 * 60_000,
  coalesceMs: 300,
  reconnectSpreadMs: 30_000
}

/**
 * Writes one device's stream: `ready` at once, `changed` (coalesced), a comment every heartbeat so
 * proxies keep it open, and `reconnect` (with a jittered delay) before the server closes it - at its
 * maximum lifetime, when its session expires, or at shutdown. A closed session ends it outright.
 */
export function openLiveStream(
  out: { write(chunk: string): unknown; end(): unknown; readonly writableEnded: boolean },
  {
    userId,
    sessionId,
    sessionExpiresAt,
    options = {},
    onDispose
  }: {
    userId: string
    sessionId: string
    sessionExpiresAt: Date
    options?: LiveStreamOptions
    /** Called once, however the stream ends. */
    onDispose?: () => void
  }
): LiveStream & { dispose(): void } {
  const o = { ...LIVE_DEFAULTS, ...options }
  const random = options.random ?? Math.random
  const write = (chunk: string) => {
    if (!out.writableEnded) out.write(chunk)
  }
  let cooling: ReturnType<typeof setTimeout> | null = null
  let owed = false
  let ended = false
  let disposed = false
  const send = () => write('event: changed\ndata: {}\n\n')

  const heartbeat = setInterval(() => write(': ping\n\n'), o.heartbeatMs)
  const lifetime = o.maxLifetimeMs + (random() * 2 - 1) * o.lifetimeJitterMs
  const untilExpiry = sessionExpiresAt.getTime() - Date.now()
  const spread = () => Math.round(random() * o.reconnectSpreadMs)
  const closing = setTimeout(() => stream.end(spread()), Math.max(0, Math.min(lifetime, untilExpiry)))

  const stream = {
    userId,
    sessionId,
    changed() {
      if (ended) return
      if (cooling) {
        owed = true
        return
      }
      send()
      const cool = () => {
        cooling = setTimeout(() => {
          cooling = null
          if (owed && !ended) {
            owed = false
            send()
            cool()
          }
        }, o.coalesceMs)
      }
      cool()
    },
    end(reconnectInMs?: number) {
      if (ended) return
      if (reconnectInMs !== undefined) write(`event: reconnect\ndata: ${JSON.stringify({ inMs: reconnectInMs })}\n\n`)
      stream.dispose()
      if (!out.writableEnded) out.end()
    },
    dispose() {
      if (disposed) return
      disposed = true
      ended = true
      clearInterval(heartbeat)
      clearTimeout(closing)
      if (cooling) clearTimeout(cooling)
      onDispose?.()
    }
  }
  write('event: ready\ndata: {}\n\n')
  return stream
}
