import type { Project, Task } from '@ekagram/contract'
import { AI_ASSISTANT_WORKSPACE_MAX_LENGTH } from '@ekagram/contract/constants'

// What the assistant (#229) is shown of the person's items with each message: a compact text, each
// item under a short handle instead of its id. The handles map back to records here, so an action can
// only ever touch an item that was shown, and ids never go to the model.
//
// A handle comes from the item's id (t + a few characters of its hash), so it's the same in every
// message and on every device: what an earlier answer said about `tk3f9` still means the same task.

export type HandleTarget = { kind: 'task'; id: string }

export interface Workspace {
  text: string
  handles: Map<string, HandleTarget>
}

/** At most this much of the workspace for the project names (the rest is for tasks). */
const PROJECTS_MAX_LENGTH = 1500

/** FNV-1a: a small, stable hash of an id. */
function hash(id: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193)
  return h >>> 0
}

/** The item's handle: its kind's letter and 4 characters of its id's hash, more if another item shown
 *  in the same workspace already has those. */
export function handleFor(kind: 't' | 'e' | 'n', id: string, taken: Set<string>): string {
  const digits = hash(id).toString(36).padStart(7, '0')
  for (let length = 4; length <= 6; length++) {
    const handle = `${kind}${digits.slice(0, length)}`
    if (!taken.has(handle)) return handle
  }
  // Practically never: the full hash plus a counter.
  let n = 0
  while (taken.has(`${kind}${digits.slice(0, 5)}${n}`)) n++
  return `${kind}${digits.slice(0, 5)}${n}`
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

/** The project names, as many as fit their share. */
function projectsLine(projects: Project[]): string {
  if (!projects.length) return 'Projects: none'
  const names: string[] = []
  let length = 10
  for (const p of projects) {
    const name = quote(p.name)
    if (length + name.length + 2 > PROJECTS_MAX_LENGTH) break
    names.push(name)
    length += name.length + 2
  }
  const more = projects.length - names.length
  return `Projects: ${names.join(', ')}${more > 0 ? ` (and ${more} more)` : ''}`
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
  const head = projectsLine(projects)
  const open = tasks.filter((t) => !t.completed).sort(byRelevance)
  // The head, the "Open tasks:" line and room for the closing one.
  let length = head.length + 100
  for (const task of open) {
    const handle = handleFor('t', task.id, new Set(handles.keys()))
    const line = taskLine(handle, task, projectNames, today)
    if (length + line.length + 1 > maxLength) break
    lines.push(line)
    handles.set(handle, { kind: 'task', id: task.id })
    length += line.length + 1
  }
  const more = open.length - lines.length
  const text = [
    head,
    'Open tasks:',
    ...(lines.length ? lines : ['none']),
    ...(more > 0 ? [`(and ${more} more not shown)`] : [])
  ].join('\n')
  return { text, handles }
}
