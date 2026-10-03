import type { SessionCompleteEvent } from '@ekagram/contract'
import { TimerHost, intervalTicker, type TimerHostDeps, type TimerSnapshot, type Ticker } from '@ekagram/core'
import type { PlatformApi } from '@ekagram/ui'
import { i18n } from '@ekagram/ui/i18n'

// The timer in a browser (#126): TimerHost (@ekagram/core, the desktop's too) with what a browser
// needs on top.
// - Ticks come from a worker: a hidden tab's own timers are throttled, a worker's aren't.
// - One timer per browser (and mode or account): its state is saved, so it survives a reload, and
//   every tab follows it. Only one tab (the "completer", picked by a Web Lock) completes phases and
//   saves the finished session; the others take its changes and its "phase done" events (so they
//   chime and reload too), and pass their skips to it.
// - A notification when a phase ends while the user isn't looking at the page (permission is asked on
//   the first start, which is a click), and the screen kept on during focus while the tab is visible.

type Message =
  | { type: 'state'; snapshot: TimerSnapshot }
  | { type: 'completed'; event: SessionCompleteEvent }
  /** A tab that doesn't complete phases asks the one that does to skip, and hears back. */
  | { type: 'skip'; id: string }
  | { type: 'skipped'; id: string }

/** A timer found running this long past its phase's end was left behind (browser closed, signed out),
 *  not finished: it's reset rather than logged as a session nobody saw end. */
const ABANDONED_AFTER_MS = 5 * 60_000
/** How long a tab waits for the completer to confirm a skip. */
const SKIP_TIMEOUT_MS = 3000

/** Ticks from a worker; if it can't be created or fails later (blocked, missing chunk), the page's own
 *  timers take over. */
function workerTicker(): { ticker: Ticker; dispose(): void } {
  let worker: Worker | null = null
  try {
    worker = new Worker(new URL('./tickWorker.ts', import.meta.url), { type: 'module' })
  } catch {
    worker = null
  }
  if (!worker) return { ticker: intervalTicker, dispose: () => {} }
  const w = worker
  let failed = false
  const fallbacks = new Set<() => void>()
  w.addEventListener('error', () => {
    if (failed) return
    failed = true
    for (const fallback of fallbacks) fallback()
  })
  return {
    ticker: (tick, ms) => {
      if (failed) return intervalTicker(tick, ms)
      let stopFallback: (() => void) | null = null
      const fallback = () => {
        stopFallback = intervalTicker(tick, ms)
      }
      const listener = () => tick()
      fallbacks.add(fallback)
      w.addEventListener('message', listener)
      w.postMessage({ type: 'start', ms })
      return () => {
        fallbacks.delete(fallback)
        stopFallback?.()
        w.removeEventListener('message', listener)
        if (!failed) w.postMessage({ type: 'stop' })
      }
    },
    dispose: () => w.terminate()
  }
}

/** Reads and writes the saved timer; storage can be unavailable (private windows), then it's in-page only. */
export function savedTimer(scope: string) {
  const key = `ekagram.timer:${scope}`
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
    },
    /** Forgets it (signing out: a timer left running mustn't finish on the next visit). */
    clear() {
      try {
        localStorage.removeItem(key)
      } catch {
        // Nothing saved, then.
      }
    }
  }
}

/** How long past its phase's end a saved countdown is, in ms (0 if not running or not due). */
function overdueMs(snapshot: TimerSnapshot, now: number): number {
  if (snapshot.status !== 'running' || snapshot.mode !== 'countdown' || snapshot.runStartedAt === null) return 0
  const elapsedMs = snapshot.elapsedAtRunStart * 1000 + (now - snapshot.runStartedAt)
  return Math.max(0, elapsedMs - snapshot.durationSeconds * 1000)
}

function notify(event: SessionCompleteEvent) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
  // The user is looking at the page: it chimes and shows the next phase. A tab can be "visible" with
  // another app's window over it, so focus counts too.
  if (document.visibilityState === 'visible' && document.hasFocus()) return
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
  let requesting = false
  let wanted = false
  const apply = () => {
    const keepOn = wanted && document.visibilityState === 'visible'
    if (keepOn && !lock && !requesting && 'wakeLock' in navigator) {
      requesting = true
      navigator.wakeLock.request('screen').then(
        (sentinel) => {
          requesting = false
          lock = sentinel
          sentinel.addEventListener('release', () => {
            if (lock === sentinel) lock = null
          })
          apply() // things may have changed while asking
        },
        () => {
          requesting = false // refused (battery saver, permissions policy): the timer works without it
        }
      )
    } else if (!keepOn && lock) {
      void lock.release()
      lock = null
    }
  }
  document.addEventListener('visibilitychange', apply)
  return {
    follow(state: { status: string; phase: string }) {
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

/**
 * Makes this tab the completer when it can be: a Web Lock where there is one, otherwise a lease in
 * localStorage renewed every second (whoever's lease lapses loses it). Calls `onLead` once it is.
 * Without a way to agree (no locks, no storage, no channel), every tab completes.
 */
function electCompleter(scope: string, canAgree: boolean, onLead: () => void): () => void {
  if (!canAgree) {
    onLead()
    return () => {}
  }
  if (navigator.locks) {
    let release: (() => void) | null = null
    let stopped = false
    navigator.locks
      .request(`ekagram-timer:${scope}`, async () => {
        if (stopped) return
        onLead()
        await new Promise<void>((resolve) => (release = resolve))
      })
      .catch(() => {
        // Locks refused in this context (storage blocked): don't leave the timer without a completer.
        if (!stopped) onLead()
      })
    return () => {
      stopped = true
      release?.()
    }
  }
  const key = `ekagram.timer-completer:${scope}`
  const me = crypto.randomUUID()
  let leading = false
  const check = () => {
    try {
      const now = Date.now()
      const lease = JSON.parse(localStorage.getItem(key) ?? 'null') as { id: string; until: number } | null
      if (!lease || lease.id === me || lease.until < now) {
        localStorage.setItem(key, JSON.stringify({ id: me, until: now + 3000 }))
        if (!leading) {
          leading = true
          onLead()
        }
      }
    } catch {
      if (!leading) {
        leading = true
        onLead()
      }
    }
  }
  check()
  const id = setInterval(check, 1000)
  return () => {
    clearInterval(id)
    try {
      const lease = JSON.parse(localStorage.getItem(key) ?? 'null') as { id: string } | null
      if (lease?.id === me) localStorage.removeItem(key)
    } catch {
      // Expires on its own.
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
  const saved = savedTimer(scope)
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(`ekagram-timer:${scope}`)
  const post = (message: Message) => channel?.postMessage(message)
  const ticks = workerTicker()
  const wakeLock = screenWakeLock()
  let completes = false
  /** Set while passing on another tab's "phase done", which mustn't be sent back out. */
  let relaying = false
  const pendingSkips = new Map<string, () => void>()

  const host = new TimerHost({
    ...deps,
    ticker: ticks.ticker,
    canComplete: () => completes,
    onChange: (snapshot) => {
      saved.save(snapshot)
      post({ type: 'state', snapshot })
    },
    onError: (message, err) => console.error(message, err)
  })

  const restored = saved.load()
  host.init(restored)
  if (restored && overdueMs(restored, Date.now()) > ABANDONED_AFTER_MS) host.reset()

  host.onTick((state) => wakeLock.follow(state))
  host.onSessionComplete((event) => {
    // Only the tab that completed it tells the others and notifies.
    if (relaying) return
    post({ type: 'completed', event })
    notify(event)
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
    } else if (message.type === 'skip' && completes) {
      void host.skip().finally(() => post({ type: 'skipped', id: message.id }))
    } else if (message.type === 'skipped') {
      pendingSkips.get(message.id)?.()
    }
  })

  const canAgree = channel !== null
  const stopElection = electCompleter(scope, canAgree, () => {
    completes = true
    // A phase may have come due while no tab could complete it (the last completer just closed).
    const latest = saved.load()
    if (latest) host.adopt(latest)
  })

  /** A skip done by the completer; from another tab, it's asked for and confirmed (or it fails). */
  async function skip(): Promise<void> {
    if (completes) return host.skip()
    const id = crypto.randomUUID()
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        pendingSkips.delete(id)
        reject(new Error('The timer did not respond'))
      }, SKIP_TIMEOUT_MS)
      pendingSkips.set(id, () => {
        clearTimeout(timeout)
        pendingSkips.delete(id)
        resolve()
      })
      post({ type: 'skip', id })
    })
  }

  const timer: PlatformApi['timer'] = {
    getState: async () => host.getState(),
    start: async (taskId, eventId = null) => {
      askForNotifications()
      host.start(taskId, eventId)
    },
    pause: async () => host.pause(),
    resume: async () => host.resume(),
    skip,
    reset: async () => host.reset(),
    onTick: (listener) => host.onTick(listener),
    onSessionComplete: (listener) => host.onSessionComplete(listener)
  }

  return {
    timer,
    dispose() {
      host.dispose()
      ticks.dispose()
      wakeLock.dispose()
      stopElection()
      channel?.close()
    }
  }
}
