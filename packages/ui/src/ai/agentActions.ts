import type { AiAction, NewTask, Project, Task, TaskUpdate } from '@ekagram/contract'
import { resolveRelativeDay } from '@ekagram/contract/relative-day'
import type { HandleTarget } from './workspace'

// The assistant's actions (#229) in the app: what each one would do to which record, and doing it -
// only when the person applies it - with a way to undo it. The stores do the work, so a change made
// this way saves and syncs like one made by hand.

/** What the actions need from the task store (useTaskStore's own functions). */
export interface TaskOps {
  addTasks(inputs: NewTask[]): Promise<Task[]>
  updateTask(id: string, updates: TaskUpdate): Promise<void>
  toggleComplete(id: string): Promise<void>
  removeTask(id: string): Promise<Task | undefined>
  restoreTask(id: string): Promise<void>
  purgeTask(id: string): Promise<void>
}

export interface ActionContext {
  handles: Map<string, HandleTarget>
  tasks: Task[]
  projects: Project[]
  today: string
}

/** An action as the app understands it: what it's about, or that its item can't be found. */
export type Resolved =
  { ok: true; action: AiAction; task?: Task } | { ok: false; action: AiAction; reason: 'not_found' }

/** An action with its days worked out (the assistant may write "tomorrow" or "next monday"); a day
 *  that can't be worked out is dropped (the card then shows no date to change, or today's). */
export function withDates(action: AiAction, today: string): AiAction {
  if (!('dueDate' in action) || action.dueDate === undefined) return action
  const dueDate = resolveRelativeDay(action.dueDate, today)
  return { ...action, dueDate: dueDate ?? undefined }
}

export function resolveAction(action: AiAction, ctx: ActionContext): Resolved {
  if (action.type === 'create_task') return { ok: true, action }
  const target = ctx.handles.get(action.ref)
  const task = target?.kind === 'task' ? ctx.tasks.find((t) => t.id === target.id) : undefined
  return task ? { ok: true, action, task } : { ok: false, action, reason: 'not_found' }
}

/** A project named by the model, matched to one of the person's (case and spacing aside). */
export function projectNamed(name: string | undefined, projects: Project[]): string | null {
  if (!name) return null
  const wanted = name.trim().toLowerCase()
  return projects.find((p) => p.name.trim().toLowerCase() === wanted)?.id ?? null
}

/** The new task a create_task makes (due today unless it says otherwise). */
export function newTaskFrom(action: Extract<AiAction, { type: 'create_task' }>, ctx: ActionContext): NewTask {
  return {
    title: action.title,
    dueDate: action.dueDate ?? ctx.today,
    ...(action.estimatedPomodoros ? { estimatedPomodoros: action.estimatedPomodoros } : {}),
    ...(action.priority !== undefined ? { priority: action.priority } : {}),
    ...(action.notes?.trim() ? { notes: action.notes.trim() } : {}),
    ...(action.subtasks?.length
      ? { subtasks: action.subtasks.map((title) => ({ id: crypto.randomUUID(), title, completed: false })) }
      : {}),
    projectId: projectNamed(action.project, ctx.projects)
  }
}

/** An update_task's field changes (completing is separate: it goes through toggleComplete). */
export function taskChanges(action: Extract<AiAction, { type: 'update_task' }>): TaskUpdate {
  const { title, dueDate, priority, estimatedPomodoros, notes } = action
  return Object.fromEntries(
    Object.entries({ title, dueDate, priority, estimatedPomodoros, notes }).filter(([, v]) => v !== undefined)
  ) as TaskUpdate
}

export type Undo = () => Promise<void>

/** Does what a resolved action says; resolves with how to undo it, or null if it couldn't be done. */
export async function applyAction(resolved: Resolved, ctx: ActionContext, ops: TaskOps): Promise<Undo | null> {
  if (!resolved.ok) return null
  const { action } = resolved
  switch (action.type) {
    case 'create_task': {
      const [created] = await ops.addTasks([newTaskFrom(action, ctx)])
      if (!created) return null
      return async () => {
        if (await ops.removeTask(created.id)) await ops.purgeTask(created.id)
      }
    }
    case 'update_task': {
      const task = resolved.task!
      const changes = taskChanges(action)
      // What these fields were, to put back.
      const before = Object.fromEntries(
        Object.keys(changes).map((k) => [k, task[k as keyof TaskUpdate] ?? (k === 'notes' ? '' : undefined)])
      ) as TaskUpdate
      if (Object.keys(changes).length) await ops.updateTask(task.id, changes)
      const toggled = action.completed !== undefined && action.completed !== task.completed
      if (toggled) await ops.toggleComplete(task.id)
      return async () => {
        if (toggled) await ops.toggleComplete(task.id)
        if (Object.keys(before).length) await ops.updateTask(task.id, before)
      }
    }
    case 'delete_task': {
      const task = resolved.task!
      if (!(await ops.removeTask(task.id))) return null
      return () => ops.restoreTask(task.id)
    }
  }
}
