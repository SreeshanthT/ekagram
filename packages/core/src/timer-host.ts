import type { SessionCompleteEvent, TimerState } from '@ekagram/contract'
import { TimerMachine, type CompletedFocus, type TimerSettings, type TimerSnapshot } from './timer'

/** Calls `tick` every `ms` until the returned function is called. A browser runs it in a worker, whose
 *  timers aren't throttled in a background tab the way the page's are. */
export type Ticker = (tick: () => void, ms: number) => () => void

/** Ticks with setInterval (the default). */
export const intervalTicker: Ticker = (tick, ms) => {
  const id = setInterval(tick, ms)
  return () => clearInterval(id)
}

/** What a host needs from its app: settings and where finished work is saved. */
export interface TimerHostDeps {
  /** The current settings, read synchronously: the machine must advance in one step, so two ticks (or a
   *  tick and a skip) can never both complete the same phase. Apps keep settings in memory. */
  getSettings(): TimerSettings
  /** Adds a pomodoro to the task a finished work phase was linked to. */
  incrementCompletedPomodoro(taskId: string): Promise<unknown>
  /** Logs a finished work phase for statistics. */
  addFocusSession(focus: CompletedFocus): Promise<unknown>
  /** A save failed; the timer has moved on regardless. */
  onError?(message: string, err: unknown): void
  now?(): number
  /** How often to tick while running. Default 1 s. */
  tickMs?: number
  /** What drives the ticks. Default setInterval. */
  ticker?: Ticker
  /** Called with the machine's state after every change (to save it, or share it with other tabs). */
  onChange?(snapshot: TimerSnapshot): void
  /** Whether this host completes phases that come due. Where several hosts share one timer (a
   *  browser's tabs), only one may, so a finished session is saved once; the rest wait for its change
   *  (`adopt`). Default true. */
  canComplete?(): boolean
}

/**
 * Runs the TimerMachine for an app: ticks once a second while running, completes phases when they're
 * due, saves finished work, and tells listeners. Every host (the desktop's main process, the web
 * page; later a worker or the Android service) uses this one, so they behave the same.
 */
export class TimerHost {
  private machine: TimerMachine | null = null
  private stopTicker: (() => void) | null = null
  private readonly tickListeners = new Set<(state: TimerState) => void>()
  private readonly completeListeners = new Set<(event: SessionCompleteEvent) => void>()

  constructor(private readonly deps: TimerHostDeps) {}

  /** Starts over from the current settings (an idle timer at the first work phase), or from a saved
   *  snapshot (a reload). */
  init(snapshot?: TimerSnapshot | null): void {
    this.machine = new TimerMachine(this.deps.getSettings())
    if (snapshot) {
      this.machine.restore(snapshot)
      if (this.machine.getState(this.now()).status === 'running') this.startTicking()
    }
  }

  /** The machine's state, to save or share. */
  snapshot(): TimerSnapshot {
    return this.timer.snapshot()
  }

  /**
   * Takes over a state another host decided (another tab's start, pause or completed phase). A
   * snapshot of an earlier phase than this host's is ignored (false): a pause sent from a tab that
   * hadn't yet heard the phase was over must not bring the finished phase back.
   */
  adopt(snapshot: TimerSnapshot): boolean {
    if ((snapshot.phaseSeq ?? 0) < (this.timer.snapshot().phaseSeq ?? 0)) return false
    this.timer.restore(snapshot)
    if (this.timer.getState(this.now()).status === 'running') this.startTicking()
    else this.stopTicking()
    this.emitTick()
    return true
  }

  /** Tells this host's listeners about a phase another host completed (they chime, reload lists). */
  announce(event: SessionCompleteEvent): void {
    for (const listener of this.completeListeners) listener(event)
  }

  onTick(listener: (state: TimerState) => void): () => void {
    this.tickListeners.add(listener)
    return () => this.tickListeners.delete(listener)
  }

  onSessionComplete(listener: (event: SessionCompleteEvent) => void): () => void {
    this.completeListeners.add(listener)
    return () => this.completeListeners.delete(listener)
  }

  getState(): TimerState {
    return this.timer.getState(this.now())
  }

  /** Starts focusing, optionally on a task and/or for a calendar event (time-blocking, #145). */
  start(taskId: string | null, eventId: string | null = null): void {
    this.timer.start(taskId, this.deps.getSettings(), this.now(), eventId)
    this.startTicking()
    this.changed()
  }

  pause(): void {
    if (!this.timer.pause(this.now())) return
    this.stopTicking()
    this.changed()
  }

  resume(): void {
    if (!this.timer.resume(this.now())) return
    this.startTicking()
    this.changed()
  }

  /** Advances to the next phase now: the natural "done" in count-up mode, or a skip in countdown. */
  async skip(): Promise<void> {
    await this.completeCurrentPhase()
  }

  reset(): void {
    this.stopTicking()
    this.timer.reset(this.deps.getSettings())
    this.changed()
  }

  /** Stops ticking for good (the host's page or process is going away). */
  dispose(): void {
    this.stopTicking()
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private get timer(): TimerMachine {
    // Created on first use, so a host that skipped init() still works.
    this.machine ??= new TimerMachine(this.deps.getSettings())
    return this.machine
  }

  private startTicking(): void {
    if (this.stopTicker !== null) return
    this.stopTicker = (this.deps.ticker ?? intervalTicker)(() => this.tick(), this.deps.tickMs ?? 1000)
  }

  private stopTicking(): void {
    this.stopTicker?.()
    this.stopTicker = null
  }

  /** A state change made here: listeners, and whoever saves or shares it. */
  private changed(): void {
    this.deps.onChange?.(this.timer.snapshot())
    this.emitTick()
  }

  private tick(): void {
    // Due, and this host completes phases: complete it. Another host completing it will be adopted.
    if (this.timer.isPhaseDue(this.now()) && (this.deps.canComplete?.() ?? true)) {
      void this.completeCurrentPhase().catch((err) => this.deps.onError?.('Failed to complete timer phase', err))
    } else {
      this.emitTick()
    }
  }

  private async completeCurrentPhase(): Promise<void> {
    // The machine advances synchronously: a tick that fires while the saves below are still in flight
    // sees the next phase and can't complete the same phase twice.
    const transition = this.timer.completePhase(this.deps.getSettings(), this.now())
    if (!transition) return
    if (this.timer.getState(this.now()).status === 'running') this.startTicking()
    else this.stopTicking()
    this.deps.onChange?.(this.timer.snapshot())

    if (transition.focus) await this.save(transition.focus)
    for (const listener of this.completeListeners) listener(transition.event)
    this.emitTick()
  }

  /** Each save on its own: one failing (a task deleted mid-session, storage full) mustn't lose the other. */
  private async save(focus: CompletedFocus): Promise<void> {
    if (focus.taskId) {
      try {
        await this.deps.incrementCompletedPomodoro(focus.taskId)
      } catch (err) {
        this.deps.onError?.('Failed to increment completed pomodoro count', err)
      }
    }
    try {
      await this.deps.addFocusSession(focus)
    } catch (err) {
      this.deps.onError?.('Failed to record focus session', err)
    }
  }

  private emitTick(): void {
    const state = this.getState()
    for (const listener of this.tickListeners) listener(state)
  }
}
