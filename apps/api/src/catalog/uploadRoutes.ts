import { randomUUID } from 'node:crypto'
import {
  CATALOG_IMAGE_RULES,
  CATALOG_UPLOAD_RULES,
  adminCatalogItemSchema,
  catalogAssetLinkSchema,
  catalogOrderSchema,
  catalogUploadRequestSchema,
  catalogUploadSchema,
  isRecipeType
} from '@ekagram/contract'
import { and, eq, inArray } from 'drizzle-orm'
import type { FastifyInstance, onRequestHookHandler } from 'fastify'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { audit } from '../admin/audit'
import { currentUser } from '../auth/plugin'
import type { Db } from '../db/client'
import { catalogItems, catalogUploads } from '../db/schema'
import { AppError, notFound } from '../errors'
import { DOWNLOAD_LINK_SECONDS, UPLOAD_LINK_SECONDS, type Storage } from '../storage/storage'
import { SQUARE_IMAGE } from './media'
import { adminView } from './view'

const params = z.object({ id: z.string().min(1).max(200) })
const uploadParams = params.extend({ uploadId: z.string().min(1).max(200) })

const noStorage = () => new AppError(503, 'unavailable', 'File storage isn’t configured on this server.')

/**
 * The dashboard's file handling (#155): an admin asks to upload an item's file and gets a presigned
 * PUT; the browser sends the file straight to storage, then says it's done; the API checks what
 * arrived and queues it for processing (processing.ts), which makes it the item's file. Also a preview
 * link for any item's file, and the items' order. Registered inside the catalog's admin plugin.
 */
export function registerCatalogUploadRoutes(
  admin: FastifyInstance & { withTypeProvider: FastifyInstance['withTypeProvider'] },
  {
    db,
    storage,
    stepUp,
    onQueued
  }: { db: Db; storage: Storage | null; stepUp: onRequestHookHandler; onQueued?: () => void }
) {
  const routes = admin.withTypeProvider<ZodTypeProvider>()

  routes.post(
    '/admin/catalog/:id/uploads',
    {
      onRequest: stepUp,
      schema: {
        tags: ['admin'],
        params,
        body: catalogUploadRequestSchema,
        response: { 200: catalogUploadSchema }
      }
    },
    async (request) => {
      if (!storage) throw noStorage()
      const actor = currentUser(request).id
      const { mime, sizeBytes, kind } = request.body
      const [item] = await db.select().from(catalogItems).where(eq(catalogItems.id, request.params.id))
      if (!item) throw notFound('Item not found')
      if (isRecipeType(item.type)) {
        throw new AppError(409, 'conflict', 'A synthesized item has no file to upload.', { reason: 'not_a_file' })
      }
      const picture = kind === 'image'
      if (picture && !(CATALOG_IMAGE_RULES.types as readonly string[]).includes(item.type)) {
        throw new AppError(400, 'bad_request', `A ${item.type} doesn’t have a picture.`, { reason: 'no_image' })
      }
      const rules = picture ? CATALOG_IMAGE_RULES : CATALOG_UPLOAD_RULES[item.type]
      const what = picture ? 'picture' : `${item.type} file`
      if (!(rules.mimes as readonly string[]).includes(mime)) {
        throw new AppError(400, 'unsupported_media_type', `A ${what} can’t be a ${mime} file.`, {
          allowed: rules.mimes
        })
      }
      if (sizeBytes > rules.maxBytes) {
        throw new AppError(413, 'payload_too_large', `A ${what} can be at most ${rules.maxBytes} bytes.`, {
          maxBytes: rules.maxBytes
        })
      }
      const id = randomUUID()
      const key = `uploads/${item.id}/${id}`
      const replaced = await db.transaction(async (tx) => {
        // A newer upload replaces any of its kind still on its way. Their statuses as they were
        // (RETURNING would give the new one): one being processed is its worker's to clean up, the
        // rest are ours.
        const onTheirWay = and(
          eq(catalogUploads.itemId, item.id),
          eq(catalogUploads.kind, kind),
          inArray(catalogUploads.status, ['pending', 'queued', 'processing'])
        )
        const earlier = await tx
          .select({ key: catalogUploads.key, status: catalogUploads.status })
          .from(catalogUploads)
          .where(onTheirWay)
          .for('update')
        await tx
          .update(catalogUploads)
          .set({
            status: 'failed',
            error: 'Replaced by a newer upload.',
            lockedAt: null,
            leaseId: null,
            updatedAt: new Date()
          })
          .where(onTheirWay)
        await tx
          .insert(catalogUploads)
          .values({ id, itemId: item.id, kind, key, mime, sizeBytes, status: 'pending', createdBy: actor })
        return earlier
      })
      for (const { key: stale, status } of replaced) {
        // A file being processed is the worker's to clean up.
        if (status !== 'processing') await storage.deleteObject(stale).catch(() => {})
      }
      const signedAt = Date.now()
      const url = await storage.uploadUrl(key, { expiresIn: UPLOAD_LINK_SECONDS, contentType: mime })
      return {
        uploadId: id,
        url,
        method: 'PUT' as const,
        headers: { 'content-type': mime },
        expiresAt: new Date(signedAt + UPLOAD_LINK_SECONDS * 1000).toISOString()
      }
    }
  )

  routes.post(
    '/admin/catalog/:id/uploads/:uploadId/complete',
    { schema: { tags: ['admin'], params: uploadParams, response: { 200: adminCatalogItemSchema } } },
    async (request) => {
      if (!storage) throw noStorage()
      const actor = currentUser(request).id
      const [upload] = await db
        .select()
        .from(catalogUploads)
        .where(and(eq(catalogUploads.id, request.params.uploadId), eq(catalogUploads.itemId, request.params.id)))
      // The upload is the one the admin was given (with a step-up): only they can finish it.
      if (!upload || upload.createdBy !== actor) throw notFound('Upload not found')
      if (upload.status !== 'pending') {
        throw new AppError(409, 'conflict', 'This upload isn’t waiting for its file.', { reason: upload.status })
      }
      const stored = await storage.head(upload.key)
      if (!stored) throw new AppError(409, 'conflict', 'The file hasn’t arrived yet.', { reason: 'not_uploaded' })
      if (stored.sizeBytes !== upload.sizeBytes || (stored.contentType ?? '') !== upload.mime) {
        await db
          .update(catalogUploads)
          .set({ status: 'failed', error: 'The file that arrived isn’t the one announced.', updatedAt: new Date() })
          .where(eq(catalogUploads.id, upload.id))
        await storage.deleteObject(upload.key).catch(() => {})
        throw new AppError(400, 'bad_request', 'The file that arrived isn’t the one announced. Upload it again.', {
          reason: 'mismatch'
        })
      }
      const [queued] = await db
        .update(catalogUploads)
        .set({ status: 'queued', updatedAt: new Date() })
        .where(and(eq(catalogUploads.id, upload.id), eq(catalogUploads.status, 'pending')))
        .returning()
      if (!queued)
        throw new AppError(409, 'conflict', 'This upload isn’t waiting for its file.', { reason: 'replaced' })
      onQueued?.()
      const [item] = await db.select().from(catalogItems).where(eq(catalogItems.id, upload.itemId))
      if (!item) throw notFound('Item not found')
      return adminView(db, item)
    }
  )

  routes.get(
    '/admin/catalog/:id/file',
    { schema: { tags: ['admin'], params, response: { 200: catalogAssetLinkSchema } } },
    async (request, reply) => {
      const [item] = await db.select().from(catalogItems).where(eq(catalogItems.id, request.params.id))
      if (!item?.assetKey) throw notFound('This item has no file yet')
      if (!storage) throw noStorage()
      const signedAt = Date.now()
      const url = await storage.downloadUrl(item.assetKey, {
        expiresIn: DOWNLOAD_LINK_SECONDS,
        contentType: item.mime ?? undefined
      })
      reply.header('cache-control', 'private, no-store')
      return { url, expiresAt: new Date(signedAt + DOWNLOAD_LINK_SECONDS * 1000).toISOString() }
    }
  )

  routes.get(
    '/admin/catalog/:id/image',
    { schema: { tags: ['admin'], params, response: { 200: catalogAssetLinkSchema } } },
    async (request, reply) => {
      const [item] = await db.select().from(catalogItems).where(eq(catalogItems.id, request.params.id))
      if (!item?.imageKey) throw notFound('This item has no picture yet')
      if (!storage) throw noStorage()
      const signedAt = Date.now()
      const url = await storage.downloadUrl(item.imageKey, {
        expiresIn: DOWNLOAD_LINK_SECONDS,
        contentType: SQUARE_IMAGE.mime
      })
      reply.header('cache-control', 'private, no-store')
      return { url, expiresAt: new Date(signedAt + DOWNLOAD_LINK_SECONDS * 1000).toISOString() }
    }
  )

  routes.put(
    '/admin/catalog/order',
    {
      onRequest: stepUp,
      schema: { tags: ['admin'], body: catalogOrderSchema, response: { 200: z.object({ ok: z.literal(true) }) } }
    },
    async (request) => {
      const actor = currentUser(request).id
      const ids = [...new Set(request.body.ids)]
      await db.transaction(async (tx) => {
        const rows = await tx
          .select({ id: catalogItems.id, sortOrder: catalogItems.sortOrder })
          .from(catalogItems)
          .where(inArray(catalogItems.id, ids))
          .for('update')
        if (rows.length !== ids.length) throw notFound('Some of these items don’t exist')
        const before = new Map(rows.map((r) => [r.id, r.sortOrder]))
        // Spaced out, so one item can later be put between two without renumbering the rest.
        const after = new Map(ids.map((id, i) => [id, (i + 1) * 10]))
        const moved = ids.filter((id) => before.get(id) !== after.get(id))
        if (moved.length === 0) return
        const at = new Date()
        for (const id of moved) {
          await tx
            .update(catalogItems)
            .set({ sortOrder: after.get(id)!, updatedAt: at })
            .where(eq(catalogItems.id, id))
        }
        await audit(
          tx,
          actor,
          'catalog.reorder',
          'catalog',
          Object.fromEntries(moved.map((id) => [id, before.get(id)])),
          Object.fromEntries(moved.map((id) => [id, after.get(id)]))
        )
      })
      return { ok: true as const }
    }
  )
}
