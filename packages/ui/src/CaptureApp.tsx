import { useEffect, useState } from 'react'
import { platform } from './platform'
import { useSettingsStore } from './state/settingsStore'
import { QuickCapture } from './components/capture/QuickCapture'
import './styles/capture.css'

/**
 * The desktop's capture window (#139): opened by the global shortcut or the tray, over whatever else
 * is on screen, even with Ekagram minimized. It's done once the thought is saved, or on Escape; the
 * window is then hidden and reused, starting afresh each time it's opened again.
 */
export function CaptureApp() {
  const kind = useSettingsStore((s) => s.settings.quickCaptureKind)
  const [ready, setReady] = useState(false)
  /** A new box for each capture: no text or choice left over from the last one. */
  const [session, setSession] = useState(0)

  // The kind chosen in Settings decides which is picked at first; if settings can't be read, the
  // default kind will do. Read again for every capture, as it may have changed meanwhile.
  useEffect(() => {
    const start = () => {
      // A clean box at once; again only if the setting turns out to have changed.
      setSession((n) => n + 1)
      const before = useSettingsStore.getState().settings.quickCaptureKind
      void useSettingsStore
        .getState()
        .load()
        .finally(() => {
          setReady(true)
          if (useSettingsStore.getState().settings.quickCaptureKind !== before) setSession((n) => n + 1)
        })
    }
    start()
    return platform.windows.onCaptureOpened?.(start)
  }, [])

  if (!ready) return null
  return (
    <div className="capture-window">
      <QuickCapture key={session} defaultKind={kind} onDone={() => window.close()} />
    </div>
  )
}
