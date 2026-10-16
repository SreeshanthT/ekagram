import { randomUUID } from 'node:crypto'
import {
  isRecipeType,
  adminCatalogItemSchema,
  catalogAssetLinkSchema,
  catalogItemInputSchema,
  catalogItemSchema,
  type CatalogItemInput
} from '@ekagram/contract'
import { and, eq, isNotNull, or } from 'drizzle-orm'
import type { FastifyReply } from 'fastify'
import type { FastifyPluginAsyncZod, ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { audit } from '../admin/audit'
import { requireStepUp } from '../admin/stepUp'
import { currentUser } from '../auth/plugin'
import type { Db, Tx } from '../db/client'
import { catalogItems, catalogUploads } from '../db/schema'
import type { EntitlementService } from '../entitlements/service'
import { AppError, notFound } from '../errors'
import { etagOf, matchesEtag } from '../etag'
import { DOWNLOAD_LINK_SECONDS, type Storage } from '../storage/storage'
import { NORMALIZED_AUDIO, SQUARE_IMAGE } from './media'
import { registerCatalogUploadRoutes } from './uploadRoutes'
import { LISTING, adminView, forAdmin, forApps, processingOf, type CatalogRow } from './view'

type Row = CatalogRow

/** How long a client or proxy may reuse the catalog: new items reach apps within minutes. */
const CATALOG_CACHE_SECONDS = 300
/** How long an instance reuses its own copy (every app polls GET /catalog; an admin's change on this
 *  instance clears it at once). */
const SERVER_CACHE_MS = 15_000

/** The audit's record of one: what an admin decides about it, and where its file is (so a deleted
 *  item's file can still be found). */
const recorded = (row: Row) => ({
  type: row.type,
  name: row.name,
  category: row.category,
  tier: row.tier,
  sortOrder: row.sortOrder,
  published: row.published,
  assetKey: row.assetKey,
  imageKey: row.imageKey,
  previewKey: row.previewKey,
  recipe: row.recipe
})

const unchanged = (row: Row, input: CatalogItemInput) =>
  row.type === input.type &&
  row.name === input.name &&
  row.category === input.category &&
  row.tier === input.tier &&
  row.sortOrder === input.sortOrder &&
  sameRecipe(row.recipe, input.recipe ?? null)

/** Recipes compared by what they hold (jsonb keeps its own key order). */
const sameRecipe = (a: unknown, b: unknown) => canonical(a) === canonical(b)
const canonical = (v: unknown): string =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? `{${Object.keys(v)
        .sort()
        .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
        .join(',')}}`
    : JSON.stringify(v ?? null)

/** A second item for a preset or end sound that already has one (the recipe index). */
const isDuplicate = (err: unknown): boolean => {
  for (let e: unknown = err; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    if ((e as { code?: unknown }).code === '23505') return true
  }
  return false
}
const duplicate = () =>
  new AppError(409, 'conflict', 'That preset already has an item. Tune that one instead.', { reason: 'duplicate' })

const notAFile = () =>
  new AppError(409, 'conflict', 'A synthesized item has no file: it’s played from its recipe.', {
    reason: 'not_a_file'
  })

const storageUnavailable = () => new AppError(503, 'unavailable', 'Downloads aren’t available right now.')

/** A short-lived link to a stored file, for this caller: never kept by a cache. */
async function link(reply: FastifyReply, storage: Storage, key: string, mime: string | null) {
  // Before signing: the link is signed for this moment, so it never outlives what's said here.
  const signedAt = Date.now()
  const url = await storage.downloadUrl(key, { expiresIn: DOWNLOAD_LINK_SECONDS, contentType: mime ?? undefined })
  reply.header('cache-control', 'private, no-store')
  return { url, expiresAt: new Date(signedAt + DOWNLOAD_LINK_SECONDS * 1000).toISOString() }
}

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
  /** An upload is ready to be processed (the server runs the worker at once). */
  onQueued?: () => void
}> = async (app, { db, storage, entitlements, onQueued }) => {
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
      .where(
        and(eq(catalogItems.published, true), or(isNotNull(catalogItems.assetKey), isNotNull(catalogItems.recipe)))
      )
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
      if (row?.recipe) throw notAFile()
      if (!row?.assetKey) throw notFound('Item not found')
      if (row.tier === 'pro') {
        const userId = await app.optionalUser(request)
        if (!(await entitlements.limitOf(db, userId, 'catalog.pro'))) {
          if (!userId) throw new AppError(401, 'unauthorized', 'Sign in with a Pro account to download this.')
          throw new AppError(403, 'pro_required', 'This is part of Pro.')
        }
      }
      if (!storage) throw storageUnavailable()
      return link(reply, storage, row.assetKey, row.mime)
    }
  )

  // A sound's picture and its preview: for everyone, Pro or not (the picker shows every sound, and
  // lets anyone hear a Pro one before choosing).
  for (const [path, keyOf, mime] of [
    ['image', (row: Row) => row.imageKey, SQUARE_IMAGE.mime],
    ['preview', (row: Row) => row.previewKey, NORMALIZED_AUDIO.mime]
  ] as const) {
    app.get(
      `/catalog/:id/${path}`,
      { schema: { tags: ['catalog'], params, response: { 200: catalogAssetLinkSchema } } },
      async (request, reply) => {
        const [row] = await db
          .select()
          .from(catalogItems)
          .where(and(eq(catalogItems.id, request.params.id), eq(catalogItems.published, true)))
        const key = row ? keyOf(row) : null
        if (!key) throw notFound(path === 'image' ? 'This item has no picture' : 'This item has no preview')
        if (!storage) throw storageUnavailable()
        return link(reply, storage, key, mime)
      }
    )
  }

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
      async () => {
        const rows = await db
          .select()
          .from(catalogItems)
          .orderBy(...LISTING)
        const processing = await processingOf(
          db,
          rows.map((r) => r.id)
        )
        return { items: rows.map((r) => forAdmin(r, processing)) }
      }
    )

    admin.post(
      '/admin/catalog',
      {
        onRequest: stepUp,
        schema: { tags: ['admin'], body: catalogItemInputSchema, response: { 200: adminCatalogItemSchema } }
      },
      async (request) => {
        const actor = currentUser(request).id
        const { recipe = null, ...input } = request.body
        const row = await db
          .transaction(async (tx) => {
            const [created] = await tx
              .insert(catalogItems)
              // A recipe's version starts at 1: there's something to play from the start.
              .values({ id: randomUUID(), ...input, recipe, version: recipe ? 1 : 0, createdBy: actor })
              .returning()
            await audit(tx, actor, 'catalog.create', `catalog:${created!.id}`, null, recorded(created!))
            return created!
          })
          .catch((err: unknown) => {
            throw isDuplicate(err) ? duplicate() : err
          })
        return adminView(db, row)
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
        const { recipe = null, ...input } = request.body
        const row = await db.transaction(async (tx) => {
          const before = await existing(tx, request.params.id)
          // Saved again as it was (a second click): nothing changed, nothing recorded.
          if (unchanged(before, request.body)) return before
          // A synthesized item stays one, of its type (and an item with a file never becomes one).
          if ((before.recipe !== null || isRecipeType(input.type)) && input.type !== before.type) {
            throw new AppError(409, 'conflict', 'A synthesized item keeps its type. Create a new item instead.', {
              reason: 'type_fixed'
            })
          }
          // A file is of its type (audio for a sound, an image for a theme): the type is fixed once
          // there is one.
          if ((before.assetKey || before.imageKey) && request.body.type !== before.type) {
            throw new AppError(409, 'conflict', 'An item with a file keeps its type. Create a new item instead.', {
              reason: 'type_fixed'
            })
          }
          // A new recipe is a new version: apps play it, not the one they kept.
          const retuned = !sameRecipe(before.recipe, recipe)
          const [updated] = await tx
            .update(catalogItems)
            .set({ ...input, recipe, ...(retuned ? { version: before.version + 1 } : {}), updatedAt: new Date() })
            .where(eq(catalogItems.id, before.id))
            .returning()
            .catch((err: unknown) => {
              throw isDuplicate(err) ? duplicate() : err
            })
          await audit(tx, actor, 'catalog.update', `catalog:${before.id}`, recorded(before), recorded(updated!))
          return updated!
        })
        return adminView(db, row)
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
          if (publish && !before.assetKey && !before.recipe) {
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
        return adminView(db, row)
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
          // Its uploads go with it (cascade): their files too, below.
          const uploads = await tx
            .select({
              key: catalogUploads.key,
              replacedKey: catalogUploads.replacedKey,
              replacedPreviewKey: catalogUploads.replacedPreviewKey
            })
            .from(catalogUploads)
            .where(eq(catalogUploads.itemId, before.id))
          await tx.delete(catalogItems).where(eq(catalogItems.id, before.id))
          await audit(tx, actor, 'catalog.delete', `catalog:${before.id}`, recorded(before), null)
          return { ...before, uploadKeys: uploads.flatMap((u) => [u.key, u.replacedKey, u.replacedPreviewKey]) }
        })
        // Its file goes too, once the item is gone for certain. If that fails the file is only
        // orphaned (no item points to it, and the audit entry records its key), so the delete stands.
        if (storage) {
          for (const key of [deleted.assetKey, deleted.imageKey, deleted.previewKey, ...deleted.uploadKeys]) {
            if (!key) continue
            await storage.deleteObject(key).catch((err: unknown) => {
              request.log.warn({ err, key }, 'catalog file not deleted from storage')
            })
          }
        }
        return { ok: true as const }
      }
    )

    registerCatalogUploadRoutes(admin, { db, storage, stepUp, onQueued })
  })
}
