import { describe, expect, it } from 'vitest'
import {
  eventFromNew,
  eventSchema,
  noteSchema,
  type FocusSession,
  type Note,
  type Project,
  type Task
} from '@ekagram/contract'
import { dataToJson, sessionsToCsv, tasksToCsv } from './export'

function makeTask(overrides: Partial<Task>): Task {
  return {
    id: overrides.id ?? 't1',
    title: 'Task',
    dueDate: '2026-01-14',
    completed: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    estimatedPomodoros: 1,
    completedPomodoros: 0,
    priority: false,
    subtasks: [],
    recurrence: null,
    projectId: null,
    tags: [],
    order: 0,
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

function makeSession(overrides: Partial<FocusSession>): FocusSession {
  return {
    id: overrides.id ?? 's1',
    taskId: null,
    startedAt: '2026-01-14T09:00:00.000Z',
    durationSeconds: 1500,
    updatedAt: '2026-01-14T09:25:00.000Z',
    ...overrides
  }
}

function makeProject(overrides: Partial<Project>): Project {
  return {
    id: overrides.id ?? 'p1',
    name: 'Project',
    color: '#3555db',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

describe('tasksToCsv', () => {
  it('includes a header row and one row per task', () => {
    const csv = tasksToCsv([makeTask({ title: 'Write report' })], [])
    const lines = csv.split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toBe(
      'id,title,notes,dueDate,completed,createdAt,completedAt,estimatedPomodoros,completedPomodoros,priority,project,recurrence,subtasksDone'
    )
    expect(lines[1]).toContain('Write report')
  })

  it('resolves projectId to the project name', () => {
    const project = makeProject({ id: 'p1', name: 'Deep Work' })
    const csv = tasksToCsv([makeTask({ projectId: 'p1' })], [project])
    expect(csv).toContain('Deep Work')
  })

  it('escapes commas, quotes, and newlines in free-text fields', () => {
    const csv = tasksToCsv([makeTask({ title: 'Buy milk, eggs "please"' })], [])
    expect(csv).toContain('"Buy milk, eggs ""please"""')
  })

  it('summarizes subtask completion as done/total', () => {
    const task = makeTask({
      subtasks: [
        { id: 'a', title: 'a', completed: true },
        { id: 'b', title: 'b', completed: false }
      ]
    })
    const csv = tasksToCsv([task], [])
    expect(csv).toContain('1/2')
  })
})

describe('sessionsToCsv', () => {
  it('includes a header row and one row per session', () => {
    const csv = sessionsToCsv([makeSession({})], [])
    const lines = csv.split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toBe('id,taskId,taskTitle,startedAt,durationSeconds,eventId')
  })

  it('resolves taskId to the task title when the task still exists', () => {
    const task = makeTask({ id: 't1', title: 'Write report' })
    const csv = sessionsToCsv([makeSession({ taskId: 't1' })], [task])
    expect(csv).toContain('Write report')
  })

  it('leaves taskTitle blank for sessions with no linked task, or a since-deleted one', () => {
    const csv = sessionsToCsv([makeSession({ taskId: null }), makeSession({ id: 's2', taskId: 'gone' })], [])
    const lines = csv.split('\n').slice(1)
    expect(lines[0]).toBe('s1,,,2026-01-14T09:00:00.000Z,1500,')
    expect(lines[1]).toBe('s2,gone,,2026-01-14T09:00:00.000Z,1500,')
  })

  it('names the calendar event a session was time-blocked for', () => {
    const csv = sessionsToCsv([makeSession({ eventId: 'standup' })], [])
    expect(csv.split('\n')[1]).toBe('s1,,,2026-01-14T09:00:00.000Z,1500,standup')
  })
})

describe('dataToJson', () => {
  it('produces a parseable object with tasks, sessions, projects, notes, and an exportedAt timestamp', () => {
    const task = makeTask({})
    const session = makeSession({})
    const project = makeProject({})
    const note: Note = {
      id: 'n1',
      kind: 'sticky',
      title: '',
      body: '# Idea\n- **one**',
      color: '#ffd54f',
      pinned: true,
      taskId: task.id,
      eventId: null,
      order: 1,
      createdAt: '2026-01-14T09:00:00.000Z',
      updatedAt: '2026-01-14T09:00:00.000Z'
    }
    const event = eventFromNew(
      {
        title: 'Standup',
        allDay: false,
        start: '2026-10-05T09:00',
        end: '2026-10-05T09:15',
        timeZone: 'Europe/London',
        rrule: 'FREQ=DAILY'
      },
      'e1',
      '2026-01-14T09:00:00.000Z'
    )
    const parsed = JSON.parse(
      dataToJson({ tasks: [task], sessions: [session], projects: [project], notes: [note], events: [event] })
    )
    expect(parsed.tasks).toEqual([task])
    expect(parsed.sessions).toEqual([session])
    expect(parsed.projects).toEqual([project])
    // Every field, Markdown included, comes back as it went in.
    expect(noteSchema.array().parse(parsed.notes)).toEqual([note])
    expect(eventSchema.array().parse(parsed.events)).toEqual([event])
    expect(typeof parsed.exportedAt).toBe('string')
  })
})
