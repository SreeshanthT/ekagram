import { useEffect, useState } from 'react'
import { useSettingsStore } from './state/settingsStore'
import { QuickCapture } from './components/capture/QuickCapture'
import './styles/capture.css'

/**
 * The desktop's capture window (#139): opened by the global shortcut or the tray, over whatever else
 * is on screen, even with Ekagram minimized. It closes once the thought is saved, or on Escape.
 */
export function CaptureApp() {
  const kind = useSettingsStore((s) => s.settings.quickCaptureKind)
  const [ready, setReady] = useState(false)

  // The kind chosen in Settings decides which is picked at first; if settings can't be read, the
  // default kind will do.
  useEffect(() => {
    void useSettingsStore
      .getState()
      .load()
      .finally(() => setReady(true))
  }, [])

  if (!ready) return null
  return (
    <div className="capture-window">
      <QuickCapture defaultKind={kind} onDone={() => window.close()} />
    </div>
  )
}
