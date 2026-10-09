import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { RecurrenceType, Subtask, Task, TaskUpdate } from '@ekagram/contract'
import { TASK_SUBTASKS_MAX } from '@ekagram/contract/constants'
import { formatFocusDuration, todayIso, tomorrowIso } from '@ekagram/core'
import { useModalDialog } from '../../hooks/useModalDialog'
import { useProjectStore } from '../../state/projectStore'
import { AiBreakdown } from '../ai/AiBreakdown'
import { AskPanel } from '../ai/AskPanel'
import { taskContext } from '../ai/askContext'
import { useAiAccess } from '../../hooks/useAiRun'
import { useSessionStore } from '../../state/sessionStore'
import { Button } from '../shared/Button'
import { Select } from '../shared/Select'
import { TagInput } from '../shared/TagInput'
import { CheckIcon, PlusIcon, StarIcon, TrashIcon } from '../shared/icons'

interface TaskFormProps {
  task: Task
  onSave: (input: TaskUpdate) => void
  onClose: () => void
  /** Open with the AI assistant's conversation (the task item's AI button). */
  startAsking?: boolean
}

type RecurrenceChoice = 'none' | RecurrenceType

const RECURRENCE_OPTION_KEYS: { value: RecurrenceChoice; labelKey: string }[] = [
  { value: 'none', labelKey: 'todo.form.repeatOptions.none' },
  { value: 'daily', labelKey: 'todo.form.repeatOptions.daily' },
  { value: 'weekly', labelKey: 'todo.form.repeatOptions.weekly' },
  { value: 'monthly', labelKey: 'todo.form.repeatOptions.monthly' },
  { value: 'custom', labelKey: 'todo.form.repeatOptions.custom' }
]

export function TaskForm({ task, onSave, onClose, startAsking = false }: TaskFormProps) {
  const { t } = useTranslation()
  const projects = useProjectStore((s) => s.projects)
  const sessions = useSessionStore((s) => s.sessions)
  const RECURRENCE_OPTIONS = RECURRENCE_OPTION_KEYS.map((o) => ({ value: o.value, label: t(o.labelKey) }))

  const [title, setTitle] = useState(task.title)
  const [notes, setNotes] = useState(task.notes ?? '')
  const [dueDate, setDueDate] = useState(task.dueDate)
  const [estimatedPomodoros, setEstimatedPomodoros] = useState(task.estimatedPomodoros)
  const [priority, setPriority] = useState(task.priority)
  const [recurrenceType, setRecurrenceType] = useState<RecurrenceChoice>(task.recurrence?.type ?? 'none')
  const [intervalDays, setIntervalDays] = useState(task.recurrence?.intervalDays ?? 2)
  const [recurrenceEnd, setRecurrenceEnd] = useState(task.recurrence?.endDate ?? '')
  const [projectId, setProjectId] = useState(task.projectId ?? 'none')
  const [tags, setTags] = useState<string[]>(task.tags)
  const [subtasks, setSubtasks] = useState<Subtask[]>(task.subtasks)
  const [subtaskInput, setSubtaskInput] = useState('')
  const ai = useAiAccess()
  const [asking, setAsking] = useState(startAsking)

  const panelRef = useModalDialog<HTMLFormElement>(onClose)

  const taskSessions = sessions.filter((s) => s.taskId === task.id)

  const addSubtask = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = subtaskInput.trim()
    if (!trimmed) return
    setSubtasks((prev) => [...prev, { id: crypto.randomUUID(), title: trimmed, completed: false }])
    setSubtaskInput('')
  }

  const toggleSubtask = (id: string) => {
    setSubtasks((prev) => prev.map((s) => (s.id === id ? { ...s, completed: !s.completed } : s)))
  }

  const removeSubtask = (id: string) => {
    setSubtasks((prev) => prev.filter((s) => s.id !== id))
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!title.trim()) return
    onSave({
      title: title.trim(),
      notes: notes.trim() || undefined,
      dueDate,
      estimatedPomodoros,
      priority,
      recurrence:
        recurrenceType === 'none'
          ? null
          : {
              type: recurrenceType,
              ...(recurrenceType === 'custom' ? { intervalDays: Math.max(1, intervalDays) } : {}),
              endDate: recurrenceEnd || null
            },
      projectId: projectId === 'none' ? null : projectId,
      tags,
      subtasks
    })
  }

  return (
    <div className="task-form-overlay" onClick={onClose}>
      <form
        ref={panelRef}
        className="task-form"
        role="dialog"
        aria-modal="true"
        aria-labelledby="task-form-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <div className="task-form-title-row">
          <h2 className="task-form-title" id="task-form-title">
            {t('todo.form.editTask')}
          </h2>
          <button
            type="button"
            className={`task-form-priority-btn${priority ? ' active' : ''}`}
            onClick={() => setPriority((p) => !p)}
            aria-label={priority ? t('todo.form.unflagPriority') : t('todo.form.flagPriority')}
          >
            <StarIcon filled={priority} />
          </button>
        </div>

        <input
          className="task-form-input"
          placeholder={t('todo.form.titlePlaceholder')}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          autoFocus
        />

        <textarea
          className="task-form-textarea"
          placeholder={t('todo.form.notesPlaceholder')}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={2}
        />

        <div className="task-form-row">
          <div className="task-form-quick-dates">
            <button
              type="button"
              className={dueDate === todayIso() ? 'active' : ''}
              onClick={() => setDueDate(todayIso())}
            >
              {t('todo.groupLabel.today')}
            </button>
            <button
              type="button"
              className={dueDate === tomorrowIso() ? 'active' : ''}
              onClick={() => setDueDate(tomorrowIso())}
            >
              {t('todo.groupLabel.tomorrow')}
            </button>
          </div>
          <input type="date" className="task-form-date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </div>

        <label className="task-form-pomodoro-label">
          {t('todo.form.estimatedPomodoros')}
          <input
            type="number"
            min={1}
            max={20}
            value={estimatedPomodoros}
            onChange={(e) => setEstimatedPomodoros(Math.max(1, Number(e.target.value) || 1))}
          />
        </label>

        <div className="task-form-inline-select">
          <span>{t('todo.form.repeat')}</span>
          <Select value={recurrenceType} options={RECURRENCE_OPTIONS} onChange={setRecurrenceType} />
        </div>

        {recurrenceType === 'custom' && (
          <label className="task-form-pomodoro-label">
            {t('todo.form.repeatEveryDays')}
            <input
              type="number"
              min={1}
              max={365}
              value={intervalDays}
              onChange={(e) => setIntervalDays(Math.max(1, Number(e.target.value) || 1))}
            />
          </label>
        )}

        {recurrenceType !== 'none' && (
          <div className="task-form-inline-select">
            <span>{t('todo.form.endsOn')}</span>
            <input
              type="date"
              className="task-form-recurrence-end"
              value={recurrenceEnd}
              min={dueDate}
              onChange={(e) => setRecurrenceEnd(e.target.value)}
            />
          </div>
        )}

        <div className="task-form-inline-select">
          <span>{t('todo.form.project')}</span>
          <Select
            value={projectId}
            options={[
              { value: 'none', label: t('todo.form.noProject') },
              ...projects.map((p) => ({ value: p.id, label: p.name }))
            ]}
            onChange={setProjectId}
          />
        </div>

        <div className="task-form-tags">
          <span className="task-form-subtasks-label">{t('todo.form.tags')}</span>
          <TagInput tags={tags} onChange={setTags} />
        </div>

        <div className="task-form-subtasks">
          <span className="task-form-subtasks-label">{t('todo.form.subtasks')}</span>
          {subtasks.map((subtask) => (
            <div key={subtask.id} className="task-form-subtask-row">
              <button
                type="button"
                className={`task-form-subtask-checkbox${subtask.completed ? ' completed' : ''}`}
                onClick={() => toggleSubtask(subtask.id)}
              >
                {subtask.completed && <CheckIcon />}
              </button>
              <span className={subtask.completed ? 'completed' : ''}>{subtask.title}</span>
              <button type="button" className="task-form-subtask-remove" onClick={() => removeSubtask(subtask.id)}>
                <TrashIcon />
              </button>
            </div>
          ))}
          <AiBreakdown
            title={title}
            notes={notes}
            existing={subtasks.map((s) => s.title)}
            room={TASK_SUBTASKS_MAX - subtasks.length}
            onAccept={({ titles, estimate }) => {
              setSubtasks((prev) =>
                [...prev, ...titles.map((title) => ({ id: crypto.randomUUID(), title, completed: false }))].slice(
                  0,
                  TASK_SUBTASKS_MAX
                )
              )
              if (estimate !== null) setEstimatedPomodoros(estimate)
            }}
          />
          <div className="task-form-subtask-add">
            <PlusIcon />
            <input
              type="text"
              placeholder={t('todo.form.addSubtaskPlaceholder')}
              value={subtaskInput}
              onChange={(e) => setSubtaskInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') addSubtask(e)
              }}
            />
          </div>
        </div>

        {ai.available &&
          (asking ? (
            <AskPanel
              subject={{ kind: 'task', id: task.id }}
              title={title}
              body={taskContext(notes, subtasks)}
              onClose={() => setAsking(false)}
            />
          ) : (
            <div className="ai-breakdown-bar">
              <Button
                type="button"
                variant="ghost"
                className="ai-breakdown-ask"
                disabled={ai.offline}
                title={ai.offline ? t('ai.offline') : undefined}
                onClick={() => setAsking(true)}
              >
                {t('ai.ask.openTask')}
              </Button>
            </div>
          ))}

        {taskSessions.length > 0 && (
          <div className="task-form-sessions">
            <span className="task-form-subtasks-label">{t('todo.form.focusSessions')}</span>
            {taskSessions
              .slice()
              .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
              .slice(0, 5)
              .map((session) => (
                <div key={session.id} className="task-form-session-row">
                  <span>
                    {new Date(session.startedAt).toLocaleString([], {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit'
                    })}
                  </span>
                  <span>{formatFocusDuration(session.durationSeconds)}</span>
                </div>
              ))}
          </div>
        )}

        <div className="task-form-actions">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" variant="primary">
            {t('common.save')}
          </Button>
        </div>
      </form>
    </div>
  )
}
