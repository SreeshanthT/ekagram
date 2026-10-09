import { describe, expect, it, vi } from 'vitest'
import type {
  AiAction,
  CalendarEvent,
  NewEvent,
  NewNote,
  NewTask,
  Note,
  Project,
  Task,
  TaskUpdate
} from '@ekagram/contract'
import {
  applyAction,
  canApply,
  eventChanges,
  newEventFrom,
  newTaskFrom,
  noteChanges,
  projectNamed,
  resolveAction,
  ruleFor,
  withDates,
  type ActionContext,
  type StoreOps
} from './agentActions'
import { buildWorkspace, handleFor } from './workspace'

const at = '2026-10-01T00:00:00.000Z'
const task = (id: string, over: Partial<Task> = {}): Task => ({
  id,
  title: `Task ${id}`,
  notes: undefined,
  dueDate: '2026-10-09',
  completed: false,
  createdAt: at,
  completedAt: null,
  estimatedPomodoros: 1,
  completedPomodoros: 0,
  priority: false,
  subtasks: [],
  recurrence: null,
  projectId: null,
  tags: [],
  order: 0,
  updatedAt: at,
  ...over
})
const event = (id: string, over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id,
  title: `Event ${id}`,
  notes: '',
  allDay: false,
  start: '2026-10-12T10:00',
  end: '2026-10-12T10:30',
  timeZone: 'Asia/Kolkata',
  rrule: null,
  exdates: [],
  recurringEventId: null,
  originalStart: null,
  reminders: [],
  color: null,
  projectId: null,
  createdAt: at,
  updatedAt: at,
  ...over
})
const note = (id: string, over: Partial<Note> = {}): Note =>
  ({
    id,
    kind: 'note',
    title: `Note ${id}`,
    body: 'Some text',
    color: null,
    pinned: false,
    taskId: null,
    eventId: null,
    order: 0,
    createdAt: at,
    updatedAt: at,
    ...over
  }) as Note
const project = (id: string, name: string): Project => ({ id, name, color: '#3355ee', createdAt: at, updatedAt: at })

/** The stores in memory; `failing` makes task updates fail (toasted, not thrown). */
function fakeOps(tasks: Task[], events: CalendarEvent[] = [], notes: Note[] = [], { failing = false } = {}) {
  const live = {
    task: new Map(tasks.map((t) => [t.id, { ...t }])),
    event: new Map(events.map((e) => [e.id, { ...e }])),
    note: new Map(notes.map((n) => [n.id, { ...n }]))
  }
  const trash = {
    task: new Map<string, Task>(),
    event: new Map<string, CalendarEvent>(),
    note: new Map<string, Note>()
  }
  let n = 0
  const ops: StoreOps = {
    addTasks: vi.fn(async (inputs: NewTask[]) =>
      inputs.map((input) => {
        const created = task(`new${++n}`, { ...input, projectId: input.projectId ?? null } as Partial<Task>)
        live.task.set(created.id, created)
        return created
      })
    ),
    updateTask: vi.fn(async (id: string, updates: TaskUpdate) => {
      if (!failing) live.task.set(id, { ...live.task.get(id)!, ...updates })
    }),
    toggleComplete: vi.fn(async (id: string) => {
      const t = live.task.get(id)!
      live.task.set(id, { ...t, completed: !t.completed })
    }),
    removeTask: vi.fn(async (id: string) => {
      const t = live.task.get(id)
      if (!t) return undefined
      live.task.delete(id)
      trash.task.set(id, t)
      return t
    }),
    restoreTask: vi.fn(async (id: string) => {
      live.task.set(id, trash.task.get(id)!)
      trash.task.delete(id)
    }),
    purgeTask: vi.fn(async (id: string) => void trash.task.delete(id)),
    getTask: (id) => live.task.get(id),
    addEvent: vi.fn(async (input: NewEvent) => {
      const created = event(`ev${++n}`, input as Partial<CalendarEvent>)
      live.event.set(created.id, created)
      return created
    }),
    updateEvent: vi.fn(async (id, updates) => {
      live.event.set(id, { ...live.event.get(id)!, ...updates } as CalendarEvent)
      return true
    }),
    removeEvent: vi.fn(async (id) => {
      trash.event.set(id, live.event.get(id)!)
      live.event.delete(id)
    }),
    restoreEvent: vi.fn(async (id) => {
      live.event.set(id, trash.event.get(id)!)
      return true
    }),
    getEvent: (id) => live.event.get(id),
    addNote: vi.fn(async (input: NewNote) => {
      const created = note(`no${++n}`, input as Partial<Note>)
      live.note.set(created.id, created)
      return created
    }),
    updateNote: vi.fn(async (id, updates) => void live.note.set(id, { ...live.note.get(id)!, ...updates } as Note)),
    removeNote: vi.fn(async (id) => {
      trash.note.set(id, live.note.get(id)!)
      live.note.delete(id)
    }),
    restoreNote: vi.fn(async (id) => {
      live.note.set(id, trash.note.get(id)!)
      return true
    }),
    getNote: (id) => live.note.get(id)
  }
  return { ops, live, trash }
}

const tasks = [
  task('a', { title: 'Write report', priority: true }),
  task('b', { title: 'Call Sam', dueDate: '2026-10-01' }),
  task('c', { title: 'Standup', recurrence: { type: 'daily' } })
]
const events = [
  event('sync', {
    title: 'Team sync',
    rrule: 'FREQ=WEEKLY;BYDAY=MO',
    start: '2026-09-07T10:00',
    end: '2026-09-07T10:30'
  }),
  event('dentist', { title: 'Dentist', start: '2026-10-14T16:00', end: '2026-10-14T17:00' }),
  event('override', { title: 'Team sync (moved)', recurringEventId: 'sync', originalStart: '2026-10-12T10:00' }),
  event('old', { title: 'Long ago', start: '2025-01-01T10:00', end: '2025-01-01T11:00' }),
  event('holiday', { title: 'Holiday', allDay: true, start: '2026-10-20', end: '2026-10-22' })
]
const notes = [
  note('trip', { title: 'Trip', body: '- Tickets', updatedAt: '2026-10-08T00:00:00.000Z' }),
  note('ideas', { title: 'Ideas' })
]
const projects = [project('p1', 'Work')]
const ws = buildWorkspace({
  tasks,
  events,
  notes,
  projects,
  today: '2026-10-09',
  timeZone: 'Asia/Kolkata',
  openNoteId: 'trip'
})
const ctx: ActionContext = {
  handles: ws.handles,
  tasks,
  events,
  notes,
  projects,
  today: '2026-10-09',
  timeZone: 'Asia/Kolkata'
}
/** The handle the workspace gave a record. */
const handle = (id: string) => [...ws.handles].find(([, target]) => target.id === id)![0]

describe('the workspace the assistant is shown', () => {
  it('lists tasks, events (a series once, overrides not) and notes under handles, never ids', () => {
    expect(ws.text).toContain('Projects: “Work”')
    expect(ws.text).toContain(`${handle('a')} “Write report” · due 2026-10-09 · priority`)
    expect(ws.text).toContain(`${handle('b')} “Call Sam” · due 2026-10-01 (overdue)`)
    expect(ws.text).toContain(`${handle('sync')} “Team sync” · from Mon 2026-09-07 10:00–10:30 · repeats weekly`)
    expect(ws.text).toContain(`${handle('dentist')} “Dentist” · Wed 2026-10-14 16:00–17:00`)
    expect(ws.text).toContain(`${handle('holiday')} “Holiday” · Tue 2026-10-20 all day`)
    expect(ws.text).not.toContain('moved')
    expect(ws.text).not.toContain('Long ago')
    expect(handle('sync')).toMatch(/^e[0-9a-z]{4,7}$/)
    expect(handle('ideas')).toMatch(/^n[0-9a-z]{4,7}$/)
  })

  it('shows the open note in full, as "this note"', () => {
    expect(ws.text).toContain(
      `Open note (the one they're looking at; "this note" means it): ${handle('trip')} “Trip”\n- Tickets`
    )
    // Not listed again with the others.
    expect(ws.text.split(handle('trip')).length).toBe(2)
  })

  it('gives an item the same handle every time, whatever else is shown', () => {
    const later = buildWorkspace({
      tasks: [task('z', { priority: true }), ...tasks.slice(1)],
      projects,
      today: '2026-10-10'
    })
    expect([...later.handles].find(([, t]) => t.id === 'b')![0]).toBe(handle('b'))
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

describe('days and times as said', () => {
  it('works them out, and says which it couldn’t', () => {
    expect(withDates({ type: 'create_task', title: 'x', dueDate: 'next Monday' }, '2026-10-09')).toEqual({
      action: { type: 'create_task', title: 'x', dueDate: '2026-10-12' }
    })
    expect(
      withDates({ type: 'create_event', title: 'x', date: 'tomorrow', start: '5pm', end: 'whenever' }, '2026-10-09')
    ).toEqual({
      // Left empty, to be filled in on the card (which can't be applied until it is).
      action: { type: 'create_event', title: 'x', date: '2026-10-10', start: '17:00', end: '' },
      unclear: { end: 'whenever' }
    })
    const unclearStart = withDates(
      { type: 'create_event', title: 'Dentist', date: 'tomorrow', start: '3 in the afternoon' },
      '2026-10-09'
    )
    expect(canApply(resolveAction(unclearStart.action, ctx))).toBe(false)
    expect(canApply(resolveAction({ ...unclearStart.action, start: '15:00' } as AiAction, ctx))).toBe(true)
  })
})

describe('task actions', () => {
  it('creates a task due today by default, in a project named like one of the person’s', async () => {
    const action: AiAction = { type: 'create_task', title: 'Plan trip', subtasks: ['Book'], project: ' work ' }
    expect(newTaskFrom(action, ctx)).toMatchObject({
      dueDate: '2026-10-09',
      projectId: 'p1',
      subtasks: [{ title: 'Book' }]
    })
    expect(projectNamed('Nope', projects)).toBeNull()
    const { ops, live } = fakeOps(tasks)
    const applied = await applyAction(resolveAction(action, ctx), ctx, ops)
    expect([...live.task.values()].map((t) => t.title)).toContain('Plan trip')
    await applied!.undo()
    expect([...live.task.values()].map((t) => t.title)).not.toContain('Plan trip')
  })

  it('changes a task, puts it back on undo, and drops no-op fields', async () => {
    const action: AiAction = {
      type: 'update_task',
      ref: handle('b'),
      title: 'Call Sam',
      dueDate: '2026-10-16',
      completed: true
    }
    const resolved = resolveAction(action, ctx)
    expect(resolved.action).toEqual({ type: 'update_task', ref: handle('b'), dueDate: '2026-10-16', completed: true })
    const { ops, live } = fakeOps(tasks)
    const applied = await applyAction(resolved, ctx, ops)
    expect(live.task.get('b')).toMatchObject({ dueDate: '2026-10-16', completed: true })
    await applied!.undo()
    expect(live.task.get('b')).toMatchObject({ dueDate: '2026-10-01', completed: false })
  })

  it('reports a change that didn’t land as not done', async () => {
    const { ops } = fakeOps(tasks, [], [], { failing: true })
    const resolved = resolveAction({ type: 'update_task', ref: handle('b'), dueDate: '2026-10-16' }, ctx)
    expect(await applyAction(resolved, ctx, ops)).toBeNull()
  })

  it('leaves completing a repeating task to the task list, and won’t apply an emptied title', () => {
    expect(resolveAction({ type: 'update_task', ref: handle('c'), completed: true }, ctx)).toMatchObject({
      reason: 'repeating'
    })
    expect(canApply(resolveAction({ type: 'update_task', ref: handle('a'), title: '  ' }, ctx))).toBe(false)
  })

  it('deletes into the trash: restored on undo, or purged when made final', async () => {
    const { ops, live, trash } = fakeOps(tasks)
    const applied = await applyAction(resolveAction({ type: 'delete_task', ref: handle('a') }, ctx), ctx, ops)
    await applied!.undo()
    expect(live.task.has('a')).toBe(true)
    const again = await applyAction(resolveAction({ type: 'delete_task', ref: handle('a') }, ctx), ctx, ops)
    await again!.finalize!()
    expect(trash.task.has('a')).toBe(false)
  })
})

describe('event actions', () => {
  it('creates events in the person’s zone: timed (an hour by default), all day, repeating', () => {
    expect(newEventFrom({ type: 'create_event', title: 'Call', date: '2026-10-12', start: '17:00' }, ctx)).toEqual({
      title: 'Call',
      allDay: false,
      start: '2026-10-12T17:00',
      end: '2026-10-12T18:00',
      timeZone: 'Asia/Kolkata'
    })
    expect(
      newEventFrom({ type: 'create_event', title: 'Late', date: '2026-10-12', start: '23:30', end: '00:30' }, ctx)
    ).toMatchObject({ start: '2026-10-12T23:30', end: '2026-10-13T00:30' })
    expect(newEventFrom({ type: 'create_event', title: 'Off', date: '2026-10-20' }, ctx)).toMatchObject({
      allDay: true,
      start: '2026-10-20',
      end: '2026-10-21'
    })
    expect(
      newEventFrom(
        {
          type: 'create_event',
          title: 'Sync',
          date: '2026-10-12',
          start: '10:00',
          end: '10:30',
          repeat: 'weekly',
          reminderMinutes: 10
        },
        ctx
      )
    ).toMatchObject({ rrule: 'FREQ=WEEKLY;BYDAY=MO', reminders: [10] })
    expect(ruleFor('weekdays', '2026-10-12')).toBe('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR')
    expect(ruleFor('monthly', '2026-10-31')).toBe('FREQ=MONTHLY;BYMONTHDAY=31')
    expect(canApply(resolveAction({ type: 'create_event', title: 'No day', date: '' }, ctx))).toBe(false)
  })

  it('moves an event keeping its length, or makes it all day', () => {
    const dentist = events[1]
    expect(eventChanges({ type: 'update_event', ref: 'x', start: '09:00' }, dentist)).toEqual({
      allDay: false,
      start: '2026-10-14T09:00',
      end: '2026-10-14T10:00'
    })
    expect(eventChanges({ type: 'update_event', ref: 'x', date: '2026-10-15' }, dentist)).toMatchObject({
      start: '2026-10-15T16:00',
      end: '2026-10-15T17:00'
    })
    expect(eventChanges({ type: 'update_event', ref: 'x', allDay: true }, dentist)).toEqual({
      allDay: true,
      start: '2026-10-14',
      end: '2026-10-15'
    })
    // A two-day all-day event moved keeps its two days.
    expect(eventChanges({ type: 'update_event', ref: 'x', date: '2026-11-01' }, events[4])).toMatchObject({
      start: '2026-11-01',
      end: '2026-11-03'
    })
  })

  it('moves a repeating series with its exceptions and changed days, as the calendar does', async () => {
    const series = event('standup', {
      title: 'Standup',
      rrule: 'FREQ=DAILY',
      start: '2026-10-05T09:00',
      end: '2026-10-05T09:15',
      exdates: ['2026-10-12T09:00']
    })
    const changed = event('standup-14', {
      title: 'Standup',
      recurringEventId: 'standup',
      originalStart: '2026-10-14T09:00',
      start: '2026-10-14T11:00',
      end: '2026-10-14T11:15'
    })
    const all = [series, changed]
    const w = buildWorkspace({ tasks: [], events: all, projects: [], today: '2026-10-09', timeZone: 'Asia/Kolkata' })
    const c: ActionContext = { ...ctx, handles: w.handles, events: all }
    const ref = [...w.handles].find(([, t]) => t.id === 'standup')![0]
    const { ops, live } = fakeOps([], all)
    const applied = await applyAction(resolveAction({ type: 'update_event', ref, start: '10:00' }, c), c, ops)
    expect(live.event.get('standup')).toMatchObject({
      start: '2026-10-05T10:00',
      end: '2026-10-05T10:15',
      exdates: ['2026-10-12T10:00']
    })
    expect(live.event.get('standup-14')).toMatchObject({ originalStart: '2026-10-14T10:00' })
    await applied!.undo()
    expect(live.event.get('standup')).toMatchObject({ start: '2026-10-05T09:00', exdates: ['2026-10-12T09:00'] })
    expect(live.event.get('standup-14')).toMatchObject({ originalStart: '2026-10-14T09:00' })
  })

  it('shows and moves times in the person’s zone', async () => {
    const ny = event('ny', {
      title: 'NY call',
      start: '2026-10-12T10:00',
      end: '2026-10-12T10:30',
      timeZone: 'America/New_York'
    })
    const w = buildWorkspace({ tasks: [], events: [ny], projects: [], today: '2026-10-09', timeZone: 'Asia/Kolkata' })
    // 10:00 in New York is 19:30 in Kolkata.
    expect(w.text).toContain('“NY call” · Mon 2026-10-12 19:30–20:00')
    const c: ActionContext = { ...ctx, handles: w.handles, events: [ny] }
    const ref = [...w.handles].find(([, t]) => t.id === 'ny')![0]
    const { ops, live } = fakeOps([], [ny])
    await applyAction(resolveAction({ type: 'update_event', ref, start: '20:00' }, c), c, ops)
    expect(live.event.get('ny')).toMatchObject({
      start: '2026-10-12T20:00',
      end: '2026-10-12T20:30',
      timeZone: 'Asia/Kolkata'
    })
    // A repeating one kept elsewhere is left to the calendar.
    const series = { ...ny, id: 'nys', rrule: 'FREQ=WEEKLY;BYDAY=MO' }
    const w2 = buildWorkspace({
      tasks: [],
      events: [series],
      projects: [],
      today: '2026-10-09',
      timeZone: 'Asia/Kolkata'
    })
    const c2: ActionContext = { ...ctx, handles: w2.handles, events: [series] }
    expect(resolveAction({ type: 'update_event', ref: [...w2.handles.keys()][0], start: '21:00' }, c2)).toMatchObject({
      reason: 'other_zone'
    })
  })

  it('leaves out series that have ended, and puts what’s coming first', () => {
    const ended = event('ended', {
      title: 'Old class',
      rrule: 'FREQ=WEEKLY;UNTIL=20250101T000000Z',
      start: '2024-01-01T10:00'
    })
    const w = buildWorkspace({
      tasks: [],
      events: [ended, ...events],
      projects: [],
      today: '2026-10-09',
      timeZone: 'Asia/Kolkata'
    })
    expect(w.text).not.toContain('Old class')
    expect(w.text.indexOf('Dentist')).toBeLessThan(w.text.indexOf('Team sync'))
  })

  it('leaves a repeating event’s days to the calendar, but moves its time', () => {
    expect(resolveAction({ type: 'update_event', ref: handle('sync'), date: '2026-10-13' }, ctx)).toMatchObject({
      reason: 'repeating_event_day'
    })
    expect(resolveAction({ type: 'update_event', ref: handle('sync'), start: '11:00' }, ctx).ok).toBe(true)
  })

  it('applies and undoes each: create, change, delete', async () => {
    const { ops, live } = fakeOps(tasks, events, notes)
    const created = await applyAction(
      resolveAction({ type: 'create_event', title: 'Call', date: '2026-10-12', start: '17:00' }, ctx),
      ctx,
      ops
    )
    expect([...live.event.values()].map((e) => e.title)).toContain('Call')
    await created!.undo()
    expect([...live.event.values()].map((e) => e.title)).not.toContain('Call')

    const moved = await applyAction(
      resolveAction({ type: 'update_event', ref: handle('dentist'), start: '09:00' }, ctx),
      ctx,
      ops
    )
    expect(live.event.get('dentist')).toMatchObject({ start: '2026-10-14T09:00' })
    await moved!.undo()
    expect(live.event.get('dentist')).toMatchObject({ start: '2026-10-14T16:00', end: '2026-10-14T17:00' })

    const deleted = await applyAction(resolveAction({ type: 'delete_event', ref: handle('dentist') }, ctx), ctx, ops)
    expect(live.event.has('dentist')).toBe(false)
    await deleted!.undo()
    expect(live.event.has('dentist')).toBe(true)
  })
})

describe('note actions', () => {
  it('adds to the end of a note, or replaces its text', () => {
    expect(noteChanges({ type: 'update_note', ref: 'x', append: '- Snacks' }, notes[0])).toEqual({
      body: '- Tickets\n\n- Snacks'
    })
    expect(noteChanges({ type: 'update_note', ref: 'x', append: 'First' }, note('e', { body: '' }))).toEqual({
      body: 'First'
    })
    expect(noteChanges({ type: 'update_note', ref: 'x', body: 'New' }, notes[0])).toEqual({ body: 'New' })
    expect(canApply(resolveAction({ type: 'update_note', ref: handle('trip'), append: '  ' }, ctx))).toBe(false)
  })

  it('makes a note with only a title, won’t grow a note past its limit, and saves typing waiting first', async () => {
    expect(canApply(resolveAction({ type: 'create_note', title: 'Gift ideas' } as AiAction, ctx))).toBe(true)
    const full = note('full', { body: 'x'.repeat(50_000) })
    const w = buildWorkspace({ tasks: [], notes: [full], projects: [], today: '2026-10-09' })
    const c: ActionContext = { ...ctx, handles: w.handles, notes: [full] }
    expect(resolveAction({ type: 'update_note', ref: [...w.handles.keys()][0], append: 'more' }, c)).toMatchObject({
      reason: 'note_too_long'
    })
    const { ops } = fakeOps(tasks, events, notes)
    const flushed: string[] = []
    ops.beforeNoteChange = (id) => flushed.push(id)
    await applyAction(resolveAction({ type: 'update_note', ref: handle('trip'), append: '- Snacks' }, ctx), ctx, ops)
    expect(flushed).toEqual(['trip'])
  })

  it('won’t apply a change that changes nothing, or an emptied day', () => {
    expect(canApply(resolveAction({ type: 'update_task', ref: handle('a'), title: 'Write report' }, ctx))).toBe(false)
    expect(canApply(resolveAction({ type: 'update_task', ref: handle('a'), dueDate: '' }, ctx))).toBe(false)
    expect(canApply(resolveAction({ type: 'update_event', ref: handle('dentist') }, ctx))).toBe(false)
  })

  it('applies and undoes each: create, add to, delete', async () => {
    const { ops, live } = fakeOps(tasks, events, notes)
    const created = await applyAction(
      resolveAction({ type: 'create_note', title: 'Packing', body: '- Water' }, ctx),
      ctx,
      ops
    )
    expect([...live.note.values()].map((n) => n.title)).toContain('Packing')
    await created!.undo()
    expect([...live.note.values()].map((n) => n.title)).not.toContain('Packing')

    const added = await applyAction(
      resolveAction({ type: 'update_note', ref: handle('trip'), append: '- Snacks' }, ctx),
      ctx,
      ops
    )
    expect(live.note.get('trip')?.body).toBe('- Tickets\n\n- Snacks')
    await added!.undo()
    expect(live.note.get('trip')?.body).toBe('- Tickets')

    const deleted = await applyAction(resolveAction({ type: 'delete_note', ref: handle('ideas') }, ctx), ctx, ops)
    expect(live.note.has('ideas')).toBe(false)
    await deleted!.undo()
    expect(live.note.has('ideas')).toBe(true)
  })
})

describe('safety', () => {
  it('never touches an item it wasn’t shown, or of another kind', async () => {
    const { ops } = fakeOps(tasks, events, notes)
    for (const action of [
      { type: 'update_task', ref: 'tzzzz', title: 'x' },
      { type: 'delete_event', ref: handle('a') },
      { type: 'delete_note', ref: handle('sync') },
      { type: 'delete_event', ref: 'eqqqq' }
    ] as AiAction[]) {
      const resolved = resolveAction(action, ctx)
      expect(resolved).toMatchObject({ ok: false, reason: 'not_found' })
      expect(await applyAction(resolved, ctx, ops)).toBeNull()
    }
    expect(ops.removeTask).not.toHaveBeenCalled()
    expect(ops.removeEvent).not.toHaveBeenCalled()
    expect(ops.removeNote).not.toHaveBeenCalled()
  })
})
