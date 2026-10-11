import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { useListboxNavigation } from '../../hooks/useListboxNavigation'
import { CheckIcon, ChevronDownIcon } from './icons'
import './select.css'

interface SelectOption<T extends string> {
  value: T
  label: string
  /** Shown but not choosable (a Pro item without Pro, say). */
  disabled?: boolean
  /** A short tag after the label ("Pro"). */
  badge?: string
}

interface SelectProps<T extends string> {
  value: T
  options: SelectOption<T>[]
  onChange: (value: T) => void
}

export function Select<T extends string>({ value, options, onChange }: SelectProps<T>) {
  const [open, setOpen] = useState(false)
  const blurTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const listboxId = useId()

  const selected = options.find((o) => o.value === value)
  const selectedIndex = options.findIndex((o) => o.value === value)

  const close = (): void => setOpen(false)

  const { activeIndex, setActiveIndex, handleKeyDown } = useListboxNavigation({
    isOpen: open,
    itemCount: options.length,
    onClose: close
  })

  const handleBlur = (): void => {
    blurTimeout.current = setTimeout(close, 120)
  }

  const handlePick = (v: T): void => {
    if (options.find((o) => o.value === v)?.disabled) return
    onChange(v)
    close()
  }

  const handleToggle = (): void => {
    if (blurTimeout.current) clearTimeout(blurTimeout.current)
    setOpen((o) => {
      const next = !o
      if (next) setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0)
      return next
    })
  }

  const handleTriggerKeyDown = (e: KeyboardEvent<HTMLButtonElement>): void => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        handleToggle()
      }
      return
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      if (activeIndex >= 0) handlePick(options[activeIndex].value)
      return
    }
    handleKeyDown(e)
  }

  return (
    <div className="select">
      <button
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-activedescendant={open && activeIndex >= 0 ? `${listboxId}-option-${activeIndex}` : undefined}
        className={`select-trigger${open ? ' open' : ''}`}
        onClick={handleToggle}
        onKeyDown={handleTriggerKeyDown}
        onBlur={handleBlur}
      >
        <span>{selected?.label ?? ''}</span>
        <ChevronDownIcon className="select-chevron" />
      </button>

      {open && (
        <ul className="select-dropdown" role="listbox" id={listboxId}>
          {options.map((o, i) => (
            <li key={o.value} role="presentation">
              <button
                type="button"
                id={`${listboxId}-option-${i}`}
                role="option"
                aria-selected={o.value === value}
                aria-disabled={o.disabled || undefined}
                className={`${o.value === value ? 'active' : ''}${i === activeIndex ? ' highlighted' : ''}${o.disabled ? ' disabled' : ''}`}
                onMouseEnter={() => setActiveIndex(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handlePick(o.value)}
              >
                <span>{o.label}</span>
                {o.badge && <span className="select-badge">{o.badge}</span>}
                {o.value === value && <CheckIcon className="select-check" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
