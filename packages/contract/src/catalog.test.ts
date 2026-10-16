import { describe, expect, it } from 'vitest'
import { catalogItemInputSchema, soundscapeRecipeSchema } from './catalog'
import { RECIPE_MIME, catalogPart, chosenCatalogItem, readCatalog } from './constants'
import {
  SOUNDSCAPES,
  SOUNDSCAPE_ENGINES,
  SYNTH_CHIMES,
  defaultAmbientRecipe,
  defaultChimeRecipe,
  formatLayerValue,
  isRecipe
} from './soundscapes'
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
/** As read: an item with a file has no recipe. */
const read = { ...item, recipe: null }

describe('the catalog in the apps (#156)', () => {
  it('reads only well-formed items from an answer', () => {
    expect(readCatalog({ items: [item, { ...item, type: 'video' }, { ...item, version: '1' }, null] })).toEqual([read])
    expect(readCatalog({})).toBeNull()
    expect(readCatalog(null)).toBeNull()
  })

  it('reads a catalog saved before sounds had pictures and previews', () => {
    const older = Object.fromEntries(Object.entries(item).filter(([k]) => k !== 'image' && k !== 'hasPreview'))
    expect(readCatalog({ items: [older] })).toEqual([{ ...older, image: null, hasPreview: false, recipe: null }])
    expect(readCatalog({ items: [{ ...item, image: { version: '2' } }] })).toEqual([{ ...read, image: null }])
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

describe('synthesized soundscapes (#274)', () => {
  const ambient = defaultAmbientRecipe('nature', 'morning')
  const recipeItem = {
    ...item,
    id: 's',
    type: 'soundscape',
    mime: RECIPE_MIME,
    sizeBytes: 0,
    durationMs: null,
    image: null,
    hasPreview: false,
    recipe: ambient
  }

  it('has a default for every preset that is a valid recipe', () => {
    for (const engine of SOUNDSCAPE_ENGINES) {
      const def = SOUNDSCAPES[engine]
      expect(def.presets.some((p) => p.key === def.def)).toBe(true)
      for (const p of def.presets) {
        const recipe = defaultAmbientRecipe(engine, p.key)
        expect(isRecipe(recipe)).toBe(true)
        expect(soundscapeRecipeSchema.safeParse(recipe).success).toBe(true)
      }
    }
    for (const c of SYNTH_CHIMES) expect(isRecipe(defaultChimeRecipe(c.id))).toBe(true)
  })

  it('refuses a mix that isn’t exactly the engine’s layers', () => {
    const missing = Object.fromEntries(Object.entries(ambient.mix).filter(([k]) => k !== 'birds'))
    for (const mix of [missing, { ...ambient.mix, gulls: 0.2 }, { ...ambient.mix, birds: 1.5 }]) {
      expect(soundscapeRecipeSchema.safeParse({ ...ambient, mix }).success).toBe(false)
      expect(isRecipe({ ...ambient, mix })).toBe(false)
    }
    expect(soundscapeRecipeSchema.safeParse({ ...ambient, preset: 'calm' }).success).toBe(false)
    expect(isRecipe({ ...ambient, v: 2 })).toBe(false)
    expect(isRecipe({ kind: 'chime', v: 1, sound: 'kazoo', gain: 0.5 })).toBe(false)
  })

  it('asks for a recipe on a synthesized item, and only there', () => {
    const base = { name: 'Forest morning', category: 'Nature', tier: 'pro', sortOrder: 0 }
    expect(catalogItemInputSchema.safeParse({ ...base, type: 'soundscape', recipe: ambient }).success).toBe(true)
    expect(catalogItemInputSchema.safeParse({ ...base, type: 'soundscape' }).success).toBe(false)
    expect(catalogItemInputSchema.safeParse({ ...base, type: 'sound', recipe: ambient }).success).toBe(false)
    expect(catalogItemInputSchema.safeParse({ ...base, type: 'sound' }).success).toBe(true)
    expect(catalogItemInputSchema.safeParse({ ...base, type: 'synth-chime', recipe: ambient }).success).toBe(false)
    expect(
      catalogItemInputSchema.safeParse({ ...base, type: 'synth-chime', recipe: defaultChimeRecipe('bowl') }).success
    ).toBe(true)
  })

  it('reads recipe items, and has nothing to download for them', () => {
    expect(readCatalog({ items: [recipeItem, { ...recipeItem, recipe: null }] })).toEqual([recipeItem])
    expect(catalogPart(recipeItem as never, 'file')).toBeNull()
    expect(catalogPart(recipeItem as never, 'preview')).toBeNull()
  })

  it('shows a layer’s value the way the mixer reads it', () => {
    const [tone, , , beat, carrier] = SOUNDSCAPES.binaural.layers
    expect(formatLayerValue(tone!, 0.6)).toBe('60')
    expect(formatLayerValue(beat!, 0.31)).toBe('10.0 Hz')
    expect(formatLayerValue(carrier!, 0.33)).toBe('199 Hz')
    expect(formatLayerValue(SOUNDSCAPES.clocks.layers[6]!, 0.143)).toBe('60 BPM')
  })
})
