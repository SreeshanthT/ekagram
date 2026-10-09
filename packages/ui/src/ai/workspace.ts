import type { Project, Task } from '@ekagram/contract'
import { AI_ASSISTANT_WORKSPACE_MAX_LENGTH } from '@ekagram/contract/constants'

// What the assistant (#229) is shown of the person's items with each message: a compact text, each
// item under a short handle (t1, t2, ...) instead of its id. The handles map back to records here, so
// an action can only ever touch an item that was shown, and ids never go to the model.

export type HandleTarget = { kind: 'task'; id: string }

export interface Workspace {
  text: string
  handles: Map<string, HandleTarget>
}

/** Most worth knowing first: priority, then what's due soonest (overdue first), then the rest. */
function byRelevance(a: Task, b: Task): number {
  if (a.priority !== b.priority) return a.priority ? -1 : 1
  return a.dueDate.localeCompare(b.dueDate) || a.order - b.order
}

const quote = (s: string) => `“${s.replace(/\s+/g, ' ').trim()}”`

/** One line per task: its handle, title and what helps to act on it. */
export function taskLine(handle: string, task: Task, projects: Map<string, string>, today: string): string {
  const parts = [`${handle} ${quote(task.title)}`]
  parts.push(task.dueDate < today ? `due ${task.dueDate} (overdue)` : `due ${task.dueDate}`)
  if (task.priority) parts.push('priority')
  parts.push(`${task.completedPomodoros}/${task.estimatedPomodoros} pomodoros`)
  const project = task.projectId ? projects.get(task.projectId) : undefined
  if (project) parts.push(`project ${quote(project)}`)
  if (task.recurrence) parts.push(`repeats ${task.recurrence.type}`)
  if (task.subtasks.length) {
    const open = task.subtasks.filter((s) => !s.completed).map((s) => quote(s.title))
    parts.push(
      `subtasks ${task.subtasks.length - open.length}/${task.subtasks.length} done${open.length ? `, open: ${open.slice(0, 5).join(', ')}` : ''}`
    )
  }
  return parts.join(' · ')
}

/**
 * The workspace for a message: open tasks (most relevant first) and the project names, within the
 * size the API takes. What doesn't fit is left out (and said so).
 */
export function buildWorkspace({
  tasks,
  projects,
  today,
  maxLength = AI_ASSISTANT_WORKSPACE_MAX_LENGTH
}: {
  tasks: Task[]
  projects: Project[]
  today: string
  maxLength?: number
}): Workspace {
  const handles = new Map<string, HandleTarget>()
  const projectNames = new Map(projects.map((p) => [p.id, p.name]))
  const lines: string[] = []
  const head = projects.length ? `Projects: ${projects.map((p) => quote(p.name)).join(', ')}` : 'Projects: none'
  let length = head.length + 20
  const open = tasks.filter((t) => !t.completed).sort(byRelevance)
  let shown = 0
  for (const task of open) {
    const handle = `t${shown + 1}`
    const line = taskLine(handle, task, projectNames, today)
    // Room kept for the closing line.
    if (length + line.length + 1 > maxLength - 80) break
    lines.push(line)
    handles.set(handle, { kind: 'task', id: task.id })
    length += line.length + 1
    shown++
  }
  const more = open.length - shown
  const text = [
    head,
    'Open tasks:',
    ...(lines.length ? lines : ['none']),
    ...(more > 0 ? [`(and ${more} more not shown)`] : [])
  ].join('\n')
  return { text, handles }
}
