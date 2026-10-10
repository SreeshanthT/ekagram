import {
  REMOTE_CONFIG_DEFAULTS,
  REMOTE_CONFIG_KEYS,
  remoteConfigValueSchema,
  type RemoteConfig,
  type RemoteConfigKey
} from '@ekagram/contract'
import type { Db } from '../db/client'
import { remoteConfig } from '../db/schema'

/** How long an instance trusts its copy (the AI routes read it on every request). Admins' changes reach
 *  clients within this plus their own 5-minute cache. */
const CACHE_MS = 15_000

export interface RemoteConfigService {
  /** Every key's value: what's stored, or the default. */
  values(): Promise<RemoteConfig>
  /** Forget the cached copy (after a change on this instance). */
  invalidate(): void
}

/**
 * Remote config (#159), read through a short cache. A stored value that's no longer valid for its key
 * (a key changed kind, an old row) falls back to the default rather than reaching clients.
 */
export function createRemoteConfigService(db: Db, now = () => Date.now()): RemoteConfigService {
  let cached: { at: number; values: RemoteConfig } | null = null
  let loading: Promise<RemoteConfig> | null = null

  const load = async (): Promise<RemoteConfig> => {
    const rows = await db.select().from(remoteConfig)
    const values: Record<string, unknown> = { ...REMOTE_CONFIG_DEFAULTS }
    for (const row of rows) {
      if (!(REMOTE_CONFIG_KEYS as string[]).includes(row.key)) continue
      const parsed = remoteConfigValueSchema(row.key as RemoteConfigKey).safeParse(row.value)
      if (parsed.success) values[row.key] = parsed.data
    }
    return values as RemoteConfig
  }

  return {
    async values() {
      if (cached && now() - cached.at < CACHE_MS) return cached.values
      loading ??= load()
        .then((values) => {
          cached = { at: now(), values }
          return values
        })
        .finally(() => {
          loading = null
        })
      return loading
    },
    invalidate() {
      cached = null
    }
  }
}
