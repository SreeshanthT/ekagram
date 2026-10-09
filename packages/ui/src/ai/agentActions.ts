import type { AiAction, NewTask, Project, Task, TaskUpdate } from '@ekagram/contract'
import { resolveRelativeDay } from '@ekagram/contract/relative-day'
import type { HandleTarget } from './workspace'

// The assistant's actions (#229) in the app: what each one would do to which record, and doing it -
// only when the person applies it - with a way to undo it. The stores do the work, so a change made
// this way saves and syncs like one made by hand. The stores toast their own failures rather than
// throw, so each change is read back: only one that landed counts as done (and can be undone).

/** What the actions need from the task store (useTaskStore's own functions), and a way to read a
 *  task as the store has it now. */
export interface TaskOps {
  addTasks(inputs: NewTask[]): Promise<Task[]>
  updateTask(id: string, updates: TaskUpdate): Promise<void>
  toggleComplete(id: string): Promise<void>
  removeTask(id: string): Promise<Task | undefined>
  restoreTask(id: string): Promise<void>
  purgeTask(id: string): Promise<void>
  getTask(id: string): Task | undefined
}

export interface ActionContext {
  handles: Map<string, HandleTarget>
  tasks: Task[]
  projects: Project[]
  today: string
}

/** Why an action can't be applied: its item isn't there (any more), or completing it is a step the
 *  assistant leaves to the task list (a repeating task makes its next occurrence, which undo can't). */
export type NotApplicable = 'not_found' | 'repeating'

/** An action as the app understands it: what it's about, or why it can't be applied. */
export type Resolved =
  { ok: true; action: AiAction; task?: Task } | { ok: false; action: AiAction; reason: NotApplicable }

/** An action with its day worked out from the person's words ("tomorrow", "next monday", "oct 20").
 *  `unclearDay`: the words it couldn't work out, for the card to ask for a date instead. */
export function withDates(action: AiAction, today: string): { action: AiAction; unclearDay?: string } {
  if (!('dueDate' in action) || action.dueDate === undefined) return { action }
  const dueDate = resolveRelativeDay(action.dueDate, today)
  return dueDate
    ? { action: { ...action, dueDate } }
    : { action: { ...action, dueDate: undefined }, unclearDay: action.dueDate }
}

/** A change without what wouldn't change (the model sometimes repeats a field as it is). */
export function withoutNoOps(action: AiAction, task: Task | undefined): AiAction {
  if (action.type !== 'update_task' || !task) return action
  const same = (k: string, v: unknown) => v !== undefined && (task[k as keyof Task] ?? '') === v
  return Object.fromEntries(
    Object.entries(action).filter(([k, v]) => k === 'type' || k === 'ref' || !same(k, v))
  ) as AiAction
}

export function resolveAction(action: AiAction, ctx: ActionContext): Resolved {
  if (action.type === 'create_task') return { ok: true, action }
  const target = ctx.handles.get(action.ref)
  const task = target?.kind === 'task' ? ctx.tasks.find((t) => t.id === target.id) : undefined
  if (!task) return { ok: false, action, reason: 'not_found' }
  action = withoutNoOps(action, task)
  if (action.type === 'update_task' && action.completed && !task.completed && task.recurrence) {
    return { ok: false, action, reason: 'repeating' }
  }
  return { ok: true, action, task }
}

/** Whether an action, as edited on its card, can be applied (a title can't be emptied). */
export function canApply(resolved: Resolved): boolean {
  if (!resolved.ok) return false
  const { action } = resolved
  if (action.type === 'create_task') return action.title.trim() !== ''
  if (action.type === 'update_task') return action.title === undefined || action.title.trim() !== ''
  return true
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
    title: action.title.trim(),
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
    Object.entries({ title: title?.trim(), dueDate, priority, estimatedPomodoros, notes }).filter(
      ([, v]) => v !== undefined
    )
  ) as TaskUpdate
}

/** Whether a task now has these values (a change that landed). */
const has = (task: Task | undefined, values: TaskUpdate) =>
  !!task && Object.entries(values).every(([k, v]) => (task[k as keyof Task] ?? '') === (v ?? ''))

export type Undo = () => Promise<void>

/** What applying an action did: how to undo it, and for a delete, how to make it final (purge) once
 *  undo is no longer offered. Null: it didn't happen. */
export interface Applied {
  undo: Undo
  finalize?: () => Promise<void>
}

export async function applyAction(resolved: Resolved, ctx: ActionContext, ops: TaskOps): Promise<Applied | null> {
  if (!canApply(resolved) || !resolved.ok) return null
  const { action } = resolved
  switch (action.type) {
    case 'create_task': {
      const [created] = await ops.addTasks([newTaskFrom(action, ctx)])
      if (!created) return null
      return {
        undo: async () => {
          if (await ops.removeTask(created.id)) await ops.purgeTask(created.id)
        }
      }
    }
    case 'update_task': {
      const task = ops.getTask(resolved.task!.id)
      if (!task) return null
      const changes = taskChanges(action)
      // What these fields were, to put back.
      const before = Object.fromEntries(
        Object.keys(changes).map((k) => [k, task[k as keyof TaskUpdate] ?? (k === 'notes' ? '' : undefined)])
      ) as TaskUpdate
      if (Object.keys(changes).length) {
        await ops.updateTask(task.id, changes)
        if (!has(ops.getTask(task.id), changes)) return null
      }
      const toggled = action.completed !== undefined && action.completed !== task.completed
      if (toggled) {
        await ops.toggleComplete(task.id)
        if (ops.getTask(task.id)?.completed !== action.completed) {
          // Half done: put the fields back, so it's all or nothing.
          if (Object.keys(before).length) await ops.updateTask(task.id, before)
          return null
        }
      }
      return {
        undo: async () => {
          if (toggled) await ops.toggleComplete(task.id)
          if (Object.keys(before).length) await ops.updateTask(task.id, before)
        }
      }
    }
    case 'delete_task': {
      const task = resolved.task!
      if (!(await ops.removeTask(task.id))) return null
      return {
        undo: async () => {
          await ops.restoreTask(task.id)
        },
        finalize: () => ops.purgeTask(task.id)
      }
    }
  }
}
