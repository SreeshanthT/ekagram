import { create } from 'zustand'
import type { Settings, SoundChoice } from '@ekagram/contract'
import { chosenCatalogItem, type CatalogEntry } from '@ekagram/contract/constants'
import { usable } from './catalogStore'
import { ambientRecipeOf } from './soundscapes'

/** A catalog item in a picker (#156): its value, so it can't be mistaken for a bundled one. */
export const CATALOG_PREFIX = 'catalog:'

/** The bundled ambient sounds, in the order pickers list them (before the catalog's). */
export const BUNDLED_AMBIENT: readonly SoundChoice[] = ['none', 'tick', 'rain', 'white-noise']

/** A catalog item that can be the ambient sound: a sound's file, or a soundscape this app can play (#274). */
export const isAmbientItem = (item: CatalogEntry) => item.type === 'sound' || ambientRecipeOf(item) !== null

/** The catalog item a picker value names, or null for a bundled sound. */
export const catalogIdOf = (value: string): string | null =>
  value.startsWith(CATALOG_PREFIX) ? value.slice(CATALOG_PREFIX.length) : null

/**
 * The ambient sound a picker shows as chosen: what plays. A catalog sound chosen over the bundled one
 * set now, listed, and usable here (free, or Pro with the Pro catalog); otherwise the bundled one.
 */
export function ambientValue(
  settings: Pick<Settings, 'ambientSound' | 'ambientCatalogItem'>,
  catalog: CatalogEntry[],
  proCatalog: boolean
): string {
  const id = chosenCatalogItem(settings.ambientCatalogItem, settings.ambientSound)
  const item = id ? catalog.find((i) => i.id === id && isAmbientItem(i)) : undefined
  return item && usable(item, proCatalog) ? `${CATALOG_PREFIX}${item.id}` : settings.ambientSound
}

/** The settings that choose a picker value. A catalog sound keeps a bundled one beside it to stand in
 *  (offline before its file was kept, in older apps): the one set now, or rain instead of none. */
export function ambientPatch(
  value: string,
  settings: Pick<Settings, 'ambientSound'>
): Pick<Settings, 'ambientSound' | 'ambientCatalogItem'> {
  const id = catalogIdOf(value)
  if (!id) return { ambientSound: value as SoundChoice, ambientCatalogItem: null }
  const over = settings.ambientSound === 'none' ? 'rain' : settings.ambientSound
  return { ambientSound: over, ambientCatalogItem: { id, over } }
}

/** While a sound picker is open, it plays its own previews: the timer's ambient sound waits. */
export const useAmbientPreview = create<{ open: boolean; setOpen: (open: boolean) => void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open })
}))
