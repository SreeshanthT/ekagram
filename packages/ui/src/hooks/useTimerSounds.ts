import { useEffect, useRef } from 'react'
import { useTimerStore } from '../state/timerStore'
import { useSettingsStore } from '../state/settingsStore'
import { AMBIENT_SOUND_URLS, CHIME_SOUND_URLS } from '../assets/sounds'
import { useSound } from './useSound'
import { useAmbientLoop } from './useAmbientLoop'
import { chosenCatalogItem } from '@ekagram/contract/constants'
import { useCatalogFile } from '../state/catalogStore'
import { useAmbientPreview } from '../state/ambientChoice'

/** Wires the running timer's phase transitions to ambient + chime playback per the current settings. */
export function useTimerSounds(): void {
  const status = useTimerStore((s) => s.state.status)
  const phase = useTimerStore((s) => s.state.phase)
  const lastSessionEvent = useTimerStore((s) => s.lastSessionEvent)
  const settings = useSettingsStore((s) => s.settings)
  // The sound picker is open, playing its previews: the ambient sound waits until it closes.
  const picking = useAmbientPreview((s) => s.open)

  // A catalog sound chosen (#156) plays once its file is ready; until then, or if it can't be had, the
  // bundled choice beside it does.
  const catalogAmbient = useCatalogFile(chosenCatalogItem(settings.ambientCatalogItem, settings.ambientSound), 'sound')
  const catalogChime = useCatalogFile(chosenCatalogItem(settings.chimeCatalogItem, settings.chimeSound), 'chime')
  const ambientUrl =
    catalogAmbient ?? (settings.ambientSound === 'none' ? null : AMBIENT_SOUND_URLS[settings.ambientSound])
  // Catalog sounds are MP3: their encoder padding is trimmed so the loop has no gap (bundled loops are
  // left exactly as made).
  const ambient = useAmbientLoop(ambientUrl, { volume: settings.ambientVolume, trimEdges: !!catalogAmbient })
  const chime = useSound(catalogChime ?? CHIME_SOUND_URLS[settings.chimeSound], { volume: settings.chimeVolume })

  useEffect(() => {
    if (status === 'running' && phase === 'work' && ambientUrl && !picking) ambient.play()
    else ambient.stop()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, phase, ambientUrl, picking])

  const lastEventRef = useRef(lastSessionEvent)
  useEffect(() => {
    if (lastSessionEvent && lastSessionEvent !== lastEventRef.current) {
      chime.play()
      lastEventRef.current = lastSessionEvent
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastSessionEvent])
}
