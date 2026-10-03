import { FocusApp } from '@ekagram/ui'
import { useFocusViewOpen } from '../local/focusView'

/** The focus view over the app while it's open (#127): the same screen the desktop opens as a window. */
export function FocusOverlay() {
  const open = useFocusViewOpen()
  return open ? (
    <div className="web-focus" role="dialog" aria-modal="true">
      <FocusApp />
    </div>
  ) : null
}
