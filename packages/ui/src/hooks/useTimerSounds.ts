import { useEffect, useRef } from 'react'
import { useTimerStore } from '../state/timerStore'
import { useSettingsStore } from '../state/settingsStore'
import { AMBIENT_SOUND_URLS, CHIME_SOUND_URLS } from '../assets/sounds'
import { useSound } from './useSound'
import { useAmbientLoop } from './useAmbientLoop'
import { playEndSound, useSoundscape } from './useSoundscape'
import { chosenCatalogItem } from '@ekagram/contract/constants'
import { useCatalogFile, useCatalogStore, useProCatalog, usable } from '../state/catalogStore'
import { useAmbientPreview } from '../state/ambientChoice'
import { ambientRecipeOf, chimeRecipeOf } from '../state/soundscapes'

/** The chosen catalog item, if it's listed and usable here. */
function useChosenItem(id: string | null) {
  const proCatalog = useProCatalog()
  const item = useCatalogStore((s) => (id ? s.items.find((i) => i.id === id) : undefined))
  return item && usable(item, proCatalog) ? item : undefined
}

/** Wires the running timer's phase transitions to ambient + chime playback per the current settings. */
export function useTimerSounds(): void {
  const status = useTimerStore((s) => s.state.status)
  const phase = useTimerStore((s) => s.state.phase)
  const lastSessionEvent = useTimerStore((s) => s.lastSessionEvent)
  const settings = useSettingsStore((s) => s.settings)
  // The sound picker is open, playing its previews: the ambient sound waits until it closes.
  const picking = useAmbientPreview((s) => s.open)

  const ambientId = chosenCatalogItem(settings.ambientCatalogItem, settings.ambientSound)
  const chimeId = chosenCatalogItem(settings.chimeCatalogItem, settings.chimeSound)
  // A synthesized soundscape (#274) chosen plays from its recipe; nothing to download.
  const scape = ambientRecipeOf(useChosenItem(ambientId))
  const synthChime = chimeRecipeOf(useChosenItem(chimeId))

  // A catalog sound chosen (#156) plays once its file is ready; until then, or if it can't be had, the
  // bundled choice beside it does.
  const catalogAmbient = useCatalogFile(ambientId, 'sound')
  const catalogChime = useCatalogFile(chimeId, 'chime')
  const ambientUrl = scape
    ? null
    : (catalogAmbient ?? (settings.ambientSound === 'none' ? null : AMBIENT_SOUND_URLS[settings.ambientSound]))
  // Catalog sounds are MP3: their encoder padding is trimmed so the loop has no gap (bundled loops are
  // left exactly as made).
  const ambient = useAmbientLoop(ambientUrl, { volume: settings.ambientVolume, trimEdges: !!catalogAmbient })
  const soundscape = useSoundscape(scape, settings.ambientVolume)
  const chime = useSound(catalogChime ?? CHIME_SOUND_URLS[settings.chimeSound], { volume: settings.chimeVolume })

  const on = status === 'running' && phase === 'work' && !picking
  useEffect(() => {
    if (on && ambientUrl) ambient.play()
    else ambient.stop()
    if (on && scape) soundscape.play()
    else soundscape.stop()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, ambientUrl, !!scape])

  const lastEventRef = useRef(lastSessionEvent)
  useEffect(() => {
    if (lastSessionEvent && lastSessionEvent !== lastEventRef.current) {
      if (synthChime) playEndSound(synthChime.sound, synthChime.gain, settings.chimeVolume)
      else chime.play()
      lastEventRef.current = lastSessionEvent
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastSessionEvent])
}
