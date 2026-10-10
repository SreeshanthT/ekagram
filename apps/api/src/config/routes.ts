import { createHash } from 'node:crypto'
import {
  REMOTE_CONFIG,
  REMOTE_CONFIG_KEYS,
  remoteConfigKeySchema,
  remoteConfigSchema,
  remoteConfigValueSchema,
  type RemoteConfigKey
} from '@ekagram/contract'
import { eq } from 'drizzle-orm'
import type { FastifyPluginAsyncZod, ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { audit } from '../admin/audit'
import { requireStepUp } from '../admin/stepUp'
import { currentUser } from '../auth/plugin'
import { excluded, type Db, type Tx } from '../db/client'
import { remoteConfig, users } from '../db/schema'
import { AppError } from '../errors'
import { RequestValidationError } from '../validation'
import { valuesFrom, type RemoteConfigService } from './remoteConfig'

/** How long a client or proxy may reuse an answer. With the server's 15 s and the apps' 4-minute poll,
 *  a change reaches every app within 5 minutes (#159). */
const CLIENT_CACHE_SECONDS = 45

/** Whether an If-None-Match header names this ETag (in a list, or weakened by a proxy: W/"…"). */
const matches = (header: string | undefined, etag: string) =>
  !!header &&
  header
    .split(',')
    .map((tag) => tag.trim().replace(/^W\//, ''))
    .some((tag) => tag === etag || tag === '*')

const adminEntrySchema = z.object({
  key: remoteConfigKeySchema,
  kind: z.enum(['flag', 'version']),
  description: z.string(),
  default: z.union([z.boolean(), z.string()]),
  value: z.union([z.boolean(), z.string()]),
  /** Whether the value is a stored change (false: the default). */
  changed: z.boolean(),
  updatedAt: z.string().nullable(),
  updatedBy: z.string().nullable()
})

/** A key's value as stored now, locked for the change (concurrent admins can't both record the same
 *  "before"): the stored value, or the default when there's none. */
async function storedValue(tx: Tx, key: RemoteConfigKey) {
  const [row] = await tx.select().from(remoteConfig).where(eq(remoteConfig.key, key)).for('update')
  return valuesFrom(row ? [row] : [])[key]
}

/**
 * Remote config (#159). GET /config is public: every app reads it, signed in or not (an old app must
 * learn it's too old even signed out), cached by clients and proxies. Admins change it here, with a
 * recent step-up, and every change is in the audit log with what it replaced.
 */
export const remoteConfigRoutes: FastifyPluginAsyncZod<{ db: Db; service: RemoteConfigService }> = async (
  app,
  { db, service }
) => {
  app.get(
    '/config',
    { schema: { tags: ['config'], response: { 200: remoteConfigSchema, 304: z.null() } } },
    async (request, reply) => {
      const values = await service.values()
      const etag = `"${createHash('sha256').update(JSON.stringify(values)).digest('base64url').slice(0, 22)}"`
      reply.header('cache-control', `public, max-age=${CLIENT_CACHE_SECONDS}`).header('etag', etag)
      if (matches(request.headers['if-none-match'], etag)) return reply.code(304).send(null)
      return values
    }
  )

  await app.register(async (instance) => {
    // A plugin of its own, so only the admin routes need the admin role.
    const admin = instance.withTypeProvider<ZodTypeProvider>()
    admin.addHook('onRequest', admin.requireAdmin)
    const stepUp = requireStepUp(db)

    admin.get(
      '/admin/config',
      { schema: { tags: ['admin'], response: { 200: z.object({ entries: z.array(adminEntrySchema) }) } } },
      async () => {
        const rows = await db
          .select({ row: remoteConfig, email: users.email })
          .from(remoteConfig)
          .leftJoin(users, eq(users.id, remoteConfig.updatedBy))
        const values = valuesFrom(rows.map((r) => r.row))
        const stored = new Map(rows.map((r) => [r.row.key, r]))
        return {
          entries: REMOTE_CONFIG_KEYS.map((key) => {
            const row = stored.get(key)
            return {
              key,
              kind: REMOTE_CONFIG[key].kind,
              description: REMOTE_CONFIG[key].description,
              default: REMOTE_CONFIG[key].default,
              value: values[key],
              changed: !!row,
              updatedAt: row?.row.updatedAt.toISOString() ?? null,
              updatedBy: row?.email ?? null
            }
          })
        }
      }
    )

    /** Sets one key (a recent step-up). */
    admin.put(
      '/admin/config/:key',
      {
        onRequest: stepUp,
        schema: {
          tags: ['admin'],
          params: z.object({ key: remoteConfigKeySchema }),
          body: z.object({ value: z.union([z.boolean(), z.string()]) }),
          response: { 200: z.object({ ok: z.literal(true) }) }
        }
      },
      async (request) => {
        const { key } = request.params
        const parsed = remoteConfigValueSchema(key).safeParse(request.body.value)
        if (!parsed.success) throw new RequestValidationError('body', parsed.error.issues)
        const actor = currentUser(request).id
        await db.transaction(async (tx) => {
          const before = await storedValue(tx, key)
          await tx
            .insert(remoteConfig)
            .values({ key, value: parsed.data, updatedBy: actor, updatedAt: new Date() })
            .onConflictDoUpdate({
              target: remoteConfig.key,
              set: { value: excluded('value'), updatedBy: excluded('updated_by'), updatedAt: excluded('updated_at') }
            })
          await audit(tx, actor, 'config.set', `config:${key}`, { value: before }, { value: parsed.data })
        })
        service.invalidate()
        return { ok: true as const }
      }
    )

    /** Back to the key's default (a recent step-up). */
    admin.delete(
      '/admin/config/:key',
      {
        onRequest: stepUp,
        schema: {
          tags: ['admin'],
          params: z.object({ key: remoteConfigKeySchema }),
          response: { 200: z.object({ ok: z.literal(true) }) }
        }
      },
      async (request) => {
        const { key } = request.params
        const actor = currentUser(request).id
        await db.transaction(async (tx) => {
          const before = await storedValue(tx, key)
          const removed = await tx.delete(remoteConfig).where(eq(remoteConfig.key, key)).returning()
          if (removed.length === 0) throw new AppError(404, 'not_found', 'That key already has its default')
          await audit(
            tx,
            actor,
            'config.reset',
            `config:${key}`,
            { value: before },
            { value: REMOTE_CONFIG[key].default }
          )
        })
        service.invalidate()
        return { ok: true as const }
      }
    )
  })
}
