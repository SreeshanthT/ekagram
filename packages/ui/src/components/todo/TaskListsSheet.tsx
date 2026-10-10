import { useEffect } from 'react'
import { useModalDialog } from '../../hooks/useModalDialog'

/** At phone width, where the lists sidebar is hidden (todo.css). */
export const PHONE_QUERY = '(max-width: 700px)'

/**
 * The task lists (search, groups, projects, filters) as a sheet from the bottom, on a phone (#248):
 * a modal, so focus moves in and stays until it closes (Escape, the backdrop, or choosing a list), and
 * then goes back to the title that opened it. It closes too if the window grows past phone width,
 * where the sidebar shows the lists again.
 */
export function TaskListsSheet({
  label,
  onClose,
  children
}: {
  label: string
  onClose: () => void
  children: React.ReactNode
}) {
  const panelRef = useModalDialog<HTMLDivElement>(onClose)

  useEffect(() => {
    const phone = window.matchMedia(PHONE_QUERY)
    const changed = (e: MediaQueryListEvent) => {
      if (!e.matches) onClose()
    }
    phone.addEventListener('change', changed)
    return () => phone.removeEventListener('change', changed)
  }, [onClose])

  return (
    <div className="task-lists-overlay" onClick={onClose}>
      <div
        ref={panelRef}
        className="task-lists-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          // Searching: Enter (a phone keyboard's Search key) shows the results, which the sheet covers.
          if (e.key === 'Enter' && (e.target as HTMLElement).closest('.task-sidebar-search')) onClose()
        }}
      >
        {children}
      </div>
    </div>
  )
}
