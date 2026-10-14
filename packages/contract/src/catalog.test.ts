import { describe, expect, it } from 'vitest'
import { chosenCatalogItem, readCatalog } from './constants'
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
  checksum: null,
  image: { version: 2, checksum: 'abc' },
  hasPreview: true
}

describe('the catalog in the apps (#156)', () => {
  it('reads only well-formed items from an answer', () => {
    expect(readCatalog({ items: [item, { ...item, type: 'video' }, { ...item, version: '1' }, null] })).toEqual([item])
    expect(readCatalog({})).toBeNull()
    expect(readCatalog(null)).toBeNull()
  })

  it('reads a catalog saved before sounds had pictures and previews', () => {
    const older = Object.fromEntries(Object.entries(item).filter(([k]) => k !== 'image' && k !== 'hasPreview'))
    expect(readCatalog({ items: [older] })).toEqual([{ ...older, image: null, hasPreview: false }])
    expect(readCatalog({ items: [{ ...item, image: { version: '2' } }] })).toEqual([{ ...item, image: null }])
  })

  it('keeps a catalog choice beside the bundled one in settings', () => {
    const schema = settingsSchema.shape.ambientCatalogItem
    expect(schema.safeParse(null).success).toBe(true)
    expect(schema.safeParse({ id: '3f2b9c1e', over: 'rain' }).success).toBe(true)
    expect(schema.safeParse('3f2b9c1e').success).toBe(false)
    expect(schema.safeParse({ id: '', over: 'rain' }).success).toBe(false)
  })

  it('gives way to a bundled choice made since, by an app that doesn’t know the catalog', () => {
    const choice = { id: 'brook', over: 'rain' }
    expect(chosenCatalogItem(choice, 'rain')).toBe('brook')
    // Another (older) app picked white noise afterwards: that's the latest choice.
    expect(chosenCatalogItem(choice, 'white-noise')).toBeNull()
    expect(chosenCatalogItem(null, 'rain')).toBeNull()
  })
})
