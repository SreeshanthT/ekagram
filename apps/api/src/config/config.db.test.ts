import { REMOTE_CONFIG_DEFAULTS } from '@ekagram/contract'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { App } from '../app'
import { adminAuditLog } from '../db/schema'
import { createTestApp } from '../test/app'
import { createTestDatabase, type TestDatabase } from '../test/db'
import { startFakeAi, type FakeAi } from '../test/fakeAi'
import { createSignedInUser } from '../test/factories'

let t: TestDatabase
let ai: FakeAi
let app: App
let admin: Awaited<ReturnType<typeof createSignedInUser>>

beforeAll(async () => {
  t = await createTestDatabase()
  ai = await startFakeAi()
  ;({ app } = await createTestApp(t, {
    env: { AI_PROVIDER: 'groq', GROQ_API_KEY: 'groq-secret-key', AI_BASE_URL: `${ai.url}/v1`, AI_MODEL: 'llama-test' }
  }))
  admin = await createSignedInUser(t.db, { admin: true })
})

afterAll(async () => {
  await app?.close()
  await ai?.close()
  await t?.destroy()
})

const set = (key: string, value: unknown, who = admin) =>
  app.inject({ method: 'PUT', url: `/admin/config/${key}`, headers: who.headers, payload: { value } })
const reset = (key: string) => app.inject({ method: 'DELETE', url: `/admin/config/${key}`, headers: admin.headers })

describe('remote config (#159)', () => {
  it('serves every key, defaults included, to anyone, cacheable for 5 minutes', async () => {
    const res = await app.inject({ method: 'GET', url: '/config' })
    expect(res.statusCode, res.body).toBe(200)
    expect(res.json()).toEqual(REMOTE_CONFIG_DEFAULTS)
    expect(res.headers['cache-control']).toBe('public, max-age=300')
    const again = await app.inject({ method: 'GET', url: '/config', headers: { 'if-none-match': res.headers.etag } })
    expect(again.statusCode).toBe(304)
  })

  it('lets an admin change a key (with a step-up), audited, and seen at once', async () => {
    const fresh = await createSignedInUser(t.db, { admin: true, steppedUp: false })
    expect((await set('client.minVersion.web', '1.2.0', fresh)).json().error.code).toBe('step_up_required')

    expect((await set('client.minVersion.web', '1.2.0')).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/config' })).json()['client.minVersion.web']).toBe('1.2.0')
    const listed = (await app.inject({ method: 'GET', url: '/admin/config', headers: admin.headers })).json()
    expect(listed.entries.find((e: { key: string }) => e.key === 'client.minVersion.web')).toMatchObject({
      value: '1.2.0',
      default: '0.0.0',
      changed: true,
      kind: 'version'
    })
    const [entry] = await t.db
      .select()
      .from(adminAuditLog)
      .where(eq(adminAuditLog.target, 'config:client.minVersion.web'))
    expect(entry).toMatchObject({ action: 'config.set', before: { value: '0.0.0' }, after: { value: '1.2.0' } })

    expect((await reset('client.minVersion.web')).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/config' })).json()['client.minVersion.web']).toBe('0.0.0')
    expect((await reset('client.minVersion.web')).statusCode).toBe(404)
  })

  it('takes only a value that fits the key', async () => {
    expect((await set('ai.enabled', 'off')).statusCode).toBe(400)
    expect((await set('client.minVersion.desktop', 'latest')).statusCode).toBe(400)
    expect((await set('nonsense.key', true)).statusCode).toBe(400)
  })

  it('turns AI off for everyone with the kill switch, and back on', async () => {
    const user = await createSignedInUser(t.db)
    const status = async () =>
      (await app.inject({ method: 'GET', url: '/ai/status', headers: user.headers })).json().available
    expect(await status()).toBe(true)

    expect((await set('ai.enabled', false)).statusCode).toBe(200)
    expect(await status()).toBe(false)
    const refused = await app.inject({
      method: 'POST',
      url: '/ai/check',
      headers: user.headers,
      payload: {}
    })
    expect(refused.statusCode).toBe(503)

    expect((await set('ai.enabled', true)).statusCode).toBe(200)
    expect(await status()).toBe(true)
  })
})
