import { describe, expect, it, vi } from 'vitest'
import type { AiAction, NewTask, Project, Task, TaskUpdate } from '@ekagram/contract'
import { applyAction, newTaskFrom, projectNamed, resolveAction, type ActionContext, type TaskOps } from './agentActions'
import { buildWorkspace } from './workspace'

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

/** A task store in memory, recording what was done. */
function fakeOps(tasks: Task[]) {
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
    updateTask: vi.fn(async (id: string, updates: TaskUpdate) => void live.set(id, { ...live.get(id)!, ...updates })),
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
    purgeTask: vi.fn(async (id: string) => void trash.delete(id))
  }
  return { ops, live, trash }
}

const tasks = [
  task('a', { title: 'Write report', priority: true }),
  task('b', { title: 'Call Sam', dueDate: '2026-10-01' })
]
const projects = [project('p1', 'Work')]
const ws = buildWorkspace({ tasks, projects, today: '2026-10-09' })
const ctx: ActionContext = { handles: ws.handles, tasks, projects, today: '2026-10-09' }

describe('the workspace the assistant is shown', () => {
  it('lists open tasks under handles, most relevant first, never by id', () => {
    expect(ws.text).toContain('Projects: “Work”')
    expect(ws.text).toMatch(/t1 “Write report” · due 2026-10-09 · priority/)
    expect(ws.text).toMatch(/t2 “Call Sam” · due 2026-10-01 \(overdue\)/)
    expect(ws.text).not.toMatch(/\ba\b.*\bb\b/)
    expect(ws.handles.get('t2')).toEqual({ kind: 'task', id: 'b' })
  })

  it('stays within its size, saying what was left out', () => {
    const many = Array.from({ length: 300 }, (_, i) => task(`x${i}`, { title: `A fairly long task title number ${i}` }))
    const small = buildWorkspace({ tasks: many, projects: [], today: '2026-10-09', maxLength: 2000 })
    expect(small.text.length).toBeLessThanOrEqual(2000)
    expect(small.text).toMatch(/and \d+ more not shown/)
    expect(small.handles.size).toBeLessThan(300)
  })
})

describe('the assistant’s actions', () => {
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
    const undo = await applyAction(resolveAction(action, ctx), ctx, ops)
    expect([...live.values()].map((t) => t.title)).toContain('Plan trip')
    await undo!()
    expect([...live.values()].map((t) => t.title)).not.toContain('Plan trip')
    expect(ops.purgeTask).toHaveBeenCalled()
  })

  it('changes a task it was shown, and puts it back on undo', async () => {
    const action: AiAction = {
      type: 'update_task',
      ref: 't2',
      dueDate: '2026-10-16',
      completed: true,
      notes: 'Ask about Q4'
    }
    const { ops, live } = fakeOps(tasks)
    const undo = await applyAction(resolveAction(action, ctx), ctx, ops)
    expect(live.get('b')).toMatchObject({ dueDate: '2026-10-16', completed: true, notes: 'Ask about Q4' })
    await undo!()
    expect(live.get('b')).toMatchObject({ dueDate: '2026-10-01', completed: false, notes: '' })
  })

  it('deletes into the trash, restored on undo', async () => {
    const { ops, live, trash } = fakeOps(tasks)
    const undo = await applyAction(resolveAction({ type: 'delete_task', ref: 't1' }, ctx), ctx, ops)
    expect(trash.has('a')).toBe(true)
    await undo!()
    expect(live.has('a')).toBe(true)
  })

  it('never touches an item it wasn’t shown', async () => {
    const { ops } = fakeOps(tasks)
    for (const action of [
      { type: 'update_task', ref: 't9', title: 'x' },
      { type: 'delete_task', ref: 't3' }
    ] as AiAction[]) {
      const resolved = resolveAction(action, ctx)
      expect(resolved).toMatchObject({ ok: false, reason: 'not_found' })
      expect(await applyAction(resolved, ctx, ops)).toBeNull()
    }
    // Shown, but gone since.
    const gone = resolveAction({ type: 'delete_task', ref: 't1' }, { ...ctx, tasks: [tasks[1]] })
    expect(gone.ok).toBe(false)
    expect(ops.removeTask).not.toHaveBeenCalled()
    expect(ops.updateTask).not.toHaveBeenCalled()
  })
})
