import { describe, expect, it, vi } from 'vitest'
import type { AiAction, NewTask, Project, Task, TaskUpdate } from '@ekagram/contract'
import {
  applyAction,
  canApply,
  newTaskFrom,
  projectNamed,
  resolveAction,
  withDates,
  type ActionContext,
  type TaskOps
} from './agentActions'
import { buildWorkspace, handleFor } from './workspace'

const task = (id: string, over: Partial<Task> = {}): Task => ({
  id,
  title: `Task ${id}`,
  notes: undefined,
  dueDate: '2026-10-09',
  completed: false,
  createdAt: '2026-10-01T00:00:00.000Z',
  completedAt: null,
  estimatedPomodoros: 1,
  completedPomodoros: 0,
  priority: false,
  subtasks: [],
  recurrence: null,
  projectId: null,
  tags: [],
  order: 0,
  updatedAt: '2026-10-01T00:00:00.000Z',
  ...over
})
const project = (id: string, name: string): Project => ({
  id,
  name,
  color: '#3355ee',
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z'
})

/** A task store in memory, recording what was done; `failing` makes updates fail (toasted, not thrown). */
function fakeOps(tasks: Task[], { failing = false } = {}) {
  const live = new Map(tasks.map((t) => [t.id, { ...t }]))
  const trash = new Map<string, Task>()
  let n = 0
  const ops: TaskOps = {
    addTasks: vi.fn(async (inputs: NewTask[]) =>
      inputs.map((input) => {
        const created = task(`new${++n}`, { ...input, projectId: input.projectId ?? null } as Partial<Task>)
        live.set(created.id, created)
        return created
      })
    ),
    updateTask: vi.fn(async (id: string, updates: TaskUpdate) => {
      if (!failing) live.set(id, { ...live.get(id)!, ...updates })
    }),
    toggleComplete: vi.fn(async (id: string) => {
      const t = live.get(id)!
      live.set(id, { ...t, completed: !t.completed })
    }),
    removeTask: vi.fn(async (id: string) => {
      const t = live.get(id)
      if (!t) return undefined
      live.delete(id)
      trash.set(id, t)
      return t
    }),
    restoreTask: vi.fn(async (id: string) => {
      live.set(id, trash.get(id)!)
      trash.delete(id)
    }),
    purgeTask: vi.fn(async (id: string) => void trash.delete(id)),
    getTask: (id: string) => live.get(id)
  }
  return { ops, live, trash }
}

const tasks = [
  task('a', { title: 'Write report', priority: true }),
  task('b', { title: 'Call Sam', dueDate: '2026-10-01' }),
  task('c', { title: 'Standup', recurrence: { type: 'daily' } })
]
const projects = [project('p1', 'Work')]
const ws = buildWorkspace({ tasks, projects, today: '2026-10-09' })
const ctx: ActionContext = { handles: ws.handles, tasks, projects, today: '2026-10-09' }
/** The handle the workspace gave a task. */
const handle = (id: string) => [...ws.handles].find(([, target]) => target.id === id)![0]

describe('the workspace the assistant is shown', () => {
  it('lists open tasks under handles, most relevant first, never by id', () => {
    expect(ws.text).toContain('Projects: “Work”')
    expect(ws.text).toContain(`${handle('a')} “Write report” · due 2026-10-09 · priority`)
    expect(ws.text).toContain(`${handle('b')} “Call Sam” · due 2026-10-01 (overdue)`)
    expect(ws.text.indexOf('Write report')).toBeLessThan(ws.text.indexOf('Call Sam'))
    expect(handle('b')).toMatch(/^t[0-9a-z]{4,7}$/)
  })

  it('gives an item the same handle every time, whatever else is shown', () => {
    const later = buildWorkspace({
      tasks: [task('z', { priority: true }), ...tasks.slice(1)],
      projects,
      today: '2026-10-10'
    })
    const laterHandle = [...later.handles].find(([, t]) => t.id === 'b')![0]
    expect(laterHandle).toBe(handle('b'))
    // Two ids whose short hashes meet still get different handles.
    const taken = new Set([handleFor('t', 'b', new Set())])
    expect(handleFor('t', 'b', taken)).not.toBe(handle('b'))
  })

  it('stays within its size, projects included, saying what was left out', () => {
    const many = Array.from({ length: 300 }, (_, i) => task(`x${i}`, { title: `A fairly long task title number ${i}` }))
    const lotsOfProjects = Array.from({ length: 400 }, (_, i) => project(`p${i}`, `A project with a long name ${i}`))
    const small = buildWorkspace({ tasks: many, projects: lotsOfProjects, today: '2026-10-09', maxLength: 4000 })
    expect(small.text.length).toBeLessThanOrEqual(4000)
    expect(small.text).toMatch(/and \d+ more not shown/)
    expect(small.text).toMatch(/Projects: .*\(and \d+ more\)/)
  })
})

describe('the assistant’s actions', () => {
  it('works out days as said', () => {
    expect(withDates({ type: 'create_task', title: 'x', dueDate: 'next Monday' }, '2026-10-09')).toEqual({
      action: { type: 'create_task', title: 'x', dueDate: '2026-10-12' }
    })
    expect(withDates({ type: 'create_task', title: 'x', dueDate: 'after the trip' }, '2026-10-09')).toEqual({
      action: { type: 'create_task', title: 'x', dueDate: undefined },
      unclearDay: 'after the trip'
    })
  })

  it('creates a task due today by default, in a project named like one of the person’s', async () => {
    const action: AiAction = { type: 'create_task', title: 'Plan trip', subtasks: ['Book'], project: ' work ' }
    expect(newTaskFrom(action, ctx)).toMatchObject({
      title: 'Plan trip',
      dueDate: '2026-10-09',
      projectId: 'p1',
      subtasks: [{ title: 'Book', completed: false }]
    })
    expect(projectNamed('Nope', projects)).toBeNull()
    const { ops, live } = fakeOps(tasks)
    const applied = await applyAction(resolveAction(action, ctx), ctx, ops)
    expect([...live.values()].map((t) => t.title)).toContain('Plan trip')
    await applied!.undo()
    expect([...live.values()].map((t) => t.title)).not.toContain('Plan trip')
    expect(ops.purgeTask).toHaveBeenCalled()
  })

  it('changes a task it was shown, and puts it back on undo', async () => {
    const action: AiAction = {
      type: 'update_task',
      ref: handle('b'),
      dueDate: '2026-10-16',
      completed: true,
      notes: 'Q4'
    }
    const { ops, live } = fakeOps(tasks)
    const applied = await applyAction(resolveAction(action, ctx), ctx, ops)
    expect(live.get('b')).toMatchObject({ dueDate: '2026-10-16', completed: true, notes: 'Q4' })
    await applied!.undo()
    expect(live.get('b')).toMatchObject({ dueDate: '2026-10-01', completed: false, notes: '' })
  })

  it('reports a change that didn’t land as not done (no undo to offer)', async () => {
    const { ops } = fakeOps(tasks, { failing: true })
    const action: AiAction = { type: 'update_task', ref: handle('b'), dueDate: '2026-10-16' }
    expect(await applyAction(resolveAction(action, ctx), ctx, ops)).toBeNull()
  })

  it('leaves completing a repeating task to the task list (undo couldn’t remove its next time)', () => {
    const resolved = resolveAction({ type: 'update_task', ref: handle('c'), completed: true }, ctx)
    expect(resolved).toMatchObject({ ok: false, reason: 'repeating' })
    // Other changes to it are fine.
    expect(resolveAction({ type: 'update_task', ref: handle('c'), title: 'Standup 2' }, ctx).ok).toBe(true)
  })

  it('drops changes that wouldn’t change anything', () => {
    const resolved = resolveAction(
      { type: 'update_task', ref: handle('a'), title: 'Write report', dueDate: '2026-10-12' },
      ctx
    )
    expect(resolved.action).toEqual({ type: 'update_task', ref: handle('a'), dueDate: '2026-10-12' })
  })

  it('won’t apply an emptied title', async () => {
    const emptied = resolveAction({ type: 'update_task', ref: handle('a'), title: '  ' }, ctx)
    expect(canApply(emptied)).toBe(false)
    expect(canApply(resolveAction({ type: 'create_task', title: '' }, ctx))).toBe(false)
    const { ops } = fakeOps(tasks)
    expect(await applyAction(emptied, ctx, ops)).toBeNull()
    expect(ops.updateTask).not.toHaveBeenCalled()
  })

  it('deletes into the trash: restored on undo, or purged when made final', async () => {
    const { ops, live, trash } = fakeOps(tasks)
    const applied = await applyAction(resolveAction({ type: 'delete_task', ref: handle('a') }, ctx), ctx, ops)
    expect(trash.has('a')).toBe(true)
    await applied!.undo()
    expect(live.has('a')).toBe(true)
    const again = await applyAction(resolveAction({ type: 'delete_task', ref: handle('a') }, ctx), ctx, ops)
    await again!.finalize!()
    expect(trash.has('a')).toBe(false)
  })

  it('never touches an item it wasn’t shown', async () => {
    const { ops } = fakeOps(tasks)
    for (const action of [
      { type: 'update_task', ref: 'tzzzz', title: 'x' },
      { type: 'delete_task', ref: 'taaaa' }
    ] as AiAction[]) {
      const resolved = resolveAction(action, ctx)
      expect(resolved).toMatchObject({ ok: false, reason: 'not_found' })
      expect(await applyAction(resolved, ctx, ops)).toBeNull()
    }
    // Shown, but gone since.
    const gone = resolveAction({ type: 'delete_task', ref: handle('a') }, { ...ctx, tasks: [tasks[1]] })
    expect(gone.ok).toBe(false)
    expect(ops.removeTask).not.toHaveBeenCalled()
    expect(ops.updateTask).not.toHaveBeenCalled()
  })
})
