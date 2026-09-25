import { TimerMachine, type PhaseTransition } from '@ekagram/core'
import { addFocusSession, getSettings, incrementCompletedPomodoro } from './db'
import { log } from './logger'
import type { SessionCompleteEvent, TimerState } from '@ekagram/contract'

type TickListener = (state: TimerState) => void
type CompleteListener = (event: SessionCompleteEvent) => void

/**
 * Hosts the shared TimerMachine (@ekagram/core) in the main process, so the clock stays accurate
 * even when windows are hidden or the renderer is throttled. The machine derives everything from
 * wall-clock timestamps; this class only supplies the clock and current settings, ticks once a
 * second to broadcast state, and persists completed work sessions.
 */
export class TimerEngine {
  private machine: TimerMachine | null = null
  private intervalId: ReturnType<typeof setInterval> | null = null

  private tickListeners = new Set<TickListener>()
  private completeListeners = new Set<CompleteListener>()

  init(): void {
    this.machine = new TimerMachine(getSettings())
  }

  onTick(listener: TickListener): () => void {
    this.tickListeners.add(listener)
    return () => this.tickListeners.delete(listener)
  }

  onSessionComplete(listener: CompleteListener): () => void {
    this.completeListeners.add(listener)
    return () => this.completeListeners.delete(listener)
  }

  getState(): TimerState {
    return this.timer.getState(Date.now())
  }

  start(taskId: string | null): void {
    this.timer.start(taskId, getSettings(), Date.now())
    this.startTicking()
    this.emitTick()
  }

  pause(): void {
    if (!this.timer.pause(Date.now())) return
    this.stopTicking()
    this.emitTick()
  }

  resume(): void {
    if (!this.timer.resume(Date.now())) return
    this.startTicking()
    this.emitTick()
  }

  /** Advances to the next phase now — the natural "done" action for countup mode, or a manual skip in countdown mode. */
  async skip(): Promise<void> {
    await this.completeCurrentPhase()
  }

  reset(): void {
    this.stopTicking()
    this.timer.reset(getSettings())
    this.emitTick()
  }

  private get timer(): TimerMachine {
    // Lazily created so tests (and any caller) that skip init() still get a working engine.
    this.machine ??= new TimerMachine(getSettings())
    return this.machine
  }

  private startTicking(): void {
    if (this.intervalId !== null) return
    this.intervalId = setInterval(() => this.tick(), 1000)
  }

  private stopTicking(): void {
    if (this.intervalId === null) return
    clearInterval(this.intervalId)
    this.intervalId = null
  }

  private tick(): void {
    if (this.timer.isPhaseDue(Date.now())) {
      void this.completeCurrentPhase().catch((err) => log.error('Failed to complete timer phase', err))
    } else {
      this.emitTick()
    }
  }

  private async completeCurrentPhase(): Promise<void> {
    // The machine advances synchronously, so a tick that fires while the writes below are still in
    // flight sees the next phase and can't complete the same phase twice.
    const transition = this.timer.completePhase(getSettings(), Date.now())
    if (!transition) return
    if (this.timer.getState(Date.now()).status === 'running') this.startTicking()
    else this.stopTicking()

    await this.persist(transition)
    this.emitSessionComplete(transition.event)
    this.emitTick()
  }

  private async persist({ focus }: PhaseTransition): Promise<void> {
    if (!focus) return
    if (focus.taskId) {
      try {
        await incrementCompletedPomodoro(focus.taskId)
      } catch (err) {
        // best-effort: session already advances even if the task was deleted mid-session
        log.error('Failed to increment completed pomodoro count', err)
      }
    }
    try {
      await addFocusSession(focus)
    } catch (err) {
      // best-effort: stats logging shouldn't block the timer from advancing
      log.error('Failed to record focus session', err)
    }
  }

  private emitTick(): void {
    const state = this.getState()
    for (const listener of this.tickListeners) listener(state)
  }

  private emitSessionComplete(event: SessionCompleteEvent): void {
    for (const listener of this.completeListeners) listener(event)
  }
}

export const timerEngine = new TimerEngine()
