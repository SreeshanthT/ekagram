import { useSyncExternalStore } from 'react'

// The focus view on the web (#127): the shared FocusApp over the page, in full screen where the
// browser allows it. The desktop opens it as its own window instead.

let open = false
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())

function onFullscreenChange() {
  // Leaving full screen (Esc, the browser's own control) leaves the focus view too.
  if (!document.fullscreenElement && open) {
    open = false
    emit()
  }
}

export const focusView = {
  /** Called from a click (or a timer start), which browsers require for full screen. */
  async open() {
    open = true
    emit()
    document.addEventListener('fullscreenchange', onFullscreenChange)
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen()
    } catch {
      // Full screen refused (an iframe, a phone browser): the view still covers the page.
    }
  },
  async close() {
    open = false
    emit()
    document.removeEventListener('fullscreenchange', onFullscreenChange)
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {})
  },
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }
}

export function useFocusViewOpen(): boolean {
  return useSyncExternalStore(focusView.subscribe, () => open)
}
