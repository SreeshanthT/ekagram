import { randomUUID } from 'node:crypto'
import {
  adminAnnouncementSchema,
  announcementInputSchema,
  announcementPlatformSchema,
  announcementSchema
} from '@ekagram/contract'
import { and, desc, eq, gt, isNull, lte, not, or, sql } from 'drizzle-orm'
import type { FastifyPluginAsyncZod, ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { audit } from '../admin/audit'
import { requireStepUp } from '../admin/stepUp'
import { currentUser } from '../auth/plugin'
import type { Db, Tx } from '../db/client'
import { announcements, entitlements } from '../db/schema'
import { hasPro } from '../entitlements/service'
import { notFound } from '../errors'

type Row = typeof announcements.$inferSelect

const forAdmin = (row: Row) => ({
  id: row.id,
  title: row.title,
  body: row.body,
  kind: row.kind,
  platforms: row.platforms as ('web' | 'desktop' | 'android')[],
  plans: row.plans as ('free' | 'pro')[],
  startsAt: row.startsAt.toISOString(),
  endsAt: row.endsAt?.toISOString() ?? null,
  published: row.published,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString()
})

/** The audit's record of one: what an admin wrote. */
const recorded = (row: Row) => {
  const { id, title, body, kind, platforms, plans, startsAt, endsAt, published } = forAdmin(row)
  return { id, title, body, kind, platforms, plans, startsAt, endsAt, published }
}

/**
 * Announcements (#160). Apps ask GET /announcements for their platform, signed in or not (signed out
 * counts as Free), and get only those meant for them now: the server decides who sees what. Admins
 * write them with a recent step-up, every change audited.
 */
export const announcementRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    '/announcements',
    {
      schema: {
        tags: ['announcements'],
        querystring: z.object({ platform: announcementPlatformSchema }),
        response: { 200: z.object({ announcements: z.array(announcementSchema) }) }
      }
    },
    async (request, reply) => {
      // Signed in: their plan. Signed out (or an expired session): Free.
      // (Apps poll this in the background, so it isn't counted as the account being active.)
      const userId = await app.optionalUser(request)
      const now = new Date()
      let plan: 'free' | 'pro' = 'free'
      if (userId) {
        const [row] = await db.select().from(entitlements).where(eq(entitlements.userId, userId))
        if (hasPro(row, now)) plan = 'pro'
      }
      const rows = await db
        .select()
        .from(announcements)
        .where(
          and(
            eq(announcements.published, true),
            lte(announcements.startsAt, now),
            or(isNull(announcements.endsAt), gt(announcements.endsAt, now)),
            or(
              sql`cardinality(${announcements.platforms}) = 0`,
              sql`${request.query.platform} = ANY(${announcements.platforms})`
            ),
            or(sql`cardinality(${announcements.plans}) = 0`, sql`${plan} = ANY(${announcements.plans})`)
          )
        )
        .orderBy(desc(announcements.startsAt))
        .limit(10)
      // Depends on who's asking, which changes on sign-in: never answered from a cache.
      reply.header('cache-control', 'private, no-store')
      return {
        announcements: rows.map((r) => ({
          id: r.id,
          version: r.updatedAt.toISOString(),
          title: r.title,
          body: r.body,
          kind: r.kind
        }))
      }
    }
  )

  await app.register(async (instance) => {
    const admin = instance.withTypeProvider<ZodTypeProvider>()
    admin.addHook('onRequest', admin.requireAdmin)
    const stepUp = requireStepUp(db)
    const params = z.object({ id: z.string().min(1).max(200) })

    admin.get(
      '/admin/announcements',
      { schema: { tags: ['admin'], response: { 200: z.object({ announcements: z.array(adminAnnouncementSchema) }) } } },
      async () => {
        // Every one still to show (live or scheduled), however old, so it can always be changed or
        // taken down; then the newest of the rest.
        const now = new Date()
        const current = or(isNull(announcements.endsAt), gt(announcements.endsAt, now))
        const [open, recent] = await Promise.all([
          db.select().from(announcements).where(current).orderBy(desc(announcements.createdAt)),
          db.select().from(announcements).where(not(current!)).orderBy(desc(announcements.createdAt)).limit(100)
        ])
        const rows = [...open, ...recent].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        return { announcements: rows.map(forAdmin) }
      }
    )

    const values = (input: z.infer<typeof announcementInputSchema>) => ({
      title: input.title,
      body: input.body,
      kind: input.kind,
      platforms: [...new Set(input.platforms)],
      plans: [...new Set(input.plans)],
      startsAt: new Date(input.startsAt),
      endsAt: input.endsAt ? new Date(input.endsAt) : null,
      published: input.published
    })

    admin.post(
      '/admin/announcements',
      {
        onRequest: stepUp,
        schema: { tags: ['admin'], body: announcementInputSchema, response: { 200: adminAnnouncementSchema } }
      },
      async (request) => {
        const actor = currentUser(request).id
        const row = await db.transaction(async (tx) => {
          const [created] = await tx
            .insert(announcements)
            .values({ id: randomUUID(), ...values(request.body), createdBy: actor })
            .returning()
          await audit(tx, actor, 'announcement.create', `announcement:${created!.id}`, null, recorded(created!))
          return created!
        })
        return forAdmin(row)
      }
    )

    /** The announcement, locked for the change (so the audit's "before" is what it replaced). */
    const existing = async (tx: Tx, id: string) => {
      const [row] = await tx.select().from(announcements).where(eq(announcements.id, id)).for('update')
      if (!row) throw notFound('Announcement not found')
      return row
    }

    admin.put(
      '/admin/announcements/:id',
      {
        onRequest: stepUp,
        schema: { tags: ['admin'], params, body: announcementInputSchema, response: { 200: adminAnnouncementSchema } }
      },
      async (request) => {
        const actor = currentUser(request).id
        const row = await db.transaction(async (tx) => {
          const before = await existing(tx, request.params.id)
          const [updated] = await tx
            .update(announcements)
            .set({ ...values(request.body), updatedAt: new Date() })
            .where(eq(announcements.id, before.id))
            .returning()
          await audit(
            tx,
            actor,
            'announcement.update',
            `announcement:${before.id}`,
            recorded(before),
            recorded(updated!)
          )
          return updated!
        })
        return forAdmin(row)
      }
    )

    admin.delete(
      '/admin/announcements/:id',
      {
        onRequest: stepUp,
        schema: { tags: ['admin'], params, response: { 200: z.object({ ok: z.literal(true) }) } }
      },
      async (request) => {
        const actor = currentUser(request).id
        await db.transaction(async (tx) => {
          const before = await existing(tx, request.params.id)
          await tx.delete(announcements).where(eq(announcements.id, before.id))
          await audit(tx, actor, 'announcement.delete', `announcement:${before.id}`, recorded(before), null)
        })
        return { ok: true as const }
      }
    )
  })
}
