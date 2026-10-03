import { useEffect, useRef } from 'react'
import { FocusApp } from '@ekagram/ui'
import { focusView, useFocusViewOpen } from '../local/focusView'

/**
 * The focus view over the app while it's open (#127): the same screen the desktop opens as a window.
 * A modal: the app behind it is inert (no focus, no clicks), Escape closes it even where full screen
 * was refused, and focus goes back where it was.
 */
export function FocusOverlay() {
  const open = useFocusViewOpen()
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const app = ref.current?.parentElement?.querySelector(':scope > .app-shell')
    app?.setAttribute('inert', '')
    ref.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') void focusView.close()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      app?.removeAttribute('inert')
      returnTo?.focus()
    }
  }, [open])

  return open ? (
    <div ref={ref} className="web-focus" role="dialog" aria-modal="true" tabIndex={-1}>
      <FocusApp />
    </div>
  ) : null
}
