import { z } from 'zod'
import { hexColorSchema, idSchema, updatedAtSchema } from './common'
import { NOTE_BODY_MAX_LENGTH, NOTE_TITLE_MAX_LENGTH } from './constants'

// Notes (#136): regular notes (a title and a Markdown body, in a list) and sticky notes (short, colored,
// arranged on a board). Both are one entity that syncs like the others.

export const noteKindSchema = z.enum(['note', 'sticky'])
export type NoteKind = z.infer<typeof noteKindSchema>

export const noteSchema = z.object({
  id: idSchema,
  kind: noteKindSchema,
  /** May be empty: an untitled note shows the start of its body instead. */
  title: z.string().trim().max(NOTE_TITLE_MAX_LENGTH),
  /** Markdown. Rendered sanitized (never as HTML from the user). */
  body: z.string().max(NOTE_BODY_MAX_LENGTH),
  /** A sticky note's color, or a note's accent; null for the default. */
  color: hexColorSchema.nullable(),
  /** Pinned notes list first. */
  pinned: z.boolean(),
  /** The task this note is about, if any. Kept when the task is deleted (so undoing the delete keeps the
   *  link, and sync may bring a note before its task): a link to a task that isn't there reads as none. */
  taskId: idSchema.nullable(),
  /** The calendar event this note is about, if any (events come with v0.14). */
  eventId: idSchema.nullable(),
  /** Manual position: the sticky board's arrangement, and the order within pinned/unpinned notes. */
  order: z.number(),
  createdAt: z.string(),
  updatedAt: updatedAtSchema
})
export type Note = z.infer<typeof noteSchema>

/** What creating a note takes; everything else starts at its default. */
export const newNoteSchema = noteSchema
  .pick({ kind: true, title: true, body: true })
  .extend(noteSchema.pick({ color: true, pinned: true, taskId: true, eventId: true, order: true }).partial().shape)
export type NewNote = z.infer<typeof newNoteSchema>

/** A partial edit: any field but the id and timestamps. */
export const noteUpdateSchema = noteSchema.omit({ id: true, createdAt: true, updatedAt: true }).partial()
export type NoteUpdate = z.infer<typeof noteUpdateSchema>
