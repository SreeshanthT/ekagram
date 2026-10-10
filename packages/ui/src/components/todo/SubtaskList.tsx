import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Subtask } from '@ekagram/contract'
import { TASK_SUBTASKS_MAX, TASK_TITLE_MAX_LENGTH } from '@ekagram/contract/constants'
import { CheckIcon, DragHandleIcon, PlusIcon, TrashIcon } from '../shared/icons'

// A task's subtasks in its form, looking and working like the task list itself: a row each with the
// same round checkbox, a title renamed in place, dragged (or Alt+↑/↓) into order, removed on hover; how
// many are done; and a row to add more. Changes stay in the form until it's saved.

export function SubtaskList({
  subtasks,
  onChange,
  children
}: {
  subtasks: Subtask[]
  onChange: (next: Subtask[]) => void
  /** Shown between the list and the add row (the AI breakdown). */
  children?: React.ReactNode
}) {
  const { t } = useTranslation()
  const [adding, setAdding] = useState('')
  const dragIndex = useRef<number | null>(null)
  const [dragOver, setDragOver] = useState<number | null>(null)
  const done = subtasks.filter((s) => s.completed).length
  const full = subtasks.length >= TASK_SUBTASKS_MAX

  const update = (id: string, change: Partial<Subtask>) =>
    onChange(subtasks.map((s) => (s.id === id ? { ...s, ...change } : s)))
  const remove = (id: string) => onChange(subtasks.filter((s) => s.id !== id))
  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= subtasks.length) return
    const next = [...subtasks]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    onChange(next)
  }
  const add = () => {
    const title = adding.trim()
    if (!title || full) return
    onChange([...subtasks, { id: crypto.randomUUID(), title, completed: false }])
    setAdding('')
  }

  return (
    <section className="subtasks" aria-label={t('todo.form.subtasks')}>
      <div className="subtasks-header">
        <span className="task-form-subtasks-label">{t('todo.form.subtasks')}</span>
        {subtasks.length > 0 && (
          <span className="subtasks-progress">
            <span>{t('todo.form.subtasksDone', { done, total: subtasks.length })}</span>
            <meter min={0} max={subtasks.length} value={done} aria-hidden="true" />
          </span>
        )}
      </div>

      {subtasks.length > 0 && (
        <ul className="subtask-list">
          {subtasks.map((subtask, index) => (
            <li
              key={subtask.id}
              className={`subtask-item${subtask.completed ? ' completed' : ''}${dragOver === index ? ' drag-over' : ''}`}
              draggable
              onDragStart={(e) => {
                dragIndex.current = index
                e.dataTransfer.effectAllowed = 'move'
              }}
              onDragOver={(e) => {
                e.preventDefault()
                setDragOver(index)
              }}
              onDragLeave={() => setDragOver((at) => (at === index ? null : at))}
              onDrop={(e) => {
                e.preventDefault()
                if (dragIndex.current !== null) move(dragIndex.current, index)
                dragIndex.current = null
                setDragOver(null)
              }}
              onDragEnd={() => setDragOver(null)}
            >
              <span className="task-drag-handle" aria-hidden="true">
                <DragHandleIcon />
              </span>
              <button
                type="button"
                className="task-checkbox"
                role="checkbox"
                aria-checked={subtask.completed}
                aria-label={t('todo.form.subtaskDone', { title: subtask.title })}
                onClick={() => update(subtask.id, { completed: !subtask.completed })}
              >
                {subtask.completed && <CheckIcon />}
              </button>
              <input
                className="subtask-title"
                value={subtask.title}
                maxLength={TASK_TITLE_MAX_LENGTH}
                aria-label={t('todo.form.subtaskTitle')}
                onChange={(e) => update(subtask.id, { title: e.target.value })}
                // An emptied title, once left, takes the subtask away (as deleting its text would).
                onBlur={(e) => {
                  if (!e.target.value.trim()) remove(subtask.id)
                }}
                onKeyDown={(e) => {
                  // Enter keeps the form open (the title is already changed); Alt+↑/↓ reorder.
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    e.currentTarget.blur()
                  }
                  if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                    e.preventDefault()
                    move(index, index + (e.key === 'ArrowUp' ? -1 : 1))
                  }
                }}
              />
              <button
                type="button"
                className="icon-btn subtask-remove"
                aria-label={t('todo.form.removeSubtask', { title: subtask.title })}
                title={t('todo.form.removeSubtask', { title: subtask.title })}
                onClick={() => remove(subtask.id)}
              >
                <TrashIcon />
              </button>
            </li>
          ))}
        </ul>
      )}

      {children}

      <div className="subtask-add">
        <PlusIcon className="subtask-add-icon" />
        <input
          type="text"
          placeholder={t('todo.form.addSubtaskPlaceholder')}
          aria-label={t('todo.form.addSubtaskPlaceholder')}
          value={adding}
          maxLength={TASK_TITLE_MAX_LENGTH}
          disabled={full}
          onChange={(e) => setAdding(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              add()
            }
          }}
        />
        {adding.trim() && (
          <button type="button" className="subtask-add-btn" onClick={add}>
            {t('todo.form.addSubtask')}
          </button>
        )}
      </div>
    </section>
  )
}
