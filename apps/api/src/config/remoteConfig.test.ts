import { REMOTE_CONFIG_DEFAULTS } from '@ekagram/contract'
import { describe, expect, it, vi } from 'vitest'
import type { Db } from '../db/client'
import { createRemoteConfigService } from './remoteConfig'

/** A database whose remote_config reads answer (or fail) as each test says. */
function fakeDb(answers: (() => Promise<unknown[]>)[]) {
  return { select: () => ({ from: () => answers.shift()!() }) } as unknown as Db
}

describe('the remote config service (#159)', () => {
  it('keeps the last copy when the database can’t be read, rather than failing AI and /config', async () => {
    let clock = 0
    const onError = vi.fn()
    const service = createRemoteConfigService(
      fakeDb([async () => [{ key: 'ai.enabled', value: false }], async () => Promise.reject(new Error('down'))]),
      { now: () => clock, onError }
    )
    expect((await service.values())['ai.enabled']).toBe(false)
    clock += 60_000 // past the cache
    expect((await service.values())['ai.enabled']).toBe(false)
    expect(onError).toHaveBeenCalledOnce()
  })

  it('falls back to the defaults when it has never read it', async () => {
    const service = createRemoteConfigService(fakeDb([async () => Promise.reject(new Error('down'))]), {
      onError: () => {}
    })
    expect(await service.values()).toEqual(REMOTE_CONFIG_DEFAULTS)
  })

  it('ignores a stored value that no longer fits its key, and keys it doesn’t know', async () => {
    const service = createRemoteConfigService(
      fakeDb([
        async () => [
          { key: 'ai.enabled', value: 'yes' },
          { key: 'gone.key', value: true }
        ]
      ])
    )
    expect(await service.values()).toEqual(REMOTE_CONFIG_DEFAULTS)
  })
})
