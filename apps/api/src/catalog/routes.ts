import { randomUUID } from 'node:crypto'
import {
  adminCatalogItemSchema,
  catalogAssetLinkSchema,
  catalogItemInputSchema,
  catalogItemSchema,
  type CatalogItemInput
} from '@ekagram/contract'
import { and, asc, eq, isNotNull } from 'drizzle-orm'
import type { FastifyPluginAsyncZod, ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { audit } from '../admin/audit'
import { requireStepUp } from '../admin/stepUp'
import { currentUser } from '../auth/plugin'
import type { Db, Tx } from '../db/client'
import { catalogItems } from '../db/schema'
import type { EntitlementService } from '../entitlements/service'
import { AppError, notFound } from '../errors'
import { etagOf, matchesEtag } from '../etag'
import { DOWNLOAD_LINK_SECONDS, type Storage } from '../storage/storage'

type Row = typeof catalogItems.$inferSelect

/** How long a client or proxy may reuse the catalog: new items reach apps within minutes. */
const CATALOG_CACHE_SECONDS = 300
/** How long an instance reuses its own copy (every app polls GET /catalog; an admin's change on this
 *  instance clears it at once). */
const SERVER_CACHE_MS = 15_000

/** Apps and the dashboard list items in the same order: by type, the order set, then name. */
const LISTING = [asc(catalogItems.type), asc(catalogItems.sortOrder), asc(catalogItems.name), asc(catalogItems.id)]

/** A published item, as every app sees it (a published item always has a file, so its details too). */
const forApps = (row: Row) => ({
  id: row.id,
  type: row.type,
  name: row.name,
  category: row.category,
  tier: row.tier,
  version: row.version,
  sortOrder: row.sortOrder,
  mime: row.mime ?? 'application/octet-stream',
  sizeBytes: row.sizeBytes ?? 0,
  durationMs: row.durationMs,
  checksum: row.checksum
})

/** Any item, drafts and items without a file included. */
const forAdmin = (row: Row) => ({
  id: row.id,
  type: row.type,
  name: row.name,
  category: row.category,
  tier: row.tier,
  version: row.version,
  sortOrder: row.sortOrder,
  mime: row.mime,
  sizeBytes: row.sizeBytes,
  durationMs: row.durationMs,
  checksum: row.checksum,
  published: row.published,
  hasAsset: row.assetKey !== null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString()
})

/** The audit's record of one: what an admin decides about it, and where its file is (so a deleted
 *  item's file can still be found). */
const recorded = (row: Row) => ({
  type: row.type,
  name: row.name,
  category: row.category,
  tier: row.tier,
  sortOrder: row.sortOrder,
  published: row.published,
  assetKey: row.assetKey
})

const unchanged = (row: Row, input: CatalogItemInput) =>
  row.type === input.type &&
  row.name === input.name &&
  row.category === input.category &&
  row.tier === input.tier &&
  row.sortOrder === input.sortOrder

const storageUnavailable = () => new AppError(503, 'unavailable', 'Downloads aren’t available right now.')

/**
 * The content catalog (#154). GET /catalog lists what's published, to anyone, cached with an ETag; a
 * file is downloaded through a short-lived link from GET /catalog/:id/asset, and a Pro item's only for
 * an account whose plan includes the Pro catalog (the `catalog.pro` limit). Admins manage items with a
 * recent step-up, every change audited; an item can be published only once it has a file (#155
 * uploads them).
 */
export const catalogRoutes: FastifyPluginAsyncZod<{
  db: Db
  storage: Storage | null
  entitlements: EntitlementService
}> = async (app, { db, storage, entitlements }) => {
  const params = z.object({ id: z.string().min(1).max(200) })

  let cached: { at: number; body: { items: ReturnType<typeof forApps>[] }; etag: string } | null = null
  /** Bumped by an admin's change: a read that started before it mustn't refill the cache. */
  let generation = 0
  const published = async () => {
    if (cached && Date.now() - cached.at < SERVER_CACHE_MS) return cached
    const started = generation
    const rows = await db
      .select()
      .from(catalogItems)
      .where(and(eq(catalogItems.published, true), isNotNull(catalogItems.assetKey)))
      .orderBy(...LISTING)
    const body = { items: rows.map(forApps) }
    const fresh = { at: Date.now(), body, etag: etagOf(body) }
    if (started === generation) cached = fresh
    return fresh
  }
  const changed = () => {
    generation++
    cached = null
  }

  app.get(
    '/catalog',
    {
      schema: {
        tags: ['catalog'],
        response: { 200: z.object({ items: z.array(catalogItemSchema) }), 304: z.null() }
      }
    },
    async (request, reply) => {
      const { body, etag } = await published()
      reply.header('cache-control', `public, max-age=${CATALOG_CACHE_SECONDS}`).header('etag', etag)
      if (matchesEtag(request.headers['if-none-match'], etag)) return reply.code(304).send(null)
      return body
    }
  )

  app.get(
    '/catalog/:id/asset',
    { schema: { tags: ['catalog'], params, response: { 200: catalogAssetLinkSchema } } },
    async (request, reply) => {
      const [row] = await db
        .select()
        .from(catalogItems)
        .where(and(eq(catalogItems.id, request.params.id), eq(catalogItems.published, true)))
      if (!row?.assetKey) throw notFound('Item not found')
      if (row.tier === 'pro') {
        const userId = await app.optionalUser(request)
        if (!(await entitlements.limitOf(db, userId, 'catalog.pro'))) {
          if (!userId) throw new AppError(401, 'unauthorized', 'Sign in with a Pro account to download this.')
          throw new AppError(403, 'pro_required', 'This is part of Pro.')
        }
      }
      if (!storage) throw storageUnavailable()
      // Before signing: the link is signed for this moment, so it never outlives what's said here.
      const signedAt = Date.now()
      const url = await storage.downloadUrl(row.assetKey, {
        expiresIn: DOWNLOAD_LINK_SECONDS,
        contentType: row.mime ?? undefined
      })
      // A link for this caller, for a few minutes: never kept by a cache.
      reply.header('cache-control', 'private, no-store')
      return { url, expiresAt: new Date(signedAt + DOWNLOAD_LINK_SECONDS * 1000).toISOString() }
    }
  )

  await app.register(async (instance) => {
    const admin = instance.withTypeProvider<ZodTypeProvider>()
    admin.addHook('onRequest', admin.requireAdmin)
    // Any change: the public catalog is read afresh.
    admin.addHook('onResponse', async (request) => {
      if (request.method !== 'GET') changed()
    })
    const stepUp = requireStepUp(db)

    admin.get(
      '/admin/catalog',
      { schema: { tags: ['admin'], response: { 200: z.object({ items: z.array(adminCatalogItemSchema) }) } } },
      async () => ({
        items: (
          await db
            .select()
            .from(catalogItems)
            .orderBy(...LISTING)
        ).map(forAdmin)
      })
    )

    admin.post(
      '/admin/catalog',
      {
        onRequest: stepUp,
        schema: { tags: ['admin'], body: catalogItemInputSchema, response: { 200: adminCatalogItemSchema } }
      },
      async (request) => {
        const actor = currentUser(request).id
        const row = await db.transaction(async (tx) => {
          const [created] = await tx
            .insert(catalogItems)
            .values({ id: randomUUID(), ...request.body, createdBy: actor })
            .returning()
          await audit(tx, actor, 'catalog.create', `catalog:${created!.id}`, null, recorded(created!))
          return created!
        })
        return forAdmin(row)
      }
    )

    /** The item, locked for the change (so the audit's "before" is what it replaced). */
    const existing = async (tx: Tx, id: string) => {
      const [row] = await tx.select().from(catalogItems).where(eq(catalogItems.id, id)).for('update')
      if (!row) throw notFound('Item not found')
      return row
    }

    admin.put(
      '/admin/catalog/:id',
      {
        onRequest: stepUp,
        schema: { tags: ['admin'], params, body: catalogItemInputSchema, response: { 200: adminCatalogItemSchema } }
      },
      async (request) => {
        const actor = currentUser(request).id
        const row = await db.transaction(async (tx) => {
          const before = await existing(tx, request.params.id)
          // Saved again as it was (a second click): nothing changed, nothing recorded.
          if (unchanged(before, request.body)) return before
          // A file is of its type (audio for a sound, an image for a theme): the type is fixed once
          // there is one.
          if (before.assetKey && request.body.type !== before.type) {
            throw new AppError(409, 'conflict', 'An item with a file keeps its type. Create a new item instead.', {
              reason: 'type_fixed'
            })
          }
          const [updated] = await tx
            .update(catalogItems)
            .set({ ...request.body, updatedAt: new Date() })
            .where(eq(catalogItems.id, before.id))
            .returning()
          await audit(tx, actor, 'catalog.update', `catalog:${before.id}`, recorded(before), recorded(updated!))
          return updated!
        })
        return forAdmin(row)
      }
    )

    admin.put(
      '/admin/catalog/:id/published',
      {
        onRequest: stepUp,
        schema: {
          tags: ['admin'],
          params,
          body: z.object({ published: z.boolean() }),
          response: { 200: adminCatalogItemSchema }
        }
      },
      async (request) => {
        const actor = currentUser(request).id
        const { published: publish } = request.body
        const row = await db.transaction(async (tx) => {
          const before = await existing(tx, request.params.id)
          if (publish && !before.assetKey) {
            throw new AppError(409, 'conflict', 'Upload its file before publishing it.', { reason: 'no_asset' })
          }
          if (before.published === publish) return before
          const [updated] = await tx
            .update(catalogItems)
            .set({ published: publish, updatedAt: new Date() })
            .where(eq(catalogItems.id, before.id))
            .returning()
          await audit(
            tx,
            actor,
            publish ? 'catalog.publish' : 'catalog.unpublish',
            `catalog:${before.id}`,
            recorded(before),
            recorded(updated!)
          )
          return updated!
        })
        return forAdmin(row)
      }
    )

    admin.delete(
      '/admin/catalog/:id',
      {
        onRequest: stepUp,
        schema: { tags: ['admin'], params, response: { 200: z.object({ ok: z.literal(true) }) } }
      },
      async (request) => {
        const actor = currentUser(request).id
        const deleted = await db.transaction(async (tx) => {
          const before = await existing(tx, request.params.id)
          // Published, apps may be using it: take it down first, so deleting is a decision of its own.
          if (before.published) {
            throw new AppError(409, 'conflict', 'Unpublish it before deleting it.', { reason: 'published' })
          }
          await tx.delete(catalogItems).where(eq(catalogItems.id, before.id))
          await audit(tx, actor, 'catalog.delete', `catalog:${before.id}`, recorded(before), null)
          return before
        })
        // Its file goes too, once the item is gone for certain. If that fails the file is only
        // orphaned (no item points to it, and the audit entry records its key), so the delete stands.
        if (deleted.assetKey && storage) {
          await storage.deleteObject(deleted.assetKey).catch((err: unknown) => {
            request.log.warn({ err, key: deleted.assetKey }, 'catalog file not deleted from storage')
          })
        }
        return { ok: true as const }
      }
    )
  })
}
