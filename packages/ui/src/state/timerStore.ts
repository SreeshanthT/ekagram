import { create } from 'zustand'
import type { SessionCompleteEvent, TimerState } from '@ekagram/contract'
import { platform } from '../platform'
import { useTaskStore } from './taskStore'
import { useSessionStore } from './sessionStore'
import { useToastStore } from './toastStore'
import { i18n } from '../i18n'

interface TimerStore {
  state: TimerState
  selectedTaskId: string | null
  subscribed: boolean
  lastSessionEvent: SessionCompleteEvent | null
  subscribe: () => void
  selectTask: (taskId: string | null) => void
  start: () => Promise<void>
  /** Starts focusing for a calendar event (time-blocking, #145): the session is recorded against it. */
  startForEvent: (eventId: string) => Promise<void>
  pause: () => Promise<void>
  resume: () => Promise<void>
  skip: () => Promise<void>
  reset: () => Promise<void>
}

const idleState: TimerState = {
  status: 'idle',
  phase: 'work',
  mode: 'countdown',
  displaySeconds: 25 * 60,
  durationSeconds: 25 * 60,
  sessionsCompleted: 0,
  linkedTaskId: null
}

async function runTimerAction(action: () => Promise<void>, errorKey: string): Promise<void> {
  try {
    await action()
  } catch (err) {
    console.error(i18n.t(errorKey), err)
    useToastStore.getState().pushError(i18n.t(errorKey))
  }
}

export const useTimerStore = create<TimerStore>((set, get) => ({
  state: idleState,
  selectedTaskId: null,
  subscribed: false,
  lastSessionEvent: null,

  subscribe: () => {
    if (get().subscribed) return
    set({ subscribed: true })

    platform.timer.getState().then(
      (state) => set({ state }),
      (err) => {
        console.error(i18n.t('errors.loadTimerState'), err)
        useToastStore.getState().pushError(i18n.t('errors.loadTimerState'))
      }
    )

    platform.timer.onTick((state) => set({ state }))

    platform.timer.onSessionComplete((event) => {
      set({ lastSessionEvent: event })
      if (event.completedPhase === 'work') {
        // main process already incremented the task's pomodoro count and logged the session
        useTaskStore.getState().load()
        useSessionStore.getState().load()
      }
    })
  },

  selectTask: (taskId) => set({ selectedTaskId: taskId }),

  start: async () => {
    await runTimerAction(() => platform.timer.start(get().selectedTaskId), 'errors.startTimer')
  },
  startForEvent: async (eventId) => {
    await runTimerAction(() => platform.timer.start(null, eventId), 'errors.startTimer')
  },
  pause: async () => {
    await runTimerAction(() => platform.timer.pause(), 'errors.pauseTimer')
  },
  resume: async () => {
    await runTimerAction(() => platform.timer.resume(), 'errors.resumeTimer')
  },
  skip: async () => {
    await runTimerAction(() => platform.timer.skip(), 'errors.skipPhase')
  },
  reset: async () => {
    await runTimerAction(() => platform.timer.reset(), 'errors.resetTimer')
  }
}))
