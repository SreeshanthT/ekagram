import { useEffect, useState, type KeyboardEvent } from 'react'

interface UseListboxNavigationOptions {
  isOpen: boolean
  itemCount: number
  onClose: () => void
}

/**
 * Arrow-key/Home/End navigation state for a listbox popup: moves a clamped (non-wrapping) active
 * index, resets to -1 whenever the listbox closes, and closes on Escape. Doesn't handle
 * Enter/Space - those confirm the active option differently depending on whether the trigger is a
 * button (Space should confirm) or an editable input (Space should type), so callers wire that up
 * themselves around this.
 */
export function useListboxNavigation({ isOpen, itemCount, onClose }: UseListboxNavigationOptions) {
  const [activeIndex, setActiveIndex] = useState(-1)

  useEffect(() => {
    if (!isOpen) setActiveIndex(-1)
  }, [isOpen])

  const handleKeyDown = (e: KeyboardEvent): void => {
    if (!isOpen || itemCount === 0) return
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        setActiveIndex((i) => Math.min(itemCount - 1, i + 1))
        break
      case 'ArrowUp':
        e.preventDefault()
        setActiveIndex((i) => Math.max(0, i - 1))
        break
      case 'Home':
        e.preventDefault()
        setActiveIndex(0)
        break
      case 'End':
        e.preventDefault()
        setActiveIndex(itemCount - 1)
        break
      case 'Escape':
        e.preventDefault()
        onClose()
        break
    }
  }

  return { activeIndex, setActiveIndex, handleKeyDown }
}
