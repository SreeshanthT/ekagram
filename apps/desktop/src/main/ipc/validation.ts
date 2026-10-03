import {
  completeRecurringSchema,
  exportFormatSchema,
  idSchema,
  newProjectSchema,
  eventUpdateSchema,
  newEventSchema,
  newNoteSchema,
  newSavedFilterSchema,
  newTaskSchema,
  noteUpdateSchema,
  taskUpdateSchema
} from '@ekagram/contract'

// Runtime validation for IPC payloads. TypeScript's parameter types on ipcMain.handle callbacks
// are compile-time only — a compromised or misbehaving renderer can send anything over the wire,
// so every field here is re-checked at the boundary rather than trusted from the type annotation.
// The schemas themselves live in @ekagram/contract so the API enforces exactly the same rules.

export const taskSchemas = {
  id: idSchema,
  newTask: newTaskSchema,
  taskUpdate: taskUpdateSchema,
  completeRecurring: completeRecurringSchema
}

export const projectSchemas = {
  id: idSchema,
  newProject: newProjectSchema
}

export const filterSchemas = {
  id: idSchema,
  newSavedFilter: newSavedFilterSchema
}

export const noteSchemas = {
  id: idSchema,
  newNote: newNoteSchema,
  noteUpdate: noteUpdateSchema
}

export const eventSchemas = {
  id: idSchema,
  newEvent: newEventSchema,
  eventUpdate: eventUpdateSchema
}

export const exportSchemas = {
  format: exportFormatSchema
}

export const timerSchemas = {
  /** A task or calendar event to focus on, or none. */
  link: idSchema.nullable()
}
