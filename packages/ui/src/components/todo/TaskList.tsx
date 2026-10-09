import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Task } from '@ekagram/contract'
import { TaskItem } from './TaskItem'

interface TaskListProps {
  tasks: Task[]
  emptyLabel: string
  selectMode: boolean
  selectedIds: Set<string>
  onToggle: (id: string) => void
  onEdit: (task: Task) => void
  onAskAi?: (task: Task) => void
  onDelete: (id: string) => void
  onToggleSelect: (id: string) => void
  onTogglePriority: (id: string) => void
  onReorder: (orderedIds: string[]) => void
}

export function TaskList({
  tasks,
  emptyLabel,
  selectMode,
  selectedIds,
  onToggle,
  onEdit,
  onAskAi,
  onDelete,
  onToggleSelect,
  onTogglePriority,
  onReorder
}: TaskListProps) {
  const { t: translate } = useTranslation()
  const dragIndex = useRef<number | null>(null)
  const [announcement, setAnnouncement] = useState('')

  if (tasks.length === 0) {
    return <p className="task-list-empty">{emptyLabel}</p>
  }

  const moveTask = (from: number, to: number): void => {
    if (to < 0 || to >= tasks.length || from === to) return
    const reordered = [...tasks]
    const [moved] = reordered.splice(from, 1)
    reordered.splice(to, 0, moved)
    onReorder(reordered.map((task) => task.id))
    setAnnouncement(translate('todo.item.moved', { title: moved.title, position: to + 1, total: tasks.length }))
  }

  const handleDrop = (index: number): void => {
    const from = dragIndex.current
    dragIndex.current = null
    if (from === null) return
    moveTask(from, index)
  }

  return (
    <>
      <ul className="task-list">
        {tasks.map((task, index) => (
          <TaskItem
            key={task.id}
            task={task}
            selectMode={selectMode}
            selected={selectedIds.has(task.id)}
            position={index + 1}
            total={tasks.length}
            onToggle={onToggle}
            onEdit={onEdit}
            onAskAi={onAskAi}
            onDelete={onDelete}
            onToggleSelect={onToggleSelect}
            onTogglePriority={onTogglePriority}
            onDragStart={() => (dragIndex.current = index)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => handleDrop(index)}
            onMoveUp={() => moveTask(index, index - 1)}
            onMoveDown={() => moveTask(index, index + 1)}
            onMoveToTop={() => moveTask(index, 0)}
            onMoveToBottom={() => moveTask(index, tasks.length - 1)}
          />
        ))}
      </ul>
      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
    </>
  )
}
