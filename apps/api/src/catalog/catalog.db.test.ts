import { RECIPE_MIME, defaultAmbientRecipe, defaultChimeRecipe } from '@ekagram/contract'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { App } from '../app'
import { adminAuditLog, catalogItems, entitlements, limitOverrides } from '../db/schema'
import { createStorage, type Storage } from '../storage/storage'
import { createTestApp } from '../test/app'
import { createTestDatabase, type TestDatabase } from '../test/db'
import { createSignedInUser } from '../test/factories'

let t: TestDatabase
let app: App
let bare: App
let admin: Awaited<ReturnType<typeof createSignedInUser>>
let free: Awaited<ReturnType<typeof createSignedInUser>>
let pro: Awaited<ReturnType<typeof createSignedInUser>>

// Presigning happens here, with no request to the storage service: an address nothing listens on.
const signing = createStorage({
  endpoint: 'http://127.0.0.1:1',
  publicEndpoint: 'http://storage.test',
  region: 'auto',
  bucket: 'catalog-test',
  accessKeyId: 'test-access-key',
  secretAccessKey: 'test-secret-key'
})

/** Files removed from storage. */
const deleted: string[] = []
const storage: Storage = {
  ...signing,
  deleteObject: async (key) => {
    deleted.push(key)
  }
}

beforeAll(async () => {
  t = await createTestDatabase()
  ;({ app } = await createTestApp(t, { storage }))
  ;({ app: bare } = await createTestApp(t, { storage: null }))
  admin = await createSignedInUser(t.db, { admin: true })
  free = await createSignedInUser(t.db)
  pro = await createSignedInUser(t.db)
  await t.db.insert(entitlements).values({ userId: pro.id, plan: 'pro', source: 'comp', status: 'active' })
})

afterAll(async () => {
  await app?.close()
  await bare?.close()
  await t?.destroy()
})

beforeEach(async () => {
  await t.db.delete(catalogItems)
})

const input = (over: Record<string, unknown> = {}) => ({
  type: 'sound',
  name: 'Rain',
  category: 'Nature',
  tier: 'free',
  sortOrder: 10,
  ...over
})
const create = async (over: Record<string, unknown> = {}, who = admin) =>
  app.inject({ method: 'POST', url: '/admin/catalog', headers: who.headers, payload: input(over) })
/** As #155's upload will: the file is in the bucket. */
const attachFile = (id: string, key = `catalog/${id}/1.ogg`) =>
  t.db
    .update(catalogItems)
    .set({ assetKey: key, mime: 'audio/ogg', sizeBytes: 123_456, durationMs: 60_000, version: 1 })
    .where(eq(catalogItems.id, id))
const publish = (id: string, published = true) =>
  app.inject({ method: 'PUT', url: `/admin/catalog/${id}/published`, headers: admin.headers, payload: { published } })
/** An item with a file, published. */
const live = async (over: Record<string, unknown> = {}) => {
  const { id } = (await create(over)).json()
  await attachFile(id)
  expect((await publish(id)).statusCode).toBe(200)
  return id as string
}
const catalog = async () => (await app.inject({ method: 'GET', url: '/catalog' })).json().items as { id: string }[]
const asset = (id: string, who?: { headers: Record<string, string> }, on = app) =>
  on.inject({ method: 'GET', url: `/catalog/${id}/asset`, headers: who?.headers })

describe('content catalog (#154)', () => {
  it('lists only published items, never drafts or unpublished ones', async () => {
    const shown = await live({ name: 'Shown' })
    const { id: draft } = (await create({ name: 'Draft' })).json()
    await attachFile(draft)
    const taken = await live({ name: 'Taken down' })
    await publish(taken, false)

    expect((await catalog()).map((i) => i.id)).toEqual([shown])
    expect((await asset(draft)).statusCode).toBe(404)
    expect((await asset(taken)).statusCode).toBe(404)
  })

  it('serves the catalog cacheably, with an ETag that changes when it does', async () => {
    await live()
    const res = await app.inject({ method: 'GET', url: '/catalog' })
    expect(res.headers['cache-control']).toBe('public, max-age=300')
    expect(res.json().items[0]).toMatchObject({
      type: 'sound',
      name: 'Rain',
      tier: 'free',
      version: 1,
      mime: 'audio/ogg',
      sizeBytes: 123_456,
      durationMs: 60_000
    })
    expect(Object.keys(res.json().items[0])).not.toContain('assetKey')
    const again = await app.inject({ method: 'GET', url: '/catalog', headers: { 'if-none-match': res.headers.etag } })
    expect(again.statusCode).toBe(304)

    await live({ name: 'Waves' })
    const changed = await app.inject({ method: 'GET', url: '/catalog', headers: { 'if-none-match': res.headers.etag } })
    expect(changed.statusCode).toBe(200)
    expect(changed.json().items).toHaveLength(2)
  })

  it('orders by type, then the order the team set', async () => {
    const b = await live({ name: 'B', sortOrder: 2 })
    const a = await live({ name: 'A', sortOrder: 1 })
    const chime = await live({ type: 'chime', name: 'Bell', sortOrder: 0 })
    expect((await catalog()).map((i) => i.id)).toEqual([chime, a, b])
  })

  it('gives anyone a short-lived link to a free item’s file', async () => {
    const id = await live()
    const res = await asset(id)
    expect(res.statusCode, res.body).toBe(200)
    expect(res.headers['cache-control']).toBe('private, no-store')
    const { url, expiresAt } = res.json()
    const link = new URL(url)
    expect(link.origin).toBe('http://storage.test')
    expect(link.pathname).toBe(`/catalog-test/catalog/${id}/1.ogg`)
    expect(link.searchParams.get('X-Amz-Expires')).toBe('600')
    expect(link.searchParams.get('X-Amz-Signature')).toBeTruthy()
    // Only what S3 needs: no checksum mode some S3-compatible services refuse.
    expect(link.searchParams.has('x-amz-checksum-mode')).toBe(false)
    // Never later than the link itself stops working.
    const signedAt = Date.parse(
      link.searchParams
        .get('X-Amz-Date')!
        .replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z')
    )
    expect(Date.parse(expiresAt)).toBeLessThanOrEqual(signedAt + 600_000 + 999)
    expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(9 * 60_000)
  })

  it('lets only a Pro account download a Pro item', async () => {
    const id = await live({ tier: 'pro' })
    expect((await catalog()).map((i) => i.id)).toEqual([id])
    expect((await asset(id)).statusCode).toBe(401)
    const denied = await asset(id, free)
    expect(denied.statusCode).toBe(403)
    expect(denied.json().error.code).toBe('pro_required')
    expect((await asset(id, pro)).statusCode).toBe(200)

    // Pro that has lapsed is Free again.
    await t.db
      .update(entitlements)
      .set({ periodEnd: new Date(Date.now() - 1000) })
      .where(eq(entitlements.userId, pro.id))
    expect((await asset(id, pro)).statusCode).toBe(403)
    await t.db.update(entitlements).set({ periodEnd: null }).where(eq(entitlements.userId, pro.id))
  })

  it('follows the catalog.pro limit, so an account (or a plan) can be given the Pro catalog', async () => {
    const id = await live({ tier: 'pro' })
    const lucky = await createSignedInUser(t.db)
    expect((await asset(id, lucky)).statusCode).toBe(403)
    await t.db.insert(limitOverrides).values({ userId: lucky.id, key: 'catalog.pro', value: true, reason: 'test' })
    expect((await asset(id, lucky)).statusCode).toBe(200)
  })

  it('says downloads are unavailable when no storage is configured', async () => {
    const id = await live()
    const res = await asset(id, undefined, bare)
    expect(res.statusCode).toBe(503)
    expect(res.json().error.code).toBe('unavailable')
  })

  it('publishes an item only once it has a file, and deletes only unpublished ones', async () => {
    const { id } = (await create()).json()
    const early = await publish(id)
    expect(early.statusCode).toBe(409)
    expect(early.json().error.details).toEqual({ reason: 'no_asset' })
    // The database holds to it too.
    await expect(t.db.update(catalogItems).set({ published: true }).where(eq(catalogItems.id, id))).rejects.toThrow()

    await attachFile(id)
    expect((await publish(id)).json()).toMatchObject({ published: true, hasAsset: true })
    const del = await app.inject({ method: 'DELETE', url: `/admin/catalog/${id}`, headers: admin.headers })
    expect(del.statusCode).toBe(409)
    expect(del.json().error.details).toEqual({ reason: 'published' })
    await publish(id, false)
    expect(
      (await app.inject({ method: 'DELETE', url: `/admin/catalog/${id}`, headers: admin.headers })).statusCode
    ).toBe(200)
    // Its file goes with it, and the audit entry still says where it was.
    expect(deleted).toContain(`catalog/${id}/1.ogg`)
    const log = await t.db
      .select()
      .from(adminAuditLog)
      .where(eq(adminAuditLog.target, `catalog:${id}`))
    expect(log.find((e) => e.action === 'catalog.delete')!.before).toMatchObject({ assetKey: `catalog/${id}/1.ogg` })
  })

  it('records nothing when an item is saved unchanged', async () => {
    const { id, updatedAt } = (await create()).json()
    const res = await app.inject({
      method: 'PUT',
      url: `/admin/catalog/${id}`,
      headers: admin.headers,
      payload: input()
    })
    expect(res.json().updatedAt).toBe(updatedAt)
    const log = await t.db
      .select()
      .from(adminAuditLog)
      .where(eq(adminAuditLog.target, `catalog:${id}`))
    expect(log.map((e) => e.action)).toEqual(['catalog.create'])
  })

  it('lists items in the dashboard in the order the apps get them', async () => {
    const b = await live({ name: 'B', sortOrder: 1 })
    const a = await live({ name: 'A', sortOrder: 1 })
    const listed = (await app.inject({ method: 'GET', url: '/admin/catalog', headers: admin.headers })).json()
    expect((await catalog()).map((i) => i.id)).toEqual([a, b])
    expect(listed.items.map((i: { id: string }) => i.id)).toEqual([a, b])
  })

  it('keeps an item’s type once it has a file', async () => {
    const { id } = (await create()).json()
    const put = (over: Record<string, unknown>) =>
      app.inject({ method: 'PUT', url: `/admin/catalog/${id}`, headers: admin.headers, payload: input(over) })
    expect((await put({ type: 'chime' })).statusCode).toBe(200)
    await attachFile(id)
    const res = await put({ type: 'theme' })
    expect(res.statusCode).toBe(409)
    expect(res.json().error.details).toEqual({ reason: 'type_fixed' })
    expect((await put({ type: 'chime', name: 'Renamed' })).json()).toMatchObject({ name: 'Renamed' })
  })

  it('lets only admins manage items, with a step-up, every change audited', async () => {
    expect((await create({}, free)).statusCode).toBe(403)
    const fresh = await createSignedInUser(t.db, { admin: true, steppedUp: false })
    expect((await create({}, fresh)).json().error.code).toBe('step_up_required')

    const made = await create({ name: 'Draft' })
    expect(made.statusCode, made.body).toBe(200)
    const { id } = made.json()
    expect(made.json()).toMatchObject({ published: false, hasAsset: false, version: 0, mime: null })
    const listed = (await app.inject({ method: 'GET', url: '/admin/catalog', headers: admin.headers })).json()
    expect(listed.items.map((i: { id: string }) => i.id)).toEqual([id])

    await app.inject({
      method: 'PUT',
      url: `/admin/catalog/${id}`,
      headers: admin.headers,
      payload: input({ name: 'Rain', tier: 'pro' })
    })
    await attachFile(id)
    await publish(id)
    await publish(id) // Already published: nothing changes, nothing recorded.
    await publish(id, false)
    await app.inject({ method: 'DELETE', url: `/admin/catalog/${id}`, headers: admin.headers })

    const log = await t.db
      .select()
      .from(adminAuditLog)
      .where(eq(adminAuditLog.target, `catalog:${id}`))
    expect(log.map((e) => e.action).sort()).toEqual([
      'catalog.create',
      'catalog.delete',
      'catalog.publish',
      'catalog.unpublish',
      'catalog.update'
    ])
    expect(log.find((e) => e.action === 'catalog.update')).toMatchObject({
      before: { name: 'Draft', tier: 'free' },
      after: { name: 'Rain', tier: 'pro' }
    })
  })
})

describe('synthesized soundscapes (#274)', () => {
  const morning = defaultAmbientRecipe('nature', 'morning')
  const soundscape = (over: Record<string, unknown> = {}) =>
    create({ type: 'soundscape', name: 'Forest morning', category: 'Nature', recipe: morning, ...over })
  const update = (id: string, over: Record<string, unknown>) =>
    app.inject({
      method: 'PUT',
      url: `/admin/catalog/${id}`,
      headers: admin.headers,
      payload: input({ type: 'soundscape', name: 'Forest morning', category: 'Nature', recipe: morning, ...over })
    })

  it('publishes a recipe with no file, and lists it with its recipe', async () => {
    const created = await soundscape({ tier: 'pro' })
    expect(created.statusCode).toBe(200)
    const { id } = created.json()
    expect(created.json()).toMatchObject({ recipe: morning, version: 1, hasAsset: false })
    expect((await publish(id)).statusCode).toBe(200)
    const [listed] = (await app.inject({ method: 'GET', url: '/catalog' })).json().items
    expect(listed).toMatchObject({ id, type: 'soundscape', tier: 'pro', mime: RECIPE_MIME, recipe: morning })
  })

  it('needs a recipe that fits the item, and the engine’s layers exactly', async () => {
    expect((await soundscape({ recipe: undefined })).statusCode).toBe(400)
    expect((await create({ recipe: morning })).statusCode).toBe(400)
    expect((await soundscape({ type: 'synth-chime' })).statusCode).toBe(400)
    expect((await soundscape({ recipe: { ...morning, mix: { ...morning.mix, gulls: 0.3 } } })).statusCode).toBe(400)
    expect((await soundscape({ recipe: { ...morning, preset: 'calm' } })).statusCode).toBe(400)
    const chime = await create({ type: 'synth-chime', name: 'Singing bowl', recipe: defaultChimeRecipe('bowl') })
    expect(chime.statusCode).toBe(200)
  })

  it('keeps one item per preset', async () => {
    expect((await soundscape()).statusCode).toBe(200)
    const again = await soundscape({ name: 'Morning again' })
    expect(again.statusCode).toBe(409)
    expect(again.json().error.details).toMatchObject({ reason: 'duplicate' })
    // Another preset, and an end sound with the same name, are their own.
    expect((await soundscape({ recipe: defaultAmbientRecipe('nature', 'river') })).statusCode).toBe(200)
    expect((await create({ type: 'synth-chime', recipe: defaultChimeRecipe('birds') })).statusCode).toBe(200)
  })

  it('bumps the version when the mix is tuned, and audits the change', async () => {
    const { id } = (await soundscape()).json()
    const tuned = { ...morning, mix: { ...morning.mix, birds: 0.4 }, drift: false }
    const res = await update(id, { recipe: tuned })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ version: 2, recipe: tuned })
    // The same mix saved again (keys in another order): nothing changes.
    const { kind, v, engine, preset } = tuned
    const reordered = {
      drift: false,
      mix: Object.fromEntries(Object.entries(tuned.mix).reverse()),
      preset,
      engine,
      v,
      kind
    }
    expect((await update(id, { recipe: reordered })).json().version).toBe(2)
    // Its tier alone: no new version.
    expect((await update(id, { recipe: tuned, tier: 'pro' })).json()).toMatchObject({ version: 2, tier: 'pro' })

    const log = await t.db
      .select()
      .from(adminAuditLog)
      .where(eq(adminAuditLog.target, `catalog:${id}`))
    expect(log.filter((e) => e.action === 'catalog.update')).toHaveLength(2)
    expect(log.find((e) => e.action === 'catalog.update')).toMatchObject({
      before: { recipe: { mix: { birds: 0.7 }, drift: true } },
      after: { recipe: { mix: { birds: 0.4 }, drift: false } }
    })
  })

  it('keeps a synthesized item what it is', async () => {
    const { id } = (await soundscape()).json()
    const res = await app.inject({
      method: 'PUT',
      url: `/admin/catalog/${id}`,
      headers: admin.headers,
      payload: input({ type: 'sound' })
    })
    expect(res.statusCode).toBe(409)
    const { id: file } = (await create()).json()
    const into = await update(file, {})
    expect(into.statusCode).toBe(409)
    expect(into.json().error.details).toMatchObject({ reason: 'type_fixed' })
  })

  it('has no file to download or upload', async () => {
    const { id } = (await soundscape()).json()
    await publish(id)
    const res = await asset(id)
    expect(res.statusCode).toBe(409)
    expect(res.json().error.details).toMatchObject({ reason: 'not_a_file' })
    const upload = await app.inject({
      method: 'POST',
      url: `/admin/catalog/${id}/uploads`,
      headers: admin.headers,
      payload: { mime: 'audio/mpeg', sizeBytes: 1000 }
    })
    expect(upload.statusCode).toBe(409)
  })
})
