import { describe, expect, it } from 'vitest'
import { readCatalog } from './constants'
import { settingsSchema } from './settings'

const item = {
  id: 'a',
  type: 'sound',
  name: 'Rain',
  category: 'Nature',
  tier: 'free',
  version: 1,
  sortOrder: 0,
  mime: 'audio/mpeg',
  sizeBytes: 10,
  durationMs: 1000,
  checksum: null
}

describe('the catalog in the apps (#156)', () => {
  it('reads only well-formed items from an answer', () => {
    expect(readCatalog({ items: [item, { ...item, type: 'video' }, { ...item, version: '1' }, null] })).toEqual([item])
    expect(readCatalog({})).toBeNull()
    expect(readCatalog(null)).toBeNull()
  })

  it('keeps a catalog choice beside the bundled one in settings', () => {
    expect(settingsSchema.shape.ambientCatalogItem.safeParse(null).success).toBe(true)
    expect(settingsSchema.shape.ambientCatalogItem.safeParse('3f2b9c1e').success).toBe(true)
    expect(settingsSchema.shape.ambientCatalogItem.safeParse('').success).toBe(false)
  })
})
