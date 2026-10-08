import { create } from 'zustand'
import type { NewTask, Task, TaskUpdate } from '@ekagram/contract'
import { platform } from '../platform'
import { isRecurrenceFinished, nextRecurrenceDate, todayIso } from '@ekagram/core'
import { useToastStore } from './toastStore'
import { i18n } from '../i18n'

interface TaskStore {
  tasks: Task[]
  loaded: boolean
  load: () => Promise<void>
  addTask: (input: NewTask) => Promise<void>
  /** Adds these in order, each as it's created; resolves with the ones created (any that fail are
   *  skipped, with one toast). */
  addTasks: (inputs: NewTask[]) => Promise<Task[]>
  updateTask: (id: string, updates: TaskUpdate) => Promise<void>
  toggleComplete: (id: string) => Promise<void>
  togglePriority: (id: string) => Promise<void>
  removeTask: (id: string) => Promise<Task | undefined>
  restoreTask: (id: string) => Promise<void>
  purgeTask: (id: string) => Promise<void>
  reorderTasks: (orderedIds: string[]) => Promise<void>
}

export const useTaskStore = create<TaskStore>((set, get) => ({
  tasks: [],
  loaded: false,

  load: async () => {
    try {
      const tasks = await platform.tasks.getAll()
      set({ tasks, loaded: true })
    } catch (err) {
      console.error('Failed to load tasks', err)
      useToastStore.getState().pushError(i18n.t('errors.loadTasks'))
    }
  },

  addTask: async (input) => {
    try {
      const task = await platform.tasks.create(input)
      set((state) => ({ tasks: [...state.tasks, task] }))
    } catch (err) {
      console.error('Failed to create task', err)
      useToastStore.getState().pushError(i18n.t('errors.createTask'))
    }
  },

  addTasks: async (inputs) => {
    const created: Task[] = []
    let failed = false
    // One at a time, so they keep their order.
    for (const input of inputs) {
      try {
        const task = await platform.tasks.create(input)
        created.push(task)
        set((state) => ({ tasks: [...state.tasks, task] }))
      } catch (err) {
        console.error('Failed to create task', err)
        failed = true
      }
    }
    if (failed) useToastStore.getState().pushError(i18n.t('errors.createTask'))
    return created
  },

  // Swallows its own errors (toasting instead) so callers that delegate to it
  // (togglePriority, reorderTasks, toggleComplete's non-recurring path) don't
  // each need their own try/catch to stay safe from unhandled rejections.
  updateTask: async (id, updates) => {
    try {
      const updated = await platform.tasks.update(id, updates)
      if (!updated) return
      set((state) => ({ tasks: state.tasks.map((t) => (t.id === id ? updated : t)) }))
    } catch (err) {
      console.error('Failed to update task', err)
      useToastStore.getState().pushError(i18n.t('errors.updateTask'))
    }
  },

  toggleComplete: async (id) => {
    const task = get().tasks.find((t) => t.id === id)
    if (!task) return
    const completed = !task.completed

    // Completing a recurring task spawns the next occurrence; this instance stays completed for
    // history/stats. Both writes happen as one atomic main-process operation so a failure spawning
    // the next occurrence can't leave the task completed with no successor ever created.
    if (completed && task.recurrence) {
      // Anchored to today (not the original due date) so completing an overdue occurrence clears
      // the backlog in one step. But completing early keeps the original due date as the anchor —
      // otherwise a task completed exactly one interval ahead of schedule (e.g. a daily task due
      // tomorrow, completed today) would spawn a next occurrence due on that same original date,
      // making it look like completing it did nothing.
      const anchor = task.dueDate > todayIso() ? task.dueDate : todayIso()
      const nextDueDate = nextRecurrenceDate(anchor, task.recurrence)

      // The rule's end date has passed - this was the last occurrence, so complete it as a normal
      // (non-recurring) completion rather than spawning a successor past the series' own cutoff.
      if (isRecurrenceFinished(nextDueDate, task.recurrence)) {
        await get().updateTask(id, { completed, completedAt: new Date().toISOString() })
        return
      }

      try {
        const result = await platform.tasks.completeRecurring(id, new Date().toISOString(), {
          title: task.title,
          notes: task.notes,
          dueDate: nextDueDate,
          estimatedPomodoros: task.estimatedPomodoros,
          priority: task.priority,
          recurrence: task.recurrence,
          projectId: task.projectId,
          tags: task.tags,
          subtasks: task.subtasks.map((s) => ({ ...s, completed: false }))
        })
        if (!result) return
        set((state) => ({
          tasks: [...state.tasks.map((t) => (t.id === id ? result.completedTask : t)), result.nextTask]
        }))
      } catch (err) {
        console.error('Failed to complete recurring task', err)
        useToastStore.getState().pushError(i18n.t('errors.completeTask'))
      }
      return
    }

    // updateTask handles/toasts its own errors, so no try/catch needed here.
    await get().updateTask(id, { completed, completedAt: completed ? new Date().toISOString() : null })
  },

  togglePriority: async (id) => {
    const task = get().tasks.find((t) => t.id === id)
    if (!task) return
    await get().updateTask(id, { priority: !task.priority })
  },

  // Soft-deletes: the row survives (as `deleted`) until restoreTask undoes it or purgeTask removes it
  // for good, so undo can bring back the exact same task instead of a re-created lookalike.
  removeTask: async (id) => {
    const task = get().tasks.find((t) => t.id === id)
    try {
      await platform.tasks.delete(id)
      set((state) => ({ tasks: state.tasks.filter((t) => t.id !== id) }))
      return task
    } catch (err) {
      console.error('Failed to delete task', err)
      useToastStore.getState().pushError(i18n.t('errors.deleteTask'))
      return undefined
    }
  },

  restoreTask: async (id) => {
    try {
      const restored = await platform.tasks.restore(id)
      if (!restored) return
      set((state) => ({ tasks: [...state.tasks, restored] }))
    } catch (err) {
      console.error('Failed to restore task', err)
      useToastStore.getState().pushError(i18n.t('errors.restoreTask'))
    }
  },

  // Permanently removes a task row. Used once a soft-delete's undo window has passed, and for
  // deletes (e.g. bulk) that don't offer undo in the first place.
  purgeTask: async (id) => {
    try {
      await platform.tasks.purge(id)
      set((state) => ({ tasks: state.tasks.filter((t) => t.id !== id) }))
    } catch (err) {
      console.error('Failed to purge task', err)
    }
  },

  // Reassigns order values starting just above the current global max, rather than 0..n, so a
  // drag-reorder in one view (e.g. Today) can't collide with order values another view (e.g.
  // Tomorrow) already reset to the same small range — order is a single field shared by every
  // view, including ones (All Tasks, Planned) that mix buckets together.
  reorderTasks: async (orderedIds) => {
    const maxOrder = get().tasks.reduce((max, t) => Math.max(max, t.order), 0)
    await Promise.all(orderedIds.map((id, index) => get().updateTask(id, { order: maxOrder + 1 + index })))
  }
}))
