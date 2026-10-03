import { z } from 'zod'
import { updatedAtSchema } from './common'

export const sessionPhaseSchema = z.enum(['work', 'shortBreak', 'longBreak'])
export type SessionPhase = z.infer<typeof sessionPhaseSchema>

export const timerStatusSchema = z.enum(['idle', 'running', 'paused'])
export type TimerStatus = z.infer<typeof timerStatusSchema>

/** countdown: counts down to 00:00 then advances the phase. countup: counts up from 00:00 until stopped manually. */
export const timerCountModeSchema = z.enum(['countdown', 'countup'])
export type TimerCountMode = z.infer<typeof timerCountModeSchema>

export const timerStateSchema = z.object({
  status: timerStatusSchema,
  phase: sessionPhaseSchema,
  mode: timerCountModeSchema,
  /** the number on the clock: seconds remaining (countdown) or seconds elapsed (countup) */
  displaySeconds: z.number(),
  /** total seconds for the current phase; 0 in countup mode, where there's no fixed target */
  durationSeconds: z.number(),
  /** how many work sessions completed since the last long break */
  sessionsCompleted: z.number().int(),
  linkedTaskId: z.string().nullable(),
  /** The calendar event this focus is for (time-blocking, #145); absent from older apps. */
  linkedEventId: z.string().nullable().optional()
})
export type TimerState = z.infer<typeof timerStateSchema>

/** Emitted by the timer engine when a phase completes and the next one starts. */
export const sessionCompleteEventSchema = z.object({
  completedPhase: sessionPhaseSchema,
  nextPhase: sessionPhaseSchema,
  linkedTaskId: z.string().nullable()
})
export type SessionCompleteEvent = z.infer<typeof sessionCompleteEventSchema>

/** A logged record of one completed work (focus) session, for daily focus-time stats. */
export const focusSessionSchema = z.object({
  id: z.string(),
  taskId: z.string().nullable(),
  /** The calendar event this session was time-blocked for (#145): the series or override's id. Absent
   *  from sessions recorded by older apps. */
  eventId: z.string().nullable().optional(),
  startedAt: z.string(),
  durationSeconds: z.number().int().min(0),
  updatedAt: updatedAtSchema
})
export type FocusSession = z.infer<typeof focusSessionSchema>
