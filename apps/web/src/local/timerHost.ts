import type { SessionCompleteEvent, Settings, TimerState } from '@ekagram/contract'
import { TimerMachine, type PhaseTransition } from '@ekagram/core'

// Hosts the shared TimerMachine (@ekagram/core) in the page, as the desktop's main process does
// (apps/desktop/src/main/timerEngine.ts). The machine works from wall-clock timestamps, so a tab the
// browser throttles still shows the right time when it ticks again. Running in a worker, with
// notifications and a wake lock, is #126.

export interface TimerHostDeps {
  getSettings(): Promise<Settings>
  /** Records a finished work phase: the focus session, and a pomodoro on its task. */
  recordFocus(focus: NonNullable<PhaseTransition['focus']>): Promise<void>
  now?: () => number
  /** How often to tick while running. Default 1 s. */
  tickMs?: number
  onError?: (err: unknown) => void
}

export function createTimerHost({ getSettings, recordFocus, now = Date.now, tickMs = 1000, onError }: TimerHostDeps) {
  let machine: TimerMachine | null = null
  let interval: ReturnType<typeof setInterval> | null = null
  const tickListeners = new Set<(state: TimerState) => void>()
  const completeListeners = new Set<(event: SessionCompleteEvent) => void>()

  async function timer(): Promise<TimerMachine> {
    machine ??= new TimerMachine(await getSettings())
    return machine
  }

  const emitTick = (m: TimerMachine) => {
    const state = m.getState(now())
    for (const listener of tickListeners) listener(state)
  }

  function startTicking() {
    interval ??= setInterval(() => void tick().catch((err) => onError?.(err)), tickMs)
  }

  function stopTicking() {
    if (interval !== null) clearInterval(interval)
    interval = null
  }

  async function tick() {
    const m = await timer()
    if (m.isPhaseDue(now())) await completePhase()
    else emitTick(m)
  }

  async function completePhase() {
    const m = await timer()
    // The machine advances synchronously: a tick during the writes below sees the next phase.
    const transition = m.completePhase(await getSettings(), now())
    if (!transition) return
    if (m.getState(now()).status === 'running') startTicking()
    else stopTicking()
    if (transition.focus) {
      try {
        await recordFocus(transition.focus)
      } catch (err) {
        // Best effort: the timer moves on even if the session couldn't be saved.
        onError?.(err)
      }
    }
    for (const listener of completeListeners) listener(transition.event)
    emitTick(m)
  }

  return {
    async getState(): Promise<TimerState> {
      return (await timer()).getState(now())
    },
    async start(taskId: string | null) {
      const m = await timer()
      m.start(taskId, await getSettings(), now())
      startTicking()
      emitTick(m)
    },
    async pause() {
      const m = await timer()
      if (!m.pause(now())) return
      stopTicking()
      emitTick(m)
    },
    async resume() {
      const m = await timer()
      if (!m.resume(now())) return
      startTicking()
      emitTick(m)
    },
    /** Moves to the next phase now: "done" in count-up mode, or a skip in countdown. */
    skip: () => completePhase(),
    async reset() {
      const m = await timer()
      stopTicking()
      m.reset(await getSettings())
      emitTick(m)
    },
    onTick(listener: (state: TimerState) => void) {
      tickListeners.add(listener)
      return () => {
        tickListeners.delete(listener)
      }
    },
    onSessionComplete(listener: (event: SessionCompleteEvent) => void) {
      completeListeners.add(listener)
      return () => {
        completeListeners.delete(listener)
      }
    },
    /** Stops ticking (tests, page teardown). */
    dispose: stopTicking
  }
}
