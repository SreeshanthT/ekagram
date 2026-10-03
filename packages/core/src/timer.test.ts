import { describe, expect, it } from 'vitest'
import { TimerMachine, phaseDurationSeconds, type TimerSettings } from './timer'

const SETTINGS: TimerSettings = {
  workDurationMin: 25,
  shortBreakDurationMin: 5,
  longBreakDurationMin: 15,
  sessionsBeforeLongBreak: 2,
  countMode: 'countdown'
}
const T0 = Date.UTC(2026, 0, 14, 9, 0, 0)
const sec = (s: number) => T0 + s * 1000

describe('phaseDurationSeconds', () => {
  it('converts each phase’s minutes to seconds', () => {
    expect(phaseDurationSeconds('work', SETTINGS)).toBe(1500)
    expect(phaseDurationSeconds('shortBreak', SETTINGS)).toBe(300)
    expect(phaseDurationSeconds('longBreak', SETTINGS)).toBe(900)
  })
})

describe('TimerMachine', () => {
  it('starts idle on a full work phase', () => {
    expect(new TimerMachine(SETTINGS).getState(T0)).toEqual({
      status: 'idle',
      phase: 'work',
      mode: 'countdown',
      displaySeconds: 1500,
      durationSeconds: 1500,
      sessionsCompleted: 0,
      linkedTaskId: null,
      linkedEventId: null
    })
  })

  it('derives the countdown from timestamps, rounding partial seconds up', () => {
    const m = new TimerMachine(SETTINGS)
    m.start('task-1', SETTINGS, T0)
    expect(m.getState(sec(10)).displaySeconds).toBe(1490)
    expect(m.getState(sec(10.2)).displaySeconds).toBe(1490)
    expect(m.getState(sec(2000)).displaySeconds).toBe(0)
  })

  it('freezes while paused and resumes from where it stopped', () => {
    const m = new TimerMachine(SETTINGS)
    m.start(null, SETTINGS, T0)
    expect(m.pause(sec(100))).toBe(true)
    expect(m.getState(sec(500)).displaySeconds).toBe(1400)
    expect(m.resume(sec(500))).toBe(true)
    expect(m.getState(sec(550)).displaySeconds).toBe(1350)
  })

  it('ignores pause when not running and resume when not paused', () => {
    const m = new TimerMachine(SETTINGS)
    expect(m.pause(T0)).toBe(false)
    m.start(null, SETTINGS, T0)
    expect(m.resume(sec(1))).toBe(false)
  })

  it('reports the phase as due exactly when a running countdown reaches zero', () => {
    const m = new TimerMachine(SETTINGS)
    m.start(null, SETTINGS, T0)
    expect(m.isPhaseDue(sec(1499))).toBe(false)
    expect(m.isPhaseDue(sec(1500))).toBe(true)
    m.pause(sec(1500))
    expect(m.isPhaseDue(sec(1600))).toBe(false)
  })

  it('logs a focus session for work phases and cycles short → long breaks', () => {
    const m = new TimerMachine(SETTINGS)
    m.start('task-1', SETTINGS, T0)

    const first = m.completePhase(SETTINGS, sec(1500))
    expect(first).toEqual({
      event: { completedPhase: 'work', nextPhase: 'shortBreak', linkedTaskId: 'task-1' },
      focus: { taskId: 'task-1', eventId: null, startedAt: new Date(T0).toISOString(), durationSeconds: 1500 }
    })

    const afterBreak = m.completePhase(SETTINGS, sec(1800))
    expect(afterBreak).toEqual({
      event: { completedPhase: 'shortBreak', nextPhase: 'work', linkedTaskId: 'task-1' },
      focus: null
    })

    expect(m.completePhase(SETTINGS, sec(3300))?.event.nextPhase).toBe('longBreak')
    expect(m.getState(sec(3300))).toMatchObject({ phase: 'longBreak', sessionsCompleted: 2, displaySeconds: 900 })
  })

  it('stays paused when a paused phase is skipped', () => {
    const m = new TimerMachine(SETTINGS)
    m.start(null, SETTINGS, T0)
    m.pause(sec(60))
    m.completePhase(SETTINGS, sec(90))
    expect(m.getState(sec(500))).toMatchObject({ status: 'paused', phase: 'shortBreak', displaySeconds: 300 })
  })

  it('records the actual elapsed time in countup mode and never becomes due', () => {
    const countup: TimerSettings = { ...SETTINGS, countMode: 'countup' }
    const m = new TimerMachine(countup)
    m.start(null, countup, T0)
    expect(m.isPhaseDue(sec(99_999))).toBe(false)
    expect(m.getState(sec(42.9)).displaySeconds).toBe(42)
    expect(m.completePhase(countup, sec(42.9))?.focus?.durationSeconds).toBe(42)
  })

  it('applies new settings from the next phase on', () => {
    const m = new TimerMachine(SETTINGS)
    m.start(null, SETTINGS, T0)
    m.completePhase({ ...SETTINGS, shortBreakDurationMin: 10 }, sec(1500))
    expect(m.getState(sec(1500)).durationSeconds).toBe(600)
  })

  it('does nothing when completing while idle', () => {
    expect(new TimerMachine(SETTINGS).completePhase(SETTINGS, T0)).toBeNull()
  })

  it('resets to an idle work phase but keeps the session count', () => {
    const m = new TimerMachine(SETTINGS)
    m.start(null, SETTINGS, T0)
    m.completePhase(SETTINGS, sec(1500))
    m.reset(SETTINGS)
    expect(m.getState(sec(2000))).toMatchObject({ status: 'idle', phase: 'work', sessionsCompleted: 1 })
  })

  it('carries a calendar event through to the focus it records (time-blocking)', () => {
    const m = new TimerMachine(SETTINGS)
    m.start(null, SETTINGS, T0, 'event-1')
    expect(m.getState(T0).linkedEventId).toBe('event-1')
    expect(m.snapshot().linkedEventId).toBe('event-1')
    const done = m.completePhase(SETTINGS, sec(1500))
    expect(done?.focus).toMatchObject({ taskId: null, eventId: 'event-1', durationSeconds: 1500 })
    // A snapshot from an older version has no event: none.
    const older = { ...m.snapshot() }
    delete older.linkedEventId
    const restored = new TimerMachine(SETTINGS)
    restored.restore(older)
    expect(restored.getState(T0).linkedEventId).toBeNull()
  })

  it('ends the time-block on reset, so later focus isn’t credited to the event', () => {
    const m = new TimerMachine(SETTINGS)
    m.start(null, SETTINGS, T0, 'event-1')
    m.reset(SETTINGS)
    expect(m.getState(T0).linkedEventId).toBeNull()
  })
})
