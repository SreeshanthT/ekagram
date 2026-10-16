import { useEffect, useRef } from 'react'
import type { AmbientRecipe } from '@ekagram/contract/soundscapes'
import { SoundscapePlayer, playSynthChime } from '@ekagram/soundscape'
import type { SynthChimeSound } from '@ekagram/contract/soundscapes'
import { getAudioContext } from './audioContext'

interface SoundscapeControls {
  play: () => void
  stop: () => void
}

/**
 * Plays a synthesized soundscape (#274) from its recipe, on the app's shared AudioContext, like
 * useAmbientLoop plays a file: `play`/`stop`, at `volume`. A new recipe takes over while playing; the
 * engine is let go once it has stopped, so nothing runs while it's silent.
 */
export function useSoundscape(recipe: AmbientRecipe | null, volume: number): SoundscapeControls {
  const playerRef = useRef<SoundscapePlayer | null>(null)
  const recipeRef = useRef(recipe)
  recipeRef.current = recipe
  const player = () => (playerRef.current ??= new SoundscapePlayer(getAudioContext()))

  // A recipe is a new one when what it holds is (the catalog is read afresh every few minutes).
  const key = recipe ? JSON.stringify(recipe) : null
  useEffect(() => {
    const p = playerRef.current
    if (!p) return
    if (recipe) p.load(recipe)
    else p.stop()
    // Keyed by what the recipe holds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  useEffect(() => {
    playerRef.current?.setVolume(volume)
  }, [volume])
  useEffect(
    () => () => {
      playerRef.current?.dispose()
      playerRef.current = null
    },
    []
  )

  return {
    play: () => {
      const r = recipeRef.current
      if (!r) return
      const p = player()
      p.load(r)
      p.setVolume(volume)
      p.play()
    },
    stop: () => playerRef.current?.stop()
  }
}

/** Plays a synthesized end sound (#274) at `volume` (its recipe's own loudness times the chime volume). */
export function playEndSound(sound: SynthChimeSound, gain: number, volume: number): void {
  const ctx = getAudioContext()
  playSynthChime(ctx, ctx.destination, sound, gain * volume)
}
