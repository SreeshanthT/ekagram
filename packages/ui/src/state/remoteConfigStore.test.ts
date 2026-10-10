import { REMOTE_CONFIG_DEFAULTS, type RemoteConfig } from '@ekagram/contract/constants'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configurePlatform, type PlatformApi } from '../platform'
import { REMOTE_CONFIG_POLL_MS, useRemoteConfig } from './remoteConfigStore'

let answer: RemoteConfig | null
let version = '1.2.0'
const remoteConfig = vi.fn(async () => answer)
const aiStatus = vi.fn(async () => ({ ok: true, status: { available: true } }))

beforeEach(() => {
  vi.useFakeTimers()
  answer = { ...REMOTE_CONFIG_DEFAULTS }
  remoteConfig.mockClear()
  version = '1.2.0'
  aiStatus.mockClear()
  configurePlatform({
    app: { info: async () => ({ platform: 'web', version }), remoteConfig },
    ai: { status: aiStatus }
  } as unknown as PlatformApi)
  useRemoteConfig.setState({ config: REMOTE_CONFIG_DEFAULTS, app: null, updateRequired: false })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('remote config in the apps (#159)', () => {
  it('reads it at once and every 5 minutes, so a change arrives within that', async () => {
    const stop = useRemoteConfig.getState().start()
    await vi.advanceTimersByTimeAsync(0)
    expect(remoteConfig).toHaveBeenCalledTimes(1)

    answer = { ...REMOTE_CONFIG_DEFAULTS, 'ai.enabled': false }
    await vi.advanceTimersByTimeAsync(REMOTE_CONFIG_POLL_MS)
    expect(remoteConfig).toHaveBeenCalledTimes(2)
    expect(useRemoteConfig.getState().config['ai.enabled']).toBe(false)
    stop()
    await vi.advanceTimersByTimeAsync(REMOTE_CONFIG_POLL_MS * 3)
    expect(remoteConfig).toHaveBeenCalledTimes(2)
  })

  it('asks for an update when this app is older than the minimum for its platform', async () => {
    answer = { ...REMOTE_CONFIG_DEFAULTS, 'client.minVersion.web': '1.10.0', 'client.minVersion.desktop': '9.0.0' }
    const stop = useRemoteConfig.getState().start()
    await vi.advanceTimersByTimeAsync(0)
    expect(useRemoteConfig.getState().updateRequired).toBe(true)

    answer = { ...REMOTE_CONFIG_DEFAULTS, 'client.minVersion.web': '1.2.0' }
    await vi.advanceTimersByTimeAsync(REMOTE_CONFIG_POLL_MS)
    expect(useRemoteConfig.getState().updateRequired).toBe(false)
    stop()
  })

  it('never asks an unversioned build (local development) to update', async () => {
    version = '0.0.0'
    answer = { ...REMOTE_CONFIG_DEFAULTS, 'client.minVersion.web': '9.0.0' }
    const stop = useRemoteConfig.getState().start()
    await vi.advanceTimersByTimeAsync(0)
    expect(useRemoteConfig.getState().updateRequired).toBe(false)
    stop()
  })

  it('reads the AI status again when the kill switch changes, so AI is shown or hidden at once', async () => {
    const stop = useRemoteConfig.getState().start()
    await vi.advanceTimersByTimeAsync(0)
    const before = aiStatus.mock.calls.length
    answer = { ...REMOTE_CONFIG_DEFAULTS, 'ai.enabled': false }
    await vi.advanceTimersByTimeAsync(REMOTE_CONFIG_POLL_MS)
    expect(aiStatus.mock.calls.length).toBe(before + 1)
    // No change, no extra read.
    await vi.advanceTimersByTimeAsync(REMOTE_CONFIG_POLL_MS)
    expect(aiStatus.mock.calls.length).toBe(before + 1)
    stop()
  })

  it('keeps what it had when the server can’t be reached', async () => {
    answer = { ...REMOTE_CONFIG_DEFAULTS, 'ai.enabled': false }
    const stop = useRemoteConfig.getState().start()
    await vi.advanceTimersByTimeAsync(0)
    answer = null
    await vi.advanceTimersByTimeAsync(REMOTE_CONFIG_POLL_MS)
    expect(useRemoteConfig.getState().config['ai.enabled']).toBe(false)
    stop()
  })
})
