import { DEFAULT_SETTINGS, settingsSchema, type Settings } from '@ekagram/contract'
import { eq, sql } from 'drizzle-orm'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { currentUser } from '../auth/plugin'
import type { Db } from '../db/client'
import { userSettings } from '../db/schema'

/** The value from the row that conflicted in an upsert (Postgres' EXCLUDED pseudo-table). */
const excluded = (column: string) => sql.raw(`excluded."${column}"`)

type SettingKey = keyof Settings
const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS) as SettingKey[]
const KNOWN = new Set<string>(SETTING_KEYS)

async function storedSettings(db: Db, userId: string): Promise<Partial<Settings>> {
  const rows = await db.select().from(userSettings).where(eq(userSettings.userId, userId))
  return Object.fromEntries(rows.filter((r) => KNOWN.has(r.key)).map((r) => [r.key, r.value])) as Partial<Settings>
}

/** Stored values over the defaults; unknown keys (from older or newer clients) are ignored. */
async function effectiveSettings(db: Db, userId: string): Promise<Settings> {
  return { ...DEFAULT_SETTINGS, ...(await storedSettings(db, userId)) }
}

/**
 * Settings are stored one row per key (like the desktop app). Saving is a PATCH that carries only the
 * settings the user changed, so a device holding an out-of-date copy can't write old values back over
 * changes made elsewhere; edits to different settings on different devices merge. Unlike the desktop
 * IPC boundary, which clamps bad values, the API validates strictly and rejects them.
 */
export const settingsRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  // onRequest, not preHandler: reject anonymous requests before their body is parsed or validated.
  app.addHook('onRequest', app.requireUser)

  app.get('/settings', { schema: { tags: ['settings'], response: { 200: settingsSchema } } }, async (request) =>
    effectiveSettings(db, currentUser(request).id)
  )

  app.patch(
    '/settings',
    { schema: { tags: ['settings'], body: settingsSchema.partial(), response: { 200: settingsSchema } } },
    async (request) => {
      const userId = currentUser(request).id
      const current = await effectiveSettings(db, userId)
      const now = new Date()
      const changed = (Object.keys(request.body) as SettingKey[]).filter(
        (key) => KNOWN.has(key) && JSON.stringify(request.body[key]) !== JSON.stringify(current[key])
      )
      if (changed.length > 0) {
        await db
          .insert(userSettings)
          .values(changed.map((key) => ({ userId, key, value: request.body[key], updatedAt: now })))
          .onConflictDoUpdate({
            target: [userSettings.userId, userSettings.key],
            set: { value: excluded('value'), updatedAt: now }
          })
      }
      return effectiveSettings(db, userId)
    }
  )
}
