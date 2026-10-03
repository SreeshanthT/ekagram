import { z } from 'zod'
import { hexColorSchema, idSchema, updatedAtSchema } from './common'
import { eventCrossProblems, isLocalDateTime, isTimeZone, newEventRecord, rruleProblem } from './event-rules'
import {
  EVENT_EXDATES_MAX,
  EVENT_NOTES_MAX_LENGTH,
  EVENT_REMINDER_MAX_MINUTES,
  EVENT_REMINDERS_MAX,
  EVENT_TITLE_MAX_LENGTH
} from './constants'

// Calendar events (#141). Times are kept the way the calendar standard (RFC 5545) keeps them: a timed
// event has a local date and time ("2026-10-05T09:00") in its own time zone ("Europe/London"), so a
// weekly 9:00 meeting stays at 9:00 through daylight-saving changes, and every device shows it at the
// matching instant in its own zone. An all-day event has dates only. End times are exclusive (an
// all-day event on one day ends the next day), as in RFC 5545 and Google Calendar.
//
// A repeating event has an RRULE. One occurrence changed on its own is an override: its own record,
// pointing at the series (recurringEventId) and the occurrence it replaces (originalStart), so two
// devices changing different occurrences don't overwrite each other. An occurrence removed on its own
// is listed in the series' exdates.

/** A wall-clock time with no zone, to the minute: "YYYY-MM-DDTHH:mm" (seconds aren't kept). */
export const localDateTimeSchema = z
  .string()
  .refine(isLocalDateTime, 'must be a real local date and time (YYYY-MM-DDTHH:mm)')

export const timeZoneSchema = z.string().refine(isTimeZone, 'must be an IANA time zone, e.g. Europe/London')

export const rruleSchema = z.string().superRefine((rule, ctx) => {
  const problem = rruleProblem(rule)
  if (problem) ctx.addIssue({ code: 'custom', message: `invalid RRULE: ${problem}` })
})

/** A point in an event's own terms: a date for an all-day event, a local date and time otherwise. */
const eventTimeSchema = z.string().max(16)

export const eventFieldsSchema = z.object({
  id: idSchema,
  title: z.string().trim().min(1).max(EVENT_TITLE_MAX_LENGTH),
  notes: z.string().max(EVENT_NOTES_MAX_LENGTH),
  allDay: z.boolean(),
  /** A date (all-day) or a local date and time in `timeZone`. */
  start: eventTimeSchema,
  /** Exclusive, in the same form as `start`, and not before it. */
  end: eventTimeSchema,
  /** The zone the times are in (and an all-day event's reminders). */
  timeZone: timeZoneSchema,
  /** How the event repeats (RFC 5545 RRULE, no "RRULE:" prefix), or null. Never on an override. */
  rrule: rruleSchema.nullable(),
  /** Occurrences of the series removed on their own, by their start, in `start`'s form. */
  exdates: z.array(eventTimeSchema).max(EVENT_EXDATES_MAX),
  /** For an override: the series it belongs to, and the start of the occurrence it replaces. */
  recurringEventId: idSchema.nullable(),
  originalStart: eventTimeSchema.nullable(),
  /** Minutes before the start, at most a few, each at most four weeks. */
  reminders: z.array(z.number().int().min(0).max(EVENT_REMINDER_MAX_MINUTES)).max(EVENT_REMINDERS_MAX),
  color: hexColorSchema.nullable(),
  projectId: idSchema.nullable(),
  createdAt: z.string(),
  updatedAt: updatedAtSchema
})

type EventFields = z.infer<typeof eventFieldsSchema>

export { isTimeZone, rruleProblem }

/** The rules between fields (./event-rules), for every whole event: stored, synced, or an edit's result. */
export function checkEvent(event: EventFields, ctx: z.RefinementCtx): void {
  for (const problem of eventCrossProblems(event)) {
    ctx.addIssue({
      code: 'custom',
      path: problem.path.split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p)),
      message: problem.message
    })
  }
}

export const eventSchema = eventFieldsSchema.superRefine(checkEvent)
export type CalendarEvent = z.infer<typeof eventSchema>

/** What creating an event takes; everything else starts at its default. */
export const newEventSchema = eventFieldsSchema
  .pick({ title: true, allDay: true, start: true, end: true, timeZone: true })
  .extend(
    eventFieldsSchema
      .pick({
        notes: true,
        rrule: true,
        exdates: true,
        recurringEventId: true,
        originalStart: true,
        reminders: true,
        color: true,
        projectId: true
      })
      .partial().shape
  )
export type NewEvent = z.infer<typeof newEventSchema>

/** The whole event a new one makes, defaults filled in (./event-rules, shared with the web app). */
export const eventFromNew: (input: NewEvent, id: string, at: string) => CalendarEvent = newEventRecord

/** A partial edit: any field but the id and timestamps. The edited event must still pass checkEvent. */
export const eventUpdateSchema = eventFieldsSchema.omit({ id: true, createdAt: true, updatedAt: true }).partial()
export type EventUpdate = z.infer<typeof eventUpdateSchema>
