import { useEffect, useRef, useState } from 'react'
import { useTimerStore } from '../state/timerStore'
import { useSettingsStore } from '../state/settingsStore'
import { AMBIENT_SOUND_URLS, CHIME_SOUND_URLS } from '../assets/sounds'
import { useSound } from './useSound'
import { useAmbientLoop } from './useAmbientLoop'

/** Wires the running timer's phase transitions to ambient + chime playback per the current settings. */
export function useTimerSounds(): void {
  const status = useTimerStore((s) => s.state.status)
  const phase = useTimerStore((s) => s.state.phase)
  const lastSessionEvent = useTimerStore((s) => s.lastSessionEvent)
  const settings = useSettingsStore((s) => s.settings)

  // Focus mode: swapping which ambient/chime sound plays mid-session would be jarring, so the
  // choice of sound (not its volume, which can still be adjusted live) holds until the session
  // ends or pauses, then picks up whatever was chosen while it was running.
  const [effectiveAmbientSound, setEffectiveAmbientSound] = useState(settings.ambientSound)
  const [effectiveChimeSound, setEffectiveChimeSound] = useState(settings.chimeSound)
  useEffect(() => {
    if (status !== 'running') {
      setEffectiveAmbientSound(settings.ambientSound)
      setEffectiveChimeSound(settings.chimeSound)
    }
  }, [status, settings.ambientSound, settings.chimeSound])

  const ambientUrl = effectiveAmbientSound === 'none' ? null : AMBIENT_SOUND_URLS[effectiveAmbientSound]
  const ambient = useAmbientLoop(ambientUrl, { volume: settings.ambientVolume })
  const chime = useSound(CHIME_SOUND_URLS[effectiveChimeSound], { volume: settings.chimeVolume })

  useEffect(() => {
    if (status === 'running' && phase === 'work' && ambientUrl) ambient.play()
    else ambient.stop()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, phase, ambientUrl])

  const lastEventRef = useRef(lastSessionEvent)
  useEffect(() => {
    if (lastSessionEvent && lastSessionEvent !== lastEventRef.current) {
      chime.play()
      lastEventRef.current = lastSessionEvent
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastSessionEvent])
}
