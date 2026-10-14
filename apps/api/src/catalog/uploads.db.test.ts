import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { App } from '../app'
import { adminAuditLog, catalogItems, catalogUploads } from '../db/schema'
import { createTestApp } from '../test/app'
import { createTestDatabase, type TestDatabase } from '../test/db'
import { createSignedInUser } from '../test/factories'
import { createFakeMediaTools, createMemoryStorage, fakeMedia } from '../test/memoryStorage'
import type { Probe } from './media'
import { processCatalogUploads } from './processing'

let t: TestDatabase
let app: App
let admin: Awaited<ReturnType<typeof createSignedInUser>>
const storage = createMemoryStorage()
const media = createFakeMediaTools()
const queued = vi.fn()

beforeAll(async () => {
  t = await createTestDatabase()
  ;({ app } = await createTestApp(t, { storage, onCatalogQueued: queued }))
  admin = await createSignedInUser(t.db, { admin: true })
})

afterAll(async () => {
  await app?.close()
  await t?.destroy()
})

beforeEach(async () => {
  await t.db.delete(catalogItems)
  storage.objects.clear()
  queued.mockClear()
})

const process = () => processCatalogUploads({ db: t.db, storage, media })
const audio = (durationMs = 60_000) => fakeMedia({ kind: 'audio', durationMs })

const createItem = async (type = 'sound') =>
  (
    await app.inject({
      method: 'POST',
      url: '/admin/catalog',
      headers: admin.headers,
      payload: { type, name: 'Rain', category: 'Nature', tier: 'free', sortOrder: 0 }
    })
  ).json().id as string
const requestUpload = (id: string, mime: string, sizeBytes: number, who = admin, kind?: 'file' | 'image') =>
  app.inject({
    method: 'POST',
    url: `/admin/catalog/${id}/uploads`,
    headers: who.headers,
    payload: { mime, sizeBytes, kind }
  })
const complete = (id: string, uploadId: string, who = admin) =>
  app.inject({ method: 'POST', url: `/admin/catalog/${id}/uploads/${uploadId}/complete`, headers: who.headers })
/** The whole upload, as the dashboard does it: ask, PUT the file, say it's done. */
const upload = async (id: string, body: string, mime = 'audio/wav', kind?: 'file' | 'image') => {
  const res = await requestUpload(id, mime, Buffer.byteLength(body), admin, kind)
  expect(res.statusCode, res.body).toBe(200)
  const { uploadId, url } = res.json()
  storage.put(new URL(url).pathname.slice(1), body, mime)
  const done = await complete(id, uploadId)
  expect(done.statusCode, done.body).toBe(200)
  return uploadId as string
}
const item = async (id: string) => (await t.db.select().from(catalogItems).where(eq(catalogItems.id, id)))[0]!
const adminItem = async (id: string) =>
  (await app.inject({ method: 'GET', url: '/admin/catalog', headers: admin.headers }))
    .json()
    .items.find((i: { id: string }) => i.id === id)

describe('catalog uploads (#155)', () => {
  it('takes a file from upload to the item’s file: checked, normalized, a new version', async () => {
    const id = await createItem()
    const res = await requestUpload(id, 'audio/wav', 1000)
    const { uploadId, url, method, headers, expiresAt } = res.json()
    expect(method).toBe('PUT')
    expect(headers).toEqual({ 'content-type': 'audio/wav' })
    expect(url).toContain(`uploads/${id}/${uploadId}`)
    expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now() + 25 * 60_000)
    expect((await adminItem(id)).processing).toEqual({ uploadId, status: 'pending', error: null })

    const body = audio(61_234)
    storage.put(`uploads/${id}/${uploadId}`, body, 'audio/wav')
    await t.db.update(catalogUploads).set({ sizeBytes: body.length }).where(eq(catalogUploads.id, uploadId))
    const done = await complete(id, uploadId)
    expect(done.json().processing).toEqual({ uploadId, status: 'queued', error: null })
    expect(queued).toHaveBeenCalledTimes(1)

    expect(await process()).toBe(1)
    const row = await item(id)
    expect(row).toMatchObject({ version: 1, mime: 'audio/mpeg', durationMs: 61_234, sizeBytes: body.length })
    expect(row.assetKey).toMatch(new RegExp(`^catalog/${id}/[0-9a-f-]+\\.mp3$`))
    expect(row.checksum).toMatch(/^[0-9a-f]{64}$/)
    expect(storage.objects.get(row.assetKey!)?.contentType).toBe('audio/mpeg')
    // The uploaded original is gone; only the item's file and its preview stay.
    expect(row.previewKey).toMatch(new RegExp(`^catalog/${id}/preview-[0-9a-f-]+\\.mp3$`))
    expect([...storage.objects.keys()].sort()).toEqual([row.assetKey, row.previewKey].sort())
    expect(media.normalized.length).toBeGreaterThan(0)
    expect((await adminItem(id)).processing).toBeNull()

    const [entry] = await t.db
      .select()
      .from(adminAuditLog)
      .where(and(eq(adminAuditLog.target, `catalog:${id}`), eq(adminAuditLog.action, 'catalog.file')))
    expect(entry).toMatchObject({
      actorId: admin.id,
      before: { version: 0 },
      after: { version: 1, mime: 'audio/mpeg' }
    })

    // Now it can be published, and the apps get it.
    await app.inject({
      method: 'PUT',
      url: `/admin/catalog/${id}/published`,
      headers: admin.headers,
      payload: { published: true }
    })
    const catalog = (await app.inject({ method: 'GET', url: '/catalog' })).json()
    expect(catalog.items).toMatchObject([
      { id, version: 1, mime: 'audio/mpeg', durationMs: 61_234, image: null, hasPreview: true }
    ])
  })

  it('replaces a file with a new version under a new key, removing the old one an hour later', async () => {
    const id = await createItem()
    await upload(id, audio(60_000))
    await process()
    const first = await item(id)
    const secondUpload = await upload(id, audio(90_000))
    await process()
    const second = await item(id)
    expect(second).toMatchObject({ version: 2, durationMs: 90_000 })
    expect(second.assetKey).not.toBe(first.assetKey)
    expect(second.previewKey).not.toBe(first.previewKey)
    // Links already given out for the old file (and catalogs cached with it) keep working a while.
    expect([...storage.objects.keys()].sort()).toEqual(
      [first.assetKey, first.previewKey, second.assetKey, second.previewKey].sort()
    )
    const later = new Date(Date.now() + 61 * 60_000)
    await processCatalogUploads({ db: t.db, storage, media, now: () => later })
    expect([...storage.objects.keys()].sort()).toEqual([second.assetKey, second.previewKey].sort())
    expect(await t.db.select().from(catalogUploads).where(eq(catalogUploads.id, secondUpload))).toEqual([])
  })

  it('refuses a file that changed after it was checked (an upload link used again)', async () => {
    const id = await createItem()
    const { uploadId, url } = (await requestUpload(id, 'audio/wav', audio().length)).json()
    const key = new URL(url).pathname.slice(1)
    storage.put(key, audio(), 'audio/wav')
    await complete(id, uploadId)
    storage.put(key, audio() + ' '.repeat(10_000), 'audio/wav')
    await process()
    expect((await adminItem(id)).processing.error).toBe('The file changed after it was uploaded. Upload it again.')
    expect((await item(id)).assetKey).toBeNull()
  })

  it('refuses a file that isn’t what its item takes, saying why', async () => {
    const id = await createItem()
    await upload(id, 'not audio at all')
    await process()
    expect((await item(id)).assetKey).toBeNull()
    expect((await adminItem(id)).processing).toMatchObject({ status: 'failed', error: 'This isn’t an audio file.' })
    expect(storage.objects.size).toBe(0)

    const chime = await createItem('chime')
    await upload(chime, audio(60_000))
    await process()
    expect((await adminItem(chime)).processing.error).toBe('It plays for 60 s; a chime plays for 0.1 s to 15 s.')
  })

  it('takes theme images of a usable size, as they are', async () => {
    const id = await createItem('theme')
    const small: Probe = { kind: 'image', format: 'png', width: 800, height: 600 }
    await upload(id, fakeMedia(small), 'image/png')
    await process()
    expect((await adminItem(id)).processing.error).toBe('The image is 800×600; a theme needs at least 1280×720.')

    const good: Probe = { kind: 'image', format: 'jpeg', width: 1920, height: 1080 }
    await upload(id, fakeMedia(good), 'image/jpeg')
    await process()
    const row = await item(id)
    expect(row).toMatchObject({ version: 1, mime: 'image/jpeg', durationMs: null })
    expect(row.assetKey).toMatch(/\.jpg$/)
  })

  it('checks the type and size before giving an upload link', async () => {
    const id = await createItem('chime')
    const wrong = await requestUpload(id, 'image/png', 1000)
    expect(wrong.statusCode).toBe(400)
    expect(wrong.json().error.code).toBe('unsupported_media_type')
    const big = await requestUpload(id, 'audio/wav', 11 * 1024 * 1024)
    expect(big.statusCode).toBe(413)
    expect((await requestUpload('missing', 'audio/wav', 10)).statusCode).toBe(404)

    const member = await createSignedInUser(t.db)
    expect((await requestUpload(id, 'audio/wav', 10, member)).statusCode).toBe(403)
    const fresh = await createSignedInUser(t.db, { admin: true, steppedUp: false })
    expect((await requestUpload(id, 'audio/wav', 10, fresh)).json().error.code).toBe('step_up_required')
  })

  it('finishes an upload only once its file has arrived, as announced, for the admin who started it', async () => {
    const id = await createItem()
    const { uploadId } = (await requestUpload(id, 'audio/wav', 10)).json()
    const early = await complete(id, uploadId)
    expect(early.statusCode).toBe(409)
    expect(early.json().error.details).toEqual({ reason: 'not_uploaded' })

    const other = await createSignedInUser(t.db, { admin: true })
    expect((await complete(id, uploadId, other)).statusCode).toBe(404)

    storage.put(`uploads/${id}/${uploadId}`, 'a much longer file than announced', 'audio/wav')
    const mismatch = await complete(id, uploadId)
    expect(mismatch.statusCode).toBe(400)
    expect(mismatch.json().error.details).toEqual({ reason: 'mismatch' })
    expect(storage.objects.size).toBe(0)
    expect((await complete(id, uploadId)).statusCode).toBe(409)
    expect(queued).not.toHaveBeenCalled()
  })

  it('lets a newer upload replace one still on its way', async () => {
    const id = await createItem()
    const { uploadId: first, url } = (await requestUpload(id, 'audio/wav', 10)).json()
    storage.put(new URL(url).pathname.slice(1), '0123456789', 'audio/wav')
    await upload(id, audio(70_000))
    const [old] = await t.db.select().from(catalogUploads).where(eq(catalogUploads.id, first))
    expect(old).toMatchObject({ status: 'failed', error: 'Replaced by a newer upload.' })
    expect(storage.objects.has(`uploads/${id}/${first}`)).toBe(false)
    await process()
    expect(await item(id)).toMatchObject({ version: 1, durationMs: 70_000 })
  })

  it('drops the result of one being processed when a newer upload replaces it', async () => {
    const id = await createItem()
    const uploadId = await upload(id, audio(70_000))
    // A newer upload arrives while the worker has this one.
    const slow = createFakeMediaTools()
    const probe = slow.probe.bind(slow)
    slow.probe = async (file) => {
      if (!file.includes('normalized')) await requestUpload(id, 'audio/wav', 10)
      return probe(file)
    }
    await processCatalogUploads({ db: t.db, storage, media: slow })
    expect((await item(id)).assetKey).toBeNull()
    // The replaced upload's file stayed for its worker until it was done with it, then went.
    expect(storage.objects.has(`uploads/${id}/${uploadId}`)).toBe(false)
    expect([...storage.objects.keys()].filter((k) => k.startsWith('catalog/'))).toEqual([])
    const [row] = await t.db.select().from(catalogUploads).where(eq(catalogUploads.id, uploadId))
    expect(row!.status).toBe('failed')
  })

  it('tries again when the server is at fault, and gives up after a few tries', async () => {
    const id = await createItem()
    const uploadId = await upload(id, audio())
    const download = vi.spyOn(storage, 'download').mockRejectedValue(new Error('storage is down'))
    const onError = vi.fn()
    for (let i = 0; i < 3; i++) await processCatalogUploads({ db: t.db, storage, media, onError })
    expect(onError).toHaveBeenCalledTimes(3)
    const [row] = await t.db.select().from(catalogUploads).where(eq(catalogUploads.id, uploadId))
    expect(row).toMatchObject({ status: 'failed', attempts: 3 })
    expect(row!.error).toContain('couldn’t process')
    download.mockRestore()
  })

  it('never brings back an upload that was replaced while the server was failing on it', async () => {
    const id = await createItem()
    const uploadId = await upload(id, audio())
    const download = vi.spyOn(storage, 'download').mockImplementation(async () => {
      await requestUpload(id, 'audio/wav', 10)
      throw new Error('storage is down')
    })
    await processCatalogUploads({ db: t.db, storage, media, onError: () => {} })
    download.mockRestore()
    const [row] = await t.db.select().from(catalogUploads).where(eq(catalogUploads.id, uploadId))
    expect(row).toMatchObject({ status: 'failed', error: 'Replaced by a newer upload.' })
  })

  it('lets only the worker holding an upload apply it (another may have taken it over)', async () => {
    const id = await createItem()
    const uploadId = await upload(id, audio())
    const slow = createFakeMediaTools()
    const probe = slow.probe.bind(slow)
    slow.probe = async (file, signal) => {
      // Meanwhile another worker took it over.
      await t.db.update(catalogUploads).set({ leaseId: 'another-worker' }).where(eq(catalogUploads.id, uploadId))
      return probe(file, signal)
    }
    await processCatalogUploads({ db: t.db, storage, media: slow })
    expect((await item(id)).assetKey).toBeNull()
    expect([...storage.objects.keys()].filter((k) => k.startsWith('catalog/'))).toEqual([])
  })

  it('leaves an upload for later when the server shuts down mid-way', async () => {
    const id = await createItem()
    const uploadId = await upload(id, audio())
    const stop = new AbortController()
    const halting = createFakeMediaTools()
    halting.probe = async () => {
      stop.abort()
      throw new Error('ffprobe stopped (SIGTERM)')
    }
    expect(await processCatalogUploads({ db: t.db, storage, media: halting, signal: stop.signal })).toBe(0)
    const [row] = await t.db.select().from(catalogUploads).where(eq(catalogUploads.id, uploadId))
    expect(row).toMatchObject({ status: 'queued', leaseId: null })
    expect(await process()).toBe(1)
  })

  it('gives up on an upload that keeps stopping its workers', async () => {
    const id = await createItem()
    const uploadId = await upload(id, audio())
    await t.db
      .update(catalogUploads)
      .set({ status: 'processing', attempts: 3, lockedAt: new Date(Date.now() - 6 * 60_000) })
      .where(eq(catalogUploads.id, uploadId))
    await process()
    const [row] = await t.db.select().from(catalogUploads).where(eq(catalogUploads.id, uploadId))
    expect(row).toMatchObject({ status: 'failed', attempts: 4 })
  })

  it('takes back an upload a stopped worker left, and forgets unused upload links after a day', async () => {
    const id = await createItem()
    const uploadId = await upload(id, audio())
    await t.db
      .update(catalogUploads)
      .set({ status: 'processing', lockedAt: new Date(Date.now() - 6 * 60_000) })
      .where(eq(catalogUploads.id, uploadId))
    expect(await process()).toBe(1)
    expect((await item(id)).version).toBe(1)

    const { uploadId: unused } = (await requestUpload(id, 'audio/wav', 10)).json()
    await t.db
      .update(catalogUploads)
      .set({ updatedAt: new Date(Date.now() - 25 * 60 * 60_000) })
      .where(eq(catalogUploads.id, unused))
    await process()
    expect(await t.db.select().from(catalogUploads).where(eq(catalogUploads.id, unused))).toEqual([])
  })

  it('says file handling is unavailable when no storage is configured', async () => {
    const { app: bare } = await createTestApp(t, { storage: null })
    try {
      const id = await createItem()
      await t.db.update(catalogItems).set({ assetKey: 'catalog/x.mp3' }).where(eq(catalogItems.id, id))
      const ask = (method: 'GET' | 'POST', url: string, payload?: object) =>
        bare.inject({ method, url, headers: admin.headers, payload })
      for (const res of [
        await ask('POST', `/admin/catalog/${id}/uploads`, { mime: 'audio/wav', sizeBytes: 10 }),
        await ask('POST', `/admin/catalog/${id}/uploads/u1/complete`),
        await ask('GET', `/admin/catalog/${id}/file`)
      ]) {
        expect(res.statusCode).toBe(503)
        expect(res.json().error.code).toBe('unavailable')
      }
    } finally {
      await bare.close()
    }
  })

  it('gives admins a link to any item’s file, published or not', async () => {
    const id = await createItem()
    expect(
      (await app.inject({ method: 'GET', url: `/admin/catalog/${id}/file`, headers: admin.headers })).statusCode
    ).toBe(404)
    await upload(id, audio())
    await process()
    const res = await app.inject({ method: 'GET', url: `/admin/catalog/${id}/file`, headers: admin.headers })
    expect(res.json().url).toContain((await item(id)).assetKey)
  })

  it('reorders items, audited, and removes an item’s uploads with it', async () => {
    const a = await createItem()
    const b = await createItem()
    const order = (ids: string[]) =>
      app.inject({ method: 'PUT', url: '/admin/catalog/order', headers: admin.headers, payload: { ids } })
    expect((await order([b, a])).statusCode).toBe(200)
    expect((await item(b)).sortOrder).toBe(10)
    expect((await item(a)).sortOrder).toBe(20)
    const [entry] = await t.db.select().from(adminAuditLog).where(eq(adminAuditLog.action, 'catalog.reorder'))
    expect(entry).toMatchObject({ before: { [a]: 0, [b]: 0 }, after: { [b]: 10, [a]: 20 } })
    expect((await order([a, 'missing'])).statusCode).toBe(404)

    const { url } = (await requestUpload(a, 'audio/wav', 10)).json()
    storage.put(new URL(url).pathname.slice(1), '0123456789', 'audio/wav')
    await app.inject({ method: 'DELETE', url: `/admin/catalog/${a}`, headers: admin.headers })
    expect(storage.objects.size).toBe(0)
  })
})

describe('a sound’s picture and preview', () => {
  const picture = (width = 800, height = 600) => fakeMedia({ kind: 'image', format: 'jpeg', width, height })
  const publish = (id: string) =>
    app.inject({
      method: 'PUT',
      url: `/admin/catalog/${id}/published`,
      headers: admin.headers,
      payload: { published: true }
    })

  it('crops a picture to a square WebP: a new picture version, the sound’s file untouched', async () => {
    const id = await createItem()
    await upload(id, audio())
    await process()
    const before = await item(id)

    const uploadId = await upload(id, picture(), 'image/jpeg', 'image')
    // Each kind is tracked on its own: the picture's upload, the file's none.
    expect(await adminItem(id)).toMatchObject({
      processing: null,
      imageProcessing: { uploadId, status: 'queued' }
    })
    expect(await process()).toBe(1)
    const row = await item(id)
    expect(row).toMatchObject({ version: before.version, assetKey: before.assetKey, imageVersion: 1 })
    expect(row.imageKey).toMatch(new RegExp(`^catalog/${id}/image-[0-9a-f-]+\\.webp$`))
    expect(row.imageChecksum).toMatch(/^[0-9a-f]{64}$/)
    const stored = storage.objects.get(row.imageKey!)!
    expect(stored.contentType).toBe('image/webp')
    expect(JSON.parse(stored.body.toString())).toMatchObject({ width: 256, height: 256 })
    expect(await adminItem(id)).toMatchObject({
      image: { version: 1, checksum: row.imageChecksum },
      imageProcessing: null
    })
    const [entry] = await t.db
      .select()
      .from(adminAuditLog)
      .where(and(eq(adminAuditLog.target, `catalog:${id}`), eq(adminAuditLog.action, 'catalog.image')))
    expect(entry).toMatchObject({ before: { imageVersion: 0 }, after: { imageVersion: 1 } })

    // Replaced: a new version under a new key, the old one gone an hour later.
    await upload(id, picture(), 'image/jpeg', 'image')
    await process()
    const replaced = await item(id)
    expect(replaced.imageVersion).toBe(2)
    expect(replaced.imageKey).not.toBe(row.imageKey)
    await processCatalogUploads({ db: t.db, storage, media, now: () => new Date(Date.now() + 61 * 60_000) })
    expect(storage.objects.has(row.imageKey!)).toBe(false)
    expect(storage.objects.has(replaced.imageKey!)).toBe(true)
  })

  it('takes a picture only for a sound, and only an image of a sensible size', async () => {
    for (const type of ['chime', 'theme']) {
      const res = await requestUpload(await createItem(type), 'image/png', 100, admin, 'image')
      expect(res.statusCode).toBe(400)
      expect(res.json().error.details).toEqual({ reason: 'no_image' })
    }
    const id = await createItem()
    expect((await requestUpload(id, 'audio/wav', 100, admin, 'image')).statusCode).toBe(400)
    expect((await requestUpload(id, 'image/png', 6 * 1024 * 1024, admin, 'image')).statusCode).toBe(413)

    await upload(id, picture(100, 400), 'image/png', 'image')
    await process()
    expect((await adminItem(id)).imageProcessing).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('128×128')
    })
    await upload(id, audio(), 'image/png', 'image')
    await process()
    expect((await adminItem(id)).imageProcessing).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('isn’t a PNG')
    })
    expect((await item(id)).imageKey).toBeNull()
  })

  it('a new picture doesn’t replace a file still on its way, nor the other way round', async () => {
    const id = await createItem()
    await upload(id, audio())
    await upload(id, picture(), 'image/jpeg', 'image')
    expect(await process()).toBe(2)
    expect(await item(id)).toMatchObject({ version: 1, imageVersion: 1 })
  })

  it('serves the picture and the preview to anyone, even of a Pro sound', async () => {
    const id = await createItem()
    await upload(id, audio())
    await upload(id, picture(), 'image/jpeg', 'image')
    await process()
    // Not published: nobody but an admin sees it yet.
    expect((await app.inject({ method: 'GET', url: `/catalog/${id}/image` })).statusCode).toBe(404)
    const preview = await app.inject({ method: 'GET', url: `/admin/catalog/${id}/image`, headers: admin.headers })
    expect(preview.statusCode, preview.body).toBe(200)

    await app.inject({
      method: 'PUT',
      url: `/admin/catalog/${id}`,
      headers: admin.headers,
      payload: { type: 'sound', name: 'Rain', category: 'Nature', tier: 'pro', sortOrder: 0 }
    })
    await publish(id)
    const row = await item(id)
    const free = await createSignedInUser(t.db)
    for (const [path, key] of [
      ['image', row.imageKey],
      ['preview', row.previewKey]
    ] as const) {
      for (const headers of [{}, free.headers]) {
        const res = await app.inject({ method: 'GET', url: `/catalog/${id}/${path}`, headers })
        expect(res.statusCode, res.body).toBe(200)
        expect(res.json().url).toContain(key)
        expect(res.headers['cache-control']).toBe('private, no-store')
      }
    }
    // The sound itself is still Pro's.
    expect((await app.inject({ method: 'GET', url: `/catalog/${id}/asset`, headers: free.headers })).statusCode).toBe(
      403
    )
  })

  it('has no preview for a chime, and 404s without a picture', async () => {
    const id = await createItem('chime')
    await upload(id, audio(2_000))
    await process()
    expect((await item(id)).previewKey).toBeNull()
    await publish(id)
    expect((await app.inject({ method: 'GET', url: `/catalog/${id}/preview` })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: `/catalog/${id}/image` })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: '/catalog' })).json().items).toMatchObject([
      { id, image: null, hasPreview: false }
    ])
  })

  it('keeps a sound with a picture a sound', async () => {
    const id = await createItem()
    await upload(id, picture(), 'image/jpeg', 'image')
    await process()
    const res = await app.inject({
      method: 'PUT',
      url: `/admin/catalog/${id}`,
      headers: admin.headers,
      payload: { type: 'theme', name: 'Rain', category: 'Nature', tier: 'free', sortOrder: 0 }
    })
    expect(res.statusCode).toBe(409)
  })

  it('deletes the picture and preview with the item', async () => {
    const id = await createItem()
    await upload(id, audio())
    await upload(id, picture(), 'image/jpeg', 'image')
    await process()
    expect(storage.objects.size).toBe(3)
    const res = await app.inject({ method: 'DELETE', url: `/admin/catalog/${id}`, headers: admin.headers })
    expect(res.statusCode, res.body).toBe(200)
    expect(storage.objects.size).toBe(0)
  })
})
