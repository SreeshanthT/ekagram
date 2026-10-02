import { describe, expect, it } from 'vitest'
import {
  LIMIT_CATALOG,
  LIMIT_KEYS,
  isValidLimitValue,
  planLimitsPatchSchema,
  DEFAULT_SETTINGS,
  SETTINGS_LIMITS,
  completeRecurringSchema,
  idSchema,
  isoDateSchema,
  newProjectSchema,
  newSavedFilterSchema,
  newTaskSchema,
  recurrenceRuleSchema,
  settingsSchema,
  taskSchema,
  taskUpdateSchema,
  type Task
} from './index'

const validTask: Task = {
  id: 't1',
  title: 'Write report',
  dueDate: '2026-09-25',
  completed: false,
  createdAt: '2026-09-25T10:00:00.000Z',
  completedAt: null,
  estimatedPomodoros: 2,
  completedPomodoros: 0,
  priority: false,
  subtasks: [],
  recurrence: null,
  projectId: null,
  tags: [],
  order: 0,
  updatedAt: '2026-09-25T10:00:00.000Z'
}

describe('common fields', () => {
  it('trims ids and rejects blank ones', () => {
    expect(idSchema.parse('  abc  ')).toBe('abc')
    expect(idSchema.safeParse('   ').success).toBe(false)
    expect(idSchema.safeParse('x'.repeat(201)).success).toBe(false)
  })

  it('only accepts real YYYY-MM-DD calendar dates', () => {
    expect(isoDateSchema.safeParse('2026-09-25').success).toBe(true)
    expect(isoDateSchema.safeParse('2028-02-29').success).toBe(true)
    expect(isoDateSchema.safeParse('2026-02-30').success).toBe(false)
    expect(isoDateSchema.safeParse('2027-02-29').success).toBe(false)
    expect(isoDateSchema.safeParse('2026-9-25').success).toBe(false)
    expect(isoDateSchema.safeParse('2026-09-25T00:00:00Z').success).toBe(false)
  })
})

describe('task schemas', () => {
  it('accepts a complete task', () => {
    expect(taskSchema.parse(validTask)).toEqual(validTask)
  })

  it('requires only title and dueDate for a new task, and trims the title', () => {
    expect(newTaskSchema.parse({ title: '  Plan  ', dueDate: '2026-09-25' })).toEqual({
      title: 'Plan',
      dueDate: '2026-09-25'
    })
    expect(newTaskSchema.safeParse({ title: 'Plan' }).success).toBe(false)
    expect(newTaskSchema.safeParse({ title: '   ', dueDate: '2026-09-25' }).success).toBe(false)
  })

  it('enforces pomodoro, subtask and tag bounds', () => {
    const base = { title: 'A', dueDate: '2026-09-25' }
    expect(newTaskSchema.safeParse({ ...base, estimatedPomodoros: 0 }).success).toBe(false)
    expect(newTaskSchema.safeParse({ ...base, estimatedPomodoros: 100 }).success).toBe(false)
    expect(newTaskSchema.safeParse({ ...base, estimatedPomodoros: 1.5 }).success).toBe(false)
    expect(newTaskSchema.safeParse({ ...base, tags: Array(21).fill('t') }).success).toBe(false)
    expect(newTaskSchema.safeParse({ ...base, tags: ['x'.repeat(51)] }).success).toBe(false)
  })

  it('requires intervalDays for custom recurrence only', () => {
    expect(recurrenceRuleSchema.safeParse({ type: 'custom' }).success).toBe(false)
    expect(recurrenceRuleSchema.safeParse({ type: 'custom', intervalDays: 3 }).success).toBe(true)
    expect(recurrenceRuleSchema.safeParse({ type: 'weekly' }).success).toBe(true)
    expect(recurrenceRuleSchema.safeParse({ type: 'yearly' }).success).toBe(false)
  })

  it('treats every field of a task update as optional but never accepts id, createdAt or updatedAt', () => {
    expect(taskUpdateSchema.parse({})).toEqual({})
    expect(taskUpdateSchema.parse({ completed: true })).toEqual({ completed: true })
    // Unknown keys are stripped rather than applied.
    expect(taskUpdateSchema.parse({ id: 'other', createdAt: 'x', updatedAt: 'x', title: 'B' })).toEqual({ title: 'B' })
    expect(taskUpdateSchema.safeParse({ order: Number.POSITIVE_INFINITY }).success).toBe(false)
  })

  it('requires completedAt to be an ISO date-time', () => {
    expect(taskUpdateSchema.safeParse({ completedAt: '2026-01-14T10:00:00.000Z' }).success).toBe(true)
    expect(taskUpdateSchema.safeParse({ completedAt: null }).success).toBe(true)
    expect(taskUpdateSchema.safeParse({ completedAt: 'yesterday' }).success).toBe(false)
  })

  it('validates the recurring-completion payload including the next occurrence', () => {
    const ok = { id: 't1', completedAt: '2026-09-25T10:00:00Z', nextOccurrence: { title: 'A', dueDate: '2026-09-26' } }
    expect(completeRecurringSchema.safeParse(ok).success).toBe(true)
    expect(completeRecurringSchema.safeParse({ ...ok, nextOccurrence: { title: 'A' } }).success).toBe(false)
  })
})

describe('project and filter schemas', () => {
  it('requires a 6-digit hex project color', () => {
    expect(newProjectSchema.safeParse({ name: 'Work', color: '#1a2B3c' }).success).toBe(true)
    expect(newProjectSchema.safeParse({ name: 'Work', color: '#abc' }).success).toBe(false)
    expect(newProjectSchema.safeParse({ name: 'Work', color: 'red' }).success).toBe(false)
  })

  it('requires at least one tag in a saved filter', () => {
    expect(newSavedFilterSchema.safeParse({ name: 'Urgent', tags: [] }).success).toBe(false)
    expect(newSavedFilterSchema.safeParse({ name: 'Urgent', tags: ['urgent'] }).success).toBe(true)
  })
})

describe('settings schema', () => {
  it('accepts the defaults', () => {
    expect(settingsSchema.parse(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS)
  })

  it('enforces SETTINGS_LIMITS at both ends', () => {
    const { min, max } = SETTINGS_LIMITS.workDurationMin
    expect(settingsSchema.safeParse({ ...DEFAULT_SETTINGS, workDurationMin: min }).success).toBe(true)
    expect(settingsSchema.safeParse({ ...DEFAULT_SETTINGS, workDurationMin: max }).success).toBe(true)
    expect(settingsSchema.safeParse({ ...DEFAULT_SETTINGS, workDurationMin: max + 1 }).success).toBe(false)
    expect(settingsSchema.safeParse({ ...DEFAULT_SETTINGS, ambientVolume: 1.01 }).success).toBe(false)
  })

  it('rejects unknown enum values', () => {
    expect(settingsSchema.safeParse({ ...DEFAULT_SETTINGS, ambientSound: 'thunder' }).success).toBe(false)
    expect(settingsSchema.safeParse({ ...DEFAULT_SETTINGS, countMode: 'sideways' }).success).toBe(false)
  })
})

describe('plan limits', () => {
  it('gives every limit defaults that fit its kind', () => {
    for (const key of LIMIT_KEYS) {
      for (const plan of ['free', 'pro'] as const) {
        expect(isValidLimitValue(key, LIMIT_CATALOG[key].defaults[plan]), `${key} ${plan}`).toBe(true)
      }
    }
  })

  it('accepts a partial update and rejects values of the wrong kind or unknown keys', () => {
    expect(planLimitsPatchSchema.safeParse({ 'projects.active': 10, 'tasks.active': null }).success).toBe(true)
    expect(planLimitsPatchSchema.safeParse({ 'ads.shown': false }).success).toBe(true)
    expect(planLimitsPatchSchema.safeParse({ 'projects.active': false }).success).toBe(false)
    expect(planLimitsPatchSchema.safeParse({ 'ads.shown': null }).success).toBe(false)
    expect(planLimitsPatchSchema.safeParse({ 'projects.active': 1.5 }).success).toBe(false)
    expect(planLimitsPatchSchema.safeParse({ 'no.such.limit': 1 }).success).toBe(false)
  })
})

describe('account failures', () => {
  it('maps Better Auth codes first, then statuses', async () => {
    const { authFailure } = await import('./auth-failures')
    expect(authFailure(403, 'EMAIL_NOT_VERIFIED')).toBe('email_not_verified')
    expect(authFailure(422, 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL')).toBe('email_taken')
    expect(authFailure(401, undefined)).toBe('invalid_credentials')
    expect(authFailure(429, undefined)).toBe('rate_limited')
    expect(authFailure(400, 'INVALID_TOKEN')).toBe('invalid_input')
    expect(authFailure(502, undefined)).toBe('unavailable')
  })
})
