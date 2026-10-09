import type { KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { Task } from '@ekagram/contract'
import { isOverdue } from '@ekagram/core'
import { CheckIcon, DragHandleIcon, SparkleIcon, StarIcon, TrashIcon } from '../shared/icons'
import { IconButton } from '../shared/IconButton'

interface TaskItemProps {
  task: Task
  selectMode: boolean
  selected: boolean
  /** 1-based position in the current list, for the drag handle's accessible name. */
  position: number
  total: number
  onToggle: (id: string) => void
  onEdit: (task: Task) => void
  /** Opens the task with the AI assistant (#152); absent where AI isn't offered. */
  onAskAi?: (task: Task) => void
  onDelete: (id: string) => void
  onToggleSelect: (id: string) => void
  onTogglePriority: (id: string) => void
  onDragStart: () => void
  onDragOver: (e: React.DragEvent) => void
  onDrop: () => void
  onMoveUp: () => void
  onMoveDown: () => void
  onMoveToTop: () => void
  onMoveToBottom: () => void
}

export function TaskItem({
  task,
  selectMode,
  selected,
  position,
  total,
  onToggle,
  onEdit,
  onAskAi,
  onDelete,
  onToggleSelect,
  onTogglePriority,
  onDragStart,
  onDragOver,
  onDrop,
  onMoveUp,
  onMoveDown,
  onMoveToTop,
  onMoveToBottom
}: TaskItemProps) {
  const { t } = useTranslation()
  const overdue = isOverdue(task)
  const subtaskDone = task.subtasks.filter((s) => s.completed).length

  const handleCheckboxClick = () => {
    if (selectMode) onToggleSelect(task.id)
    else onToggle(task.id)
  }

  // Keyboard alternative to HTML5 drag-and-drop reordering: focus the handle, Up/Down moves the
  // task one place, Home/End jumps to either end.
  const handleHandleKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    switch (e.key) {
      case 'ArrowUp':
        e.preventDefault()
        onMoveUp()
        break
      case 'ArrowDown':
        e.preventDefault()
        onMoveDown()
        break
      case 'Home':
        e.preventDefault()
        onMoveToTop()
        break
      case 'End':
        e.preventDefault()
        onMoveToBottom()
        break
    }
  }

  return (
    <li
      className={`task-item${task.completed ? ' completed' : ''}${overdue ? ' overdue' : ''}`}
      draggable={!selectMode}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      {!selectMode && (
        <button
          type="button"
          className="task-drag-handle"
          aria-label={t('todo.item.reorderLabel', { title: task.title, position, total })}
          onKeyDown={handleHandleKeyDown}
        >
          <DragHandleIcon />
        </button>
      )}

      <button
        className={`task-checkbox${selectMode ? ' select-mode' : ''}`}
        onClick={handleCheckboxClick}
        aria-label={selectMode ? t('todo.item.selectTask') : t('todo.item.toggleComplete')}
      >
        {(selectMode ? selected : task.completed) && <CheckIcon />}
      </button>

      <button className="task-body" onClick={() => (selectMode ? onToggleSelect(task.id) : onEdit(task))}>
        <span className="task-title">{task.title}</span>
        <span className="task-meta">
          {task.subtasks.length > 0 && (
            <span className="task-subtask-count">
              {subtaskDone}/{task.subtasks.length}
            </span>
          )}
          {overdue && <span className="task-overdue-tag">{t('todo.item.overdue')}</span>}
          <span className="task-pomodoros">
            🍅 {task.completedPomodoros}/{task.estimatedPomodoros}
          </span>
          {task.tags.map((tag) => (
            <span key={tag} className="task-tag">
              {tag}
            </span>
          ))}
        </span>
      </button>

      {!selectMode && onAskAi && (
        <IconButton label={t('ai.taskButton', { title: task.title })} onClick={() => onAskAi(task)}>
          <SparkleIcon />
        </IconButton>
      )}

      {!selectMode && (
        <IconButton
          label={task.priority ? t('todo.form.unflagPriority') : t('todo.form.flagPriority')}
          className={`task-priority-btn${task.priority ? ' active' : ''}`}
          onClick={() => onTogglePriority(task.id)}
        >
          <StarIcon filled={task.priority} />
        </IconButton>
      )}

      {!selectMode && (
        <IconButton label={t('todo.item.deleteTask')} onClick={() => onDelete(task.id)}>
          <TrashIcon />
        </IconButton>
      )}
    </li>
  )
}
