import { describe, expect, it } from 'vitest'
import type { CatalogEntry } from '@ekagram/contract/constants'
import { ambientPatch, ambientValue, catalogIdOf } from './ambientChoice'

const sound = (id: string, tier: 'free' | 'pro' = 'free'): CatalogEntry => ({
  id,
  type: 'sound',
  name: id,
  category: 'Nature',
  tier,
  version: 1,
  sortOrder: 0,
  mime: 'audio/mpeg',
  sizeBytes: 3,
  durationMs: 60_000,
  checksum: null,
  image: null,
  hasPreview: true,
  recipe: null
})

describe('the ambient sound a picker shows and saves', () => {
  it('shows a bundled sound as itself', () => {
    expect(ambientValue({ ambientSound: 'rain', ambientCatalogItem: null }, [], false)).toBe('rain')
    expect(ambientValue({ ambientSound: 'none', ambientCatalogItem: null }, [], false)).toBe('none')
  })

  it('shows a catalog sound while it’s listed and usable, else the bundled one beside it', () => {
    const chosen = { ambientSound: 'rain' as const, ambientCatalogItem: { id: 'stream', over: 'rain' } }
    expect(ambientValue(chosen, [sound('stream')], false)).toBe('catalog:stream')
    // Not listed (yet, or any more).
    expect(ambientValue(chosen, [], false)).toBe('rain')
    // Pro's, without Pro: the bundled sound is what plays.
    expect(ambientValue(chosen, [sound('stream', 'pro')], false)).toBe('rain')
    expect(ambientValue(chosen, [sound('stream', 'pro')], true)).toBe('catalog:stream')
    // Changed since by an app that doesn't know the catalog: the bundled choice stands.
    expect(ambientValue({ ...chosen, ambientSound: 'tick' }, [sound('stream')], false)).toBe('tick')
  })

  it('saves a bundled sound alone, and a catalog sound with a bundled one to stand in', () => {
    expect(ambientPatch('white-noise', { ambientSound: 'rain' })).toEqual({
      ambientSound: 'white-noise',
      ambientCatalogItem: null
    })
    expect(ambientPatch('catalog:stream', { ambientSound: 'tick' })).toEqual({
      ambientSound: 'tick',
      ambientCatalogItem: { id: 'stream', over: 'tick' }
    })
    // Never "none" beside it: offline, something still plays.
    expect(ambientPatch('catalog:stream', { ambientSound: 'none' })).toEqual({
      ambientSound: 'rain',
      ambientCatalogItem: { id: 'stream', over: 'rain' }
    })
  })

  it('reads a catalog id from a picker value', () => {
    expect(catalogIdOf('catalog:abc')).toBe('abc')
    expect(catalogIdOf('rain')).toBeNull()
  })
})
