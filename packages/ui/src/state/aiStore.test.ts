import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiStatus } from '@ekagram/contract'
import { configurePlatform, type PlatformApi } from '../platform'
import { useAiStore } from './aiStore'

let status: AiStatus
const giveConsent = vi.fn(async () => {
  status = { ...status, consented: true }
  return { ok: true as const }
})

beforeEach(() => {
  status = {
    available: true,
    provider: 'groq',
    model: 'm',
    fallbacks: [],
    processors: [{ id: 'groq', name: 'Groq', hosted: true }],
    consented: false,
    quota: { plan: 'free', used: 0, limit: 20 }
  }
  giveConsent.mockClear()
  useAiStore.setState({ status: null, failure: null, asking: null, saving: false })
  configurePlatform({
    ai: {
      status: async () => ({ ok: true, status }),
      giveConsent,
      withdrawConsent: async () => {
        status = { ...status, consented: false }
        return { ok: true }
      }
    }
  } as unknown as PlatformApi)
})

describe('AI consent in the app', () => {
  it('asks once, and goes ahead only when the person agrees', async () => {
    const first = useAiStore.getState().ensureConsent()
    const second = useAiStore.getState().ensureConsent()
    await vi.waitFor(() => expect(useAiStore.getState().asking).not.toBeNull())
    await useAiStore.getState().answer(true)
    expect(await first).toBe(true)
    expect(await second).toBe(true)
    expect(giveConsent).toHaveBeenCalledOnce()
    expect(useAiStore.getState().status?.consented).toBe(true)
    // Agreed: no question next time.
    expect(await useAiStore.getState().ensureConsent()).toBe(true)
    expect(useAiStore.getState().asking).toBeNull()
  })

  it('doesn’t go ahead when the person declines, or AI isn’t available', async () => {
    const asked = useAiStore.getState().ensureConsent()
    await vi.waitFor(() => expect(useAiStore.getState().asking).not.toBeNull())
    await useAiStore.getState().answer(false)
    expect(await asked).toBe(false)
    expect(giveConsent).not.toHaveBeenCalled()

    status = { ...status, available: false }
    useAiStore.setState({ status: null })
    expect(await useAiStore.getState().ensureConsent()).toBe(false)
  })

  it('keeps asking when the answer can’t be saved, and can’t be dismissed while saving', async () => {
    let finish: (ok: boolean) => void = () => {}
    giveConsent.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = (ok) => resolve(ok ? { ok: true as const } : ({ ok: false, reason: 'unavailable' } as never))
        })
    )
    const asked = useAiStore.getState().ensureConsent()
    await vi.waitFor(() => expect(useAiStore.getState().asking).not.toBeNull())
    const saving = useAiStore.getState().answer(true)
    expect(useAiStore.getState().saving).toBe(true)
    // Declining meanwhile changes nothing.
    await useAiStore.getState().answer(false)
    // Someone else asks while it saves: they get the same answer.
    const later = useAiStore.getState().ensureConsent()
    finish(false)
    await saving
    expect(useAiStore.getState().saving).toBe(false)
    expect(useAiStore.getState().asking).not.toBeNull()
    expect(giveConsent).toHaveBeenCalledWith(['groq'])

    await useAiStore.getState().answer(true)
    expect(await asked).toBe(true)
    expect(await later).toBe(true)
    expect(useAiStore.getState().asking).toBeNull()
  })

  it('keeps what it last knew while offline, and forgets it otherwise', async () => {
    await useAiStore.getState().load()
    const known = useAiStore.getState().status
    configurePlatform({ ai: { status: async () => ({ ok: false, reason: 'offline' }) } } as unknown as PlatformApi)
    expect(await useAiStore.getState().load()).toBeNull()
    expect(useAiStore.getState()).toMatchObject({ status: known, failure: 'offline' })
    configurePlatform({
      ai: { status: async () => ({ ok: false, reason: 'session_expired' }) }
    } as unknown as PlatformApi)
    await useAiStore.getState().load()
    expect(useAiStore.getState()).toMatchObject({ status: null, failure: 'session_expired' })
  })

  it('counts a request against the month’s quota without asking the server again', async () => {
    await useAiStore.getState().load()
    const used = () => useAiStore.getState().status?.quota.used
    const done = { provider: 'groq', model: 'm', usage: { inputTokens: 1, outputTokens: 1 } }
    useAiStore.getState().counted({ ok: true, text: 'Hi', value: null, done })
    expect(used()).toBe(1)
    useAiStore.getState().counted({ ok: false, reason: 'ai_failed', partial: '' })
    expect(used()).toBe(1)
    useAiStore.getState().counted({ ok: false, reason: 'cancelled', partial: 'Hal' })
    expect(used()).toBe(2)
    useAiStore.getState().counted({ ok: false, reason: 'limit_reached', partial: '' })
    expect(used()).toBe(20)
  })

  it('turns off again', async () => {
    status = { ...status, consented: true }
    await useAiStore.getState().load()
    expect(await useAiStore.getState().withdraw()).toBe(true)
    expect(useAiStore.getState().status?.consented).toBe(false)
  })
})
