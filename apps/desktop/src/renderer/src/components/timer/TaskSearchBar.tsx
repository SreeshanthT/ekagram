import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { Task } from '@ekagram/contract'
import { useListboxNavigation } from '../../hooks/useListboxNavigation'

interface TaskSearchBarProps {
  tasks: Task[]
  selectedTaskId: string | null
  disabled: boolean
  onSelect: (taskId: string | null) => void
}

export function TaskSearchBar({ tasks, selectedTaskId, disabled, onSelect }: TaskSearchBarProps) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const blurTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const listboxId = useId()

  const incomplete = tasks.filter((t) => !t.completed)
  const selectedTask = incomplete.find((t) => t.id === selectedTaskId) ?? null

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return incomplete
    return incomplete.filter((t) => t.title.toLowerCase().includes(q))
  }, [incomplete, query])

  // "No task" is always option 0; the filtered tasks follow it.
  const navItems = useMemo<(Task | null)[]>(() => [null, ...filtered], [filtered])

  const close = (): void => setOpen(false)

  const { activeIndex, setActiveIndex, handleKeyDown } = useListboxNavigation({
    isOpen: open,
    itemCount: navItems.length,
    onClose: close
  })

  // Highlight the top match as the user types, so Enter picks it without needing to arrow down
  // first - "No task" is always navItems[0], so once there's a query with real matches, the top
  // match is navItems[1], not navItems[0].
  useEffect(() => {
    if (!open) return
    if (query.trim() && filtered.length > 0) setActiveIndex(1)
    else setActiveIndex(navItems.length > 0 ? 0 : -1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, open, filtered.length])

  const handleFocus = (): void => {
    if (blurTimeout.current) clearTimeout(blurTimeout.current)
    setQuery('')
    setOpen(true)
  }

  const handleBlur = (): void => {
    blurTimeout.current = setTimeout(close, 120)
  }

  const handlePick = (task: Task | null): void => {
    onSelect(task ? task.id : null)
    setQuery('')
    close()
  }

  const handleInputKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    // Selecting an option deliberately keeps focus on the input (see the options' onMouseDown
    // below), so a plain refocus never happens afterward - without this, ArrowDown/Up would be a
    // silent no-op once closed, with no way to reopen the list from the keyboard.
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        handleFocus()
      }
      return
    }
    if (e.key === 'Enter') {
      if (activeIndex >= 0) {
        e.preventDefault()
        handlePick(navItems[activeIndex])
      }
      return
    }
    handleKeyDown(e)
  }

  return (
    <div className="task-search-bar">
      <input
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-autocomplete="list"
        aria-activedescendant={open && activeIndex >= 0 ? `${listboxId}-option-${activeIndex}` : undefined}
        value={open ? query : (selectedTask?.title ?? '')}
        placeholder={t('timer.searchBar.placeholder')}
        disabled={disabled}
        onFocus={handleFocus}
        // Clicking an option keeps focus on the input, so re-clicking it afterward (still
        // focused) fires no focus event on its own - without this, there'd be no mouse path
        // back into a closed dropdown either.
        onClick={handleFocus}
        onBlur={handleBlur}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={handleInputKeyDown}
      />

      {selectedTask && !open && (
        <button
          type="button"
          className="task-search-clear"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => handlePick(null)}
          aria-label={t('timer.searchBar.clearSelected')}
        >
          ×
        </button>
      )}

      {open && (
        <ul className="task-search-dropdown" role="listbox" id={listboxId}>
          <li role="presentation">
            <button
              type="button"
              id={`${listboxId}-option-0`}
              role="option"
              aria-selected={selectedTaskId === null}
              className={activeIndex === 0 ? 'highlighted' : ''}
              onMouseEnter={() => setActiveIndex(0)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handlePick(null)}
            >
              {t('timer.searchBar.noTask')}
            </button>
          </li>
          {filtered.length === 0 && <li className="task-search-empty">{t('timer.searchBar.noMatches')}</li>}
          {filtered.map((task, i) => (
            <li key={task.id} role="presentation">
              <button
                type="button"
                id={`${listboxId}-option-${i + 1}`}
                role="option"
                aria-selected={task.id === selectedTaskId}
                className={activeIndex === i + 1 ? 'highlighted' : ''}
                onMouseEnter={() => setActiveIndex(i + 1)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handlePick(task)}
              >
                {task.title}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
