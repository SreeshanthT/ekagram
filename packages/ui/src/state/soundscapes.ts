import type { CatalogEntry } from '@ekagram/contract/constants'
import { isRecipe, type AmbientRecipe, type ChimeRecipe } from '@ekagram/contract/soundscapes'

/** A soundscape item's recipe (#274), if this app can play it (a newer recipe format it can't). */
export function ambientRecipeOf(item: CatalogEntry | undefined): AmbientRecipe | null {
  const r: unknown = item?.type === 'soundscape' ? item.recipe : null
  return isRecipe(r) && r.kind === 'ambient' ? r : null
}

/** A synthesized end sound's recipe, the same way. */
export function chimeRecipeOf(item: CatalogEntry | undefined): ChimeRecipe | null {
  const r: unknown = item?.type === 'synth-chime' ? item.recipe : null
  return isRecipe(r) && r.kind === 'chime' ? r : null
}

/** How long someone without Pro may listen to a Pro soundscape before choosing. */
export const PRO_PREVIEW_MS = 30_000
