import type { KeyboardEvent } from 'react'
import type { Task } from '@shared/types'
import { isOverdue } from '../../utils/dateGroups'
import { CheckIcon, DragHandleIcon, StarIcon, TrashIcon } from '../shared/icons'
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
          aria-label={`Reorder "${task.title}", position ${position} of ${total}. Use arrow up or down to move.`}
          onKeyDown={handleHandleKeyDown}
        >
          <DragHandleIcon />
        </button>
      )}

      <button
        className={`task-checkbox${selectMode ? ' select-mode' : ''}`}
        onClick={handleCheckboxClick}
        aria-label={selectMode ? 'Select task' : 'Toggle complete'}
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
          {overdue && <span className="task-overdue-tag">Overdue</span>}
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

      {!selectMode && (
        <IconButton
          label={task.priority ? 'Unflag priority' : 'Flag priority'}
          className={`task-priority-btn${task.priority ? ' active' : ''}`}
          onClick={() => onTogglePriority(task.id)}
        >
          <StarIcon filled={task.priority} />
        </IconButton>
      )}

      {!selectMode && (
        <IconButton label="Delete task" onClick={() => onDelete(task.id)}>
          <TrashIcon />
        </IconButton>
      )}
    </li>
  )
}
