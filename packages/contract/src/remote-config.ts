import { z } from 'zod'
import { REMOTE_CONFIG, VERSION_PATTERN, type RemoteConfigKey } from './constants'

/** What a remote config key accepts (#159): a flag takes a boolean, a version "major.minor.patch". */
export function remoteConfigValueSchema(key: RemoteConfigKey) {
  return REMOTE_CONFIG[key].kind === 'flag' ? z.boolean() : z.string().regex(VERSION_PATTERN, 'a version like 1.4.0')
}

export const remoteConfigKeySchema = z.enum(Object.keys(REMOTE_CONFIG) as [RemoteConfigKey, ...RemoteConfigKey[]])

/** GET /config: every key's current value. */
export const remoteConfigSchema = z.object(
  Object.fromEntries(
    (Object.keys(REMOTE_CONFIG) as RemoteConfigKey[]).map((key) => [key, remoteConfigValueSchema(key)])
  ) as { [K in RemoteConfigKey]: ReturnType<typeof remoteConfigValueSchema> }
)
