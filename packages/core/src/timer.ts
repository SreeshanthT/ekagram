import type {
  SessionCompleteEvent,
  SessionPhase,
  Settings,
  TimerCountMode,
  TimerState,
  TimerStatus
} from '@ekagram/contract'

/** The settings the timer reads. Passed in at each transition, so changes apply from the next phase. */
export type TimerSettings = Pick<
  Settings,
  'workDurationMin' | 'shortBreakDurationMin' | 'longBreakDurationMin' | 'sessionsBeforeLongBreak' | 'countMode'
>

/** A completed work phase, ready to be logged as a focus session. */
export interface CompletedFocus {
  taskId: string | null
  /** The calendar event the focus was for (#145), or null. */
  eventId: string | null
  /** ISO timestamp (UTC) of when the work phase started. */
  startedAt: string
  durationSeconds: number
}

export interface PhaseTransition {
  event: SessionCompleteEvent
  /** Set only when the completed phase was a work phase. */
  focus: CompletedFocus | null
}

export function phaseDurationSeconds(phase: SessionPhase, settings: TimerSettings): number {
  switch (phase) {
    case 'work':
      return settings.workDurationMin * 60
    case 'shortBreak':
      return settings.shortBreakDurationMin * 60
    case 'longBreak':
      return settings.longBreakDurationMin * 60
    default:
      return phase satisfies never
  }
}

/** Everything a TimerMachine holds, as plain data: saved by hosts so a timer survives a reload and
 *  can be shared between a browser's tabs. */
export interface TimerSnapshot {
  status: TimerStatus
  phase: SessionPhase
  mode: TimerCountMode
  durationSeconds: number
  elapsedAtRunStart: number
  runStartedAt: number | null
  sessionsCompleted: number
  linkedTaskId: string | null
  /** Absent from snapshots saved by older versions. */
  linkedEventId?: string | null
  workPhaseStartedAt: number | null
  /** Counts phases begun (started, completed into the next, reset): a snapshot with a lower count
   *  describes a phase that's already over, so hosts sharing a timer ignore it. */
  phaseSeq?: number
}

/**
 * The Pomodoro timer as a pure state machine: no timers, no I/O, and time is always passed in as
 * epoch milliseconds. Elapsed time is derived from timestamps rather than counted by ticks, so it
 * can't drift and survives throttled or suspended hosts. Both count modes share one elapsed clock:
 * countdown displays (duration - elapsed) and completes at zero; countup displays elapsed and only
 * completes when the user moves on.
 *
 * Hosts (the Electron main process, a browser worker, the Android service) own the ticking,
 * persistence and notifications, and call `isPhaseDue` / `completePhase` to advance.
 */
export class TimerMachine {
  private status: TimerStatus = 'idle'
  private phase: SessionPhase = 'work'
  private mode: TimerCountMode
  private durationSeconds: number
  private elapsedAtRunStart = 0
  private runStartedAt: number | null = null
  private sessionsCompleted = 0
  private linkedTaskId: string | null = null
  private linkedEventId: string | null = null
  private workPhaseStartedAt: number | null = null
  private phaseSeq = 0

  constructor(settings: TimerSettings) {
    this.mode = settings.countMode
    this.durationSeconds = this.durationFor('work', settings)
  }

  snapshot(): TimerSnapshot {
    return {
      status: this.status,
      phase: this.phase,
      mode: this.mode,
      durationSeconds: this.durationSeconds,
      elapsedAtRunStart: this.elapsedAtRunStart,
      runStartedAt: this.runStartedAt,
      sessionsCompleted: this.sessionsCompleted,
      linkedTaskId: this.linkedTaskId,
      linkedEventId: this.linkedEventId,
      workPhaseStartedAt: this.workPhaseStartedAt,
      phaseSeq: this.phaseSeq
    }
  }

  /** Takes over a snapshot's state (a reload, or another tab's change). */
  restore(snapshot: TimerSnapshot): void {
    this.status = snapshot.status
    this.phase = snapshot.phase
    this.mode = snapshot.mode
    this.durationSeconds = snapshot.durationSeconds
    this.elapsedAtRunStart = snapshot.elapsedAtRunStart
    this.runStartedAt = snapshot.runStartedAt
    this.sessionsCompleted = snapshot.sessionsCompleted
    this.linkedTaskId = snapshot.linkedTaskId
    this.linkedEventId = snapshot.linkedEventId ?? null
    this.workPhaseStartedAt = snapshot.workPhaseStartedAt
    this.phaseSeq = snapshot.phaseSeq ?? 0
  }

  getState(now: number): TimerState {
    const elapsed = this.elapsed(now)
    const displaySeconds =
      this.mode === 'countdown' ? Math.ceil(Math.max(0, this.durationSeconds - elapsed)) : Math.floor(elapsed)
    return {
      status: this.status,
      phase: this.phase,
      mode: this.mode,
      displaySeconds,
      durationSeconds: this.durationSeconds,
      sessionsCompleted: this.sessionsCompleted,
      linkedTaskId: this.linkedTaskId,
      linkedEventId: this.linkedEventId
    }
  }

  /** Starts a fresh work phase (from any state), optionally linked to a task and/or a calendar event. */
  start(taskId: string | null, settings: TimerSettings, now: number, eventId: string | null = null): void {
    this.linkedTaskId = taskId
    this.linkedEventId = eventId
    this.mode = settings.countMode
    this.phase = 'work'
    this.durationSeconds = this.durationFor('work', settings)
    this.elapsedAtRunStart = 0
    this.status = 'running'
    this.runStartedAt = now
    this.workPhaseStartedAt = now
    this.phaseSeq++
  }

  /** Returns false (and changes nothing) unless the timer is running. */
  pause(now: number): boolean {
    if (this.status !== 'running') return false
    this.elapsedAtRunStart = this.elapsed(now)
    this.runStartedAt = null
    this.status = 'paused'
    return true
  }

  /** Returns false (and changes nothing) unless the timer is paused. */
  resume(now: number): boolean {
    if (this.status !== 'paused') return false
    this.runStartedAt = now
    this.status = 'running'
    return true
  }

  /** Back to an idle work phase; the session count survives. */
  reset(settings: TimerSettings): void {
    this.mode = settings.countMode
    this.status = 'idle'
    this.phase = 'work'
    this.durationSeconds = this.durationFor('work', settings)
    this.elapsedAtRunStart = 0
    this.runStartedAt = null
    this.workPhaseStartedAt = null
    // A reset ends the time-block: focus started later (say from the mini widget, which restarts with
    // the last links) isn't credited to an event from before.
    this.linkedEventId = null
    this.phaseSeq++
  }

  /** True when a running countdown has reached zero and the host should call `completePhase`. */
  isPhaseDue(now: number): boolean {
    return this.status === 'running' && this.mode === 'countdown' && this.elapsed(now) >= this.durationSeconds
  }

  /**
   * Ends the current phase and moves to the next one: work → short/long break, break → work.
   * Used both when a countdown reaches zero and for a manual skip ("done" in countup mode).
   * A paused timer stays paused in the next phase. Returns null when idle (nothing to complete).
   */
  completePhase(settings: TimerSettings, now: number): PhaseTransition | null {
    if (this.status === 'idle') return null

    const stayPaused = this.status === 'paused'
    const completedPhase = this.phase
    let focus: CompletedFocus | null = null

    if (completedPhase === 'work') {
      const durationSeconds = this.mode === 'countdown' ? this.durationSeconds : Math.floor(this.elapsed(now))
      this.sessionsCompleted += 1
      focus = {
        taskId: this.linkedTaskId,
        eventId: this.linkedEventId,
        startedAt: new Date(this.workPhaseStartedAt ?? now - durationSeconds * 1000).toISOString(),
        durationSeconds
      }
    }

    const nextPhase: SessionPhase =
      completedPhase === 'work'
        ? this.sessionsCompleted % settings.sessionsBeforeLongBreak === 0
          ? 'longBreak'
          : 'shortBreak'
        : 'work'

    this.mode = settings.countMode
    this.phase = nextPhase
    this.durationSeconds = this.durationFor(nextPhase, settings)
    this.elapsedAtRunStart = 0
    this.runStartedAt = stayPaused ? null : now
    this.workPhaseStartedAt = nextPhase === 'work' ? now : null
    this.status = stayPaused ? 'paused' : 'running'
    this.phaseSeq++

    return { event: { completedPhase, nextPhase, linkedTaskId: this.linkedTaskId }, focus }
  }

  private durationFor(phase: SessionPhase, settings: TimerSettings): number {
    return this.mode === 'countdown' ? phaseDurationSeconds(phase, settings) : 0
  }

  private elapsed(now: number): number {
    if (this.status !== 'running' || this.runStartedAt === null) return this.elapsedAtRunStart
    return this.elapsedAtRunStart + (now - this.runStartedAt) / 1000
  }
}
