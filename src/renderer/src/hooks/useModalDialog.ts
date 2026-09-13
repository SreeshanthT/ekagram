import { useEffect, useRef, type RefObject } from 'react'

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * Standard modal dialog behavior for the panel element the returned ref is attached to: traps Tab/
 * Shift+Tab so focus cycles within the dialog instead of escaping to the page behind it, closes on
 * Escape, focuses the first focusable element on open (unless something already grabbed focus, e.g.
 * an autoFocus input), and returns focus to whatever triggered the dialog once it unmounts.
 */
export function useModalDialog<T extends HTMLElement>(onClose: () => void): RefObject<T | null> {
  const panelRef = useRef<T>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  // Captured during render (before this dialog's own DOM exists) rather than in an effect: an
  // effect runs after React has already applied any autoFocus inside the dialog itself, which
  // would otherwise get captured here instead of the element that was actually focused before
  // the dialog opened.
  const previouslyFocusedRef = useRef<HTMLElement | null>(document.activeElement as HTMLElement | null)

  useEffect(() => {
    const previouslyFocused = previouslyFocusedRef.current
    const panel = panelRef.current
    if (panel && !panel.contains(document.activeElement)) {
      const first = panel.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)
      ;(first ?? panel).focus()
    }

    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        // A nested popup (e.g. an open Select/combobox dropdown inside this dialog) gets first
        // claim on Escape - closing just the popup, not the whole dialog underneath it. Standard
        // widgets expose this via aria-expanded on whatever currently has focus, so let the event
        // continue to that element's own handler instead of intercepting it here. A second Escape,
        // once the popup has closed and aria-expanded is gone, closes the dialog as normal.
        const activeElement = document.activeElement
        if (activeElement instanceof HTMLElement && activeElement.getAttribute('aria-expanded') === 'true') {
          return
        }
        e.stopPropagation()
        onCloseRef.current()
        return
      }
      if (e.key !== 'Tab' || !panel) return
      const focusables = panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
      if (focusables.length === 0) return
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true)
      previouslyFocused?.focus?.()
    }
  }, [])

  return panelRef
}
