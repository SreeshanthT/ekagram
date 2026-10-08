import { z } from 'zod'
import { noteSchema } from './note'
import { eventSchema } from './event'
import { projectSchema, savedFilterSchema } from './project'
import { settingsSchema } from './settings'
import { taskSchema } from './task'
import { focusSessionSchema } from './timer'

export const userRoleSchema = z.enum(['user', 'admin'])
export type UserRole = z.infer<typeof userRoleSchema>

/** The signed-in account, as returned by GET /me. */
export const accountSchema = z.object({
  id: z.string(),
  email: z.email(),
  name: z.string(),
  emailVerified: z.boolean(),
  image: z.string().nullable(),
  role: userRoleSchema,
  createdAt: z.string(),
  /** Set while the account is scheduled for deletion: when it and all its data will be erased. */
  deletionScheduledFor: z.string().nullable()
})
export type Account = z.infer<typeof accountSchema>

/** A signed-in session: one per device or browser. Tokens never leave the server. */
export const deviceSessionSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  /** Sessions are refreshed at most once a day, so this is approximate. */
  lastActiveAt: z.string(),
  expiresAt: z.string(),
  /** As reported by the client when it signed in, e.g. a browser or "node" for the desktop app. */
  userAgent: z.string().nullable(),
  /** The session making this request. */
  current: z.boolean(),
  /** Opened by an admin acting as this user (support), not by the user. */
  impersonated: z.boolean()
})
export type DeviceSession = z.infer<typeof deviceSessionSchema>

/** Everything the account holds, as GET /me/export returns it (live records; deletions aren't data). */
export const accountExportSchema = z.object({
  format: z.literal('ekagram-export'),
  version: z.literal(1),
  exportedAt: z.string(),
  account: accountSchema,
  tasks: z.array(taskSchema),
  projects: z.array(projectSchema),
  focusSessions: z.array(focusSessionSchema),
  savedFilters: z.array(savedFilterSchema),
  notes: z.array(noteSchema),
  events: z.array(eventSchema),
  /** Effective settings: stored values over the defaults. */
  settings: settingsSchema,
  /** "Ask doubts" conversations (#150): every message, oldest first, with the task or note it's about. */
  aiConversations: z.array(
    z.object({
      subject: z.object({ kind: z.enum(['task', 'note']), id: z.string() }),
      role: z.enum(['user', 'assistant']),
      content: z.string(),
      createdAt: z.string()
    })
  ),
  /** Devices registered to the account. */
  devices: z.array(
    z.object({ id: z.string(), name: z.string(), platform: z.string(), createdAt: z.string(), lastSeenAt: z.string() })
  ),
  /** Sign-ins (sessions) on record, with what the server saw of them. Never the session tokens. */
  signIns: z.array(
    z.object({
      id: z.string(),
      createdAt: z.string(),
      lastActiveAt: z.string(),
      expiresAt: z.string(),
      userAgent: z.string().nullable(),
      ipAddress: z.string().nullable()
    })
  )
})
export type AccountExport = z.infer<typeof accountExportSchema>

export const accountDeletionSchema = z.object({ deletionScheduledFor: z.string() })
export type AccountDeletion = z.infer<typeof accountDeletionSchema>
