import type { CatalogEntry, CatalogFileResult } from '@ekagram/contract/constants'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { configurePlatform, type PlatformApi } from '../platform'
import { trimEdges } from '../hooks/useAmbientLoop'
import { useCatalogStore, usable } from './catalogStore'

const entry = (id: string, over: Partial<CatalogEntry> = {}): CatalogEntry => ({
  id,
  type: 'sound',
  name: id,
  category: 'Nature',
  tier: 'free',
  version: 1,
  sortOrder: 0,
  mime: 'audio/mpeg',
  sizeBytes: 3,
  durationMs: 1000,
  checksum: null,
  image: null,
  hasPreview: false,
  recipe: null,
  ...over
})

let listed: CatalogEntry[] | null
let result: CatalogFileResult
const list = vi.fn(async () => listed)
const file = vi.fn(async () => result)

beforeEach(() => {
  listed = [entry('rain')]
  result = { ok: true, data: new Uint8Array([1, 2, 3]).buffer, mime: 'audio/mpeg' }
  list.mockClear()
  file.mockClear()
  configurePlatform({ catalog: { list, file } } as unknown as PlatformApi)
  useCatalogStore.setState({ items: [] })
})

describe('the catalog in the apps (#156)', () => {
  it('lists what the platform has, and keeps it when the platform has nothing', async () => {
    await useCatalogStore.getState().refresh()
    expect(useCatalogStore.getState().items.map((i) => i.id)).toEqual(['rain'])
    listed = null
    await useCatalogStore.getState().refresh()
    expect(useCatalogStore.getState().items.map((i) => i.id)).toEqual(['rain'])
  })

  it('turns a file into a URL once per version', async () => {
    const item = entry('waves')
    const first = await useCatalogStore.getState().urlFor(item)
    expect(first).toMatch(/^blob:/)
    expect(await useCatalogStore.getState().urlFor(item)).toBe(first)
    expect(file).toHaveBeenCalledTimes(1)
    const next = await useCatalogStore.getState().urlFor(entry('waves', { version: 2 }))
    expect(next).not.toBe(first)
  })

  it('tries again later when a file can’t be had, and reads the catalog again when it’s out of date', async () => {
    result = { ok: false, reason: 'offline' }
    expect(await useCatalogStore.getState().urlFor(entry('bells'))).toBeNull()
    result = { ok: true, data: new Uint8Array([1]).buffer, mime: 'audio/mpeg' }
    expect(await useCatalogStore.getState().urlFor(entry('bells'))).toMatch(/^blob:/)

    result = { ok: false, reason: 'stale' }
    list.mockClear()
    expect(await useCatalogStore.getState().urlFor(entry('gone'))).toBeNull()
    expect(list).toHaveBeenCalledTimes(1)
    // Not again at once.
    await useCatalogStore.getState().urlFor(entry('gone-too'))
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('counts each read of the catalog, so files that couldn’t be had are tried again', async () => {
    const before = useCatalogStore.getState().attempt
    await useCatalogStore.getState().refresh()
    expect(useCatalogStore.getState().attempt).toBe(before + 1)
  })

  it('lets a Pro item be used only with the Pro catalog', () => {
    expect(usable(entry('a'), false)).toBe(true)
    expect(usable(entry('b', { tier: 'pro' }), false)).toBe(false)
    expect(usable(entry('b', { tier: 'pro' }), true)).toBe(true)
  })
})

describe('trimming a loop’s silent edges (#156)', () => {
  // An AudioBuffer stand-in (no Web Audio here).
  const buffer = (samples: number[], sampleRate = 100) => ({
    sampleRate,
    length: samples.length,
    numberOfChannels: 1,
    getChannelData: () => Float32Array.from(samples),
    copyToChannel(this: { data?: Float32Array }, data: Float32Array) {
      this.data = Float32Array.from(data)
    }
  })
  const ctx = {
    createBuffer: (_channels: number, length: number, sampleRate: number) => ({
      ...buffer(new Array(length).fill(0), sampleRate),
      data: undefined as Float32Array | undefined
    })
  }

  it('drops near-silence an encoder left at the start and end, up to 100 ms', () => {
    const source = buffer([0, 0, 0, 0.5, 0.4, 0.3, 0.2, 0.1, 0.5, 0.4, 0.3, 0.2, 0.3, 0.4, 0.5, 0.6, 0.2, 0, 0, 0])
    const trimmed = trimEdges(ctx as never, source as never) as unknown as { length: number; data: Float32Array }
    expect(trimmed.length).toBe(14)
    expect(trimmed.data[0]).toBeCloseTo(0.5)
  })

  it('leaves a buffer with sound right to its edges as it is', () => {
    const source = buffer(new Array(40).fill(0.3))
    expect(trimEdges(ctx as never, source as never)).toBe(source)
  })
})
