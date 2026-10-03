import type { SessionCompleteEvent, TimerState } from '@ekagram/contract'
import { TimerHost, type TimerHostDeps, type TimerSnapshot, type Ticker } from '@ekagram/core'
import { i18n } from '@ekagram/ui/i18n'

// The timer in a browser (#126): TimerHost (@ekagram/core, the desktop's too) with what a browser
// needs on top.
// - Ticks come from a worker: a hidden tab's own timers are throttled, a worker's aren't.
// - One timer per browser (and mode or account): its state is saved, so it survives a reload, and
//   every tab follows it. Only one tab, picked by a Web Lock, completes phases and saves the finished
//   session; the others take its changes and its "phase done" events (so they chime and reload too).
// - A notification when a phase ends while the page is hidden (permission is asked on the first
//   start, which is a click), and the screen kept on during focus while the tab is visible.

type Message =
  | { type: 'state'; snapshot: TimerSnapshot }
  | { type: 'completed'; event: SessionCompleteEvent }
  /** A tab that doesn't complete phases asks the one that does to skip. */
  | { type: 'skip' }

/** Ticks from a worker; the page's own timers if workers aren't available. */
function workerTicker(): { ticker: Ticker; dispose(): void } {
  let worker: Worker | null = null
  try {
    worker = new Worker(new URL('./tickWorker.ts', import.meta.url), { type: 'module' })
  } catch {
    worker = null
  }
  if (!worker) {
    return {
      ticker: (tick, ms) => {
        const id = setInterval(tick, ms)
        return () => clearInterval(id)
      },
      dispose: () => {}
    }
  }
  const w = worker
  return {
    ticker: (tick, ms) => {
      const listener = () => tick()
      w.addEventListener('message', listener)
      w.postMessage({ type: 'start', ms })
      return () => {
        w.removeEventListener('message', listener)
        w.postMessage({ type: 'stop' })
      }
    },
    dispose: () => w.terminate()
  }
}

/** Reads and writes the saved timer; storage can be unavailable (private windows), then it's in-page only. */
function savedTimer(key: string) {
  return {
    load(): TimerSnapshot | null {
      try {
        const raw = localStorage.getItem(key)
        return raw ? (JSON.parse(raw) as TimerSnapshot) : null
      } catch {
        return null
      }
    },
    save(snapshot: TimerSnapshot) {
      try {
        localStorage.setItem(key, JSON.stringify(snapshot))
      } catch {
        // Not saved: the timer still runs in this page.
      }
    }
  }
}

function notify(event: SessionCompleteEvent) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
  if (document.visibilityState === 'visible') return // the page chimes and shows it
  const key = event.completedPhase === 'work' ? 'workDone' : 'breakDone'
  try {
    new Notification(i18n.t(`web.timer.${key}.title`), {
      body: i18n.t(`web.timer.${key}.body`),
      icon: '/favicon.png',
      // A newer one replaces an older one instead of piling up.
      tag: 'ekagram-phase'
    })
  } catch (err) {
    console.error('Could not show a notification', err)
  }
}

/** Asks once, on the first start (a click: browsers only allow the prompt then). */
function askForNotifications() {
  if (typeof Notification === 'undefined' || Notification.permission !== 'default') return
  void Notification.requestPermission().catch(() => {})
}

/** Keeps the screen on while focusing in a visible tab; the browser drops it when the tab is hidden. */
function screenWakeLock() {
  let lock: WakeLockSentinel | null = null
  let wanted = false
  const apply = () => {
    const keepOn = wanted && document.visibilityState === 'visible'
    if (keepOn && !lock && 'wakeLock' in navigator) {
      navigator.wakeLock.request('screen').then(
        (sentinel) => {
          lock = sentinel
          sentinel.addEventListener('release', () => {
            if (lock === sentinel) lock = null
          })
          if (!wanted) void sentinel.release()
        },
        () => {} // refused (battery saver, permissions policy): the timer works without it
      )
    } else if (!keepOn && lock) {
      void lock.release()
      lock = null
    }
  }
  document.addEventListener('visibilitychange', apply)
  return {
    follow(state: TimerState) {
      const next = state.status === 'running' && state.phase === 'work'
      if (next === wanted) return
      wanted = next
      apply()
    },
    dispose() {
      document.removeEventListener('visibilitychange', apply)
      wanted = false
      apply()
    }
  }
}

export interface BrowserTimerOptions extends Pick<
  TimerHostDeps,
  'getSettings' | 'incrementCompletedPomodoro' | 'addFocusSession'
> {
  /** Whose timer: 'local', or an account id. Each has its own saved timer and tabs. */
  scope: string
}

export function createBrowserTimer({ scope, ...deps }: BrowserTimerOptions) {
  const saved = savedTimer(`ekagram.timer:${scope}`)
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(`ekagram-timer:${scope}`)
  const ticks = workerTicker()
  const wakeLock = screenWakeLock()
  let completes = typeof navigator === 'undefined' || !navigator.locks // without Web Locks, every tab does
  let releaseCompleting: (() => void) | null = null
  let open = true
  /** Set while passing on another tab's "phase done", which mustn't be sent back out. */
  let relaying = false

  const host = new TimerHost({
    ...deps,
    ticker: ticks.ticker,
    canComplete: () => completes,
    onChange: (snapshot) => {
      saved.save(snapshot)
      channel?.postMessage({ type: 'state', snapshot } satisfies Message)
    },
    onError: (message, err) => console.error(message, err)
  })
  host.init(saved.load())
  host.onTick((state) => wakeLock.follow(state))
  host.onSessionComplete((event) => {
    // Only the tab that completed it tells the others and notifies (a relayed event isn't re-sent).
    if (!relaying) {
      channel?.postMessage({ type: 'completed', event } satisfies Message)
      notify(event)
    }
  })
  wakeLock.follow(host.getState())

  channel?.addEventListener('message', (e: MessageEvent<Message>) => {
    const message = e.data
    if (message.type === 'state') host.adopt(message.snapshot)
    else if (message.type === 'completed') {
      relaying = true
      try {
        host.announce(message.event)
      } finally {
        relaying = false
      }
    } else if (message.type === 'skip' && completes) void host.skip()
  })

  if (!completes) {
    void navigator.locks.request(`ekagram-timer:${scope}`, async () => {
      if (!open) return
      completes = true
      // A phase may have come due while no tab could complete it (all closed, or the last one going).
      host.adopt(saved.load() ?? host.snapshot())
      await new Promise<void>((resolve) => (releaseCompleting = resolve))
    })
  }

  const timer = {
    getState: async () => host.getState(),
    start: async (taskId: string | null) => {
      askForNotifications()
      host.start(taskId)
    },
    pause: async () => host.pause(),
    resume: async () => host.resume(),
    skip: async () => {
      if (completes) await host.skip()
      else channel?.postMessage({ type: 'skip' } satisfies Message)
    },
    reset: async () => host.reset(),
    onTick: (listener: (state: TimerState) => void) => host.onTick(listener),
    onSessionComplete: (listener: (event: SessionCompleteEvent) => void) => host.onSessionComplete(listener)
  }

  return {
    timer,
    dispose() {
      open = false
      host.dispose()
      ticks.dispose()
      wakeLock.dispose()
      releaseCompleting?.()
      channel?.close()
    }
  }
}
