import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCatalog } from './catalog'

const API = 'http://api.test'
const bytes = Buffer.from('an mp3 file')
const item = {
  id: '3f2b9c1e-1111-4222-8333-444455556666',
  type: 'sound',
  name: 'Rain',
  category: 'Nature',
  tier: 'pro',
  version: 2,
  sortOrder: 10,
  mime: 'audio/mpeg',
  sizeBytes: bytes.length,
  durationMs: 60_000,
  checksum: createHash('sha256').update(bytes).digest('hex'),
  image: null,
  hasPreview: false,
  recipe: null
}

let dir: string
let token: string | null
const fetchMock = vi.fn()
const respond = (routes: Record<string, () => Response>) =>
  fetchMock.mockImplementation(async (url: string) => {
    const route = Object.entries(routes).find(([prefix]) => String(url).startsWith(prefix))
    if (!route) throw new TypeError('fetch failed')
    return route[1]()
  })
const catalog = () => createCatalog({ dir, apiUrl: API, token: () => token, fetch: fetchMock as typeof fetch })
const files = () => (existsSync(join(dir, 'files')) ? readdirSync(join(dir, 'files')) : [])
const listed = () =>
  respond({ [`${API}/catalog`]: () => Response.json({ items: [item] }, { headers: { etag: '"v1"' } }) })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ekagram-catalog-'))
  token = null
  fetchMock.mockReset()
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('the catalog on the desktop (#156)', () => {
  it('reads the catalog, asks again with its ETag, and keeps it on disk for offline use', async () => {
    listed()
    expect(await catalog().list()).toEqual([item])
    respond({ [`${API}/catalog`]: () => new Response(null, { status: 304 }) })
    expect(await catalog().list()).toEqual([item])
    expect(fetchMock.mock.calls.at(-1)![1].headers).toEqual({ 'if-none-match': '"v1"' })
    respond({})
    expect(await catalog().list()).toEqual([item])
  })

  it('has nothing to offer before it was ever read, offline', async () => {
    respond({})
    expect(await catalog().list()).toBeNull()
  })

  it('fetches a file as the account, checks it, keeps it, and plays it offline after', async () => {
    listed()
    await catalog().list()
    token = 'session-token'
    respond({
      [`${API}/catalog/${item.id}/asset`]: () => Response.json({ url: 'https://files.test/rain.mp3' }),
      'https://files.test/': () => new Response(bytes)
    })
    const first = await catalog().file(item.id)
    expect(first.ok && Buffer.from(first.data)).toEqual(bytes)
    const asked = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/asset'))!
    expect(asked[1].headers).toEqual({ authorization: 'Bearer session-token' })
    expect(files()).toEqual([`${item.id}-2`])

    respond({})
    const offline = await catalog().file(item.id)
    expect(offline.ok && Buffer.from(offline.data)).toEqual(bytes)
  })

  it('keeps only the newest version of an item', async () => {
    listed()
    await catalog().list()
    mkdirSync(join(dir, 'files'), { recursive: true })
    writeFileSync(join(dir, 'files', `${item.id}-1`), 'old')
    respond({
      [`${API}/catalog/${item.id}/asset`]: () => Response.json({ url: 'https://files.test/rain.mp3' }),
      'https://files.test/': () => new Response(bytes)
    })
    await catalog().file(item.id)
    expect(files()).toEqual([`${item.id}-2`])
  })

  it('takes only an item it listed itself, by a safe id', async () => {
    listed()
    await catalog().list()
    expect(await catalog().file('../../etc/passwd')).toEqual({ ok: false, reason: 'stale' })
    expect(await catalog().file('not-listed')).toEqual({ ok: false, reason: 'stale' })
  })

  it('says why a file can’t be had', async () => {
    listed()
    await catalog().list()
    const answer = (status: number) =>
      respond({ [`${API}/catalog/${item.id}/asset`]: () => new Response('{}', { status }) })
    answer(401)
    expect(await catalog().file(item.id)).toEqual({ ok: false, reason: 'sign_in' })
    answer(403)
    expect(await catalog().file(item.id)).toEqual({ ok: false, reason: 'pro_required' })
    answer(404)
    expect(await catalog().file(item.id)).toEqual({ ok: false, reason: 'stale' })
    answer(500)
    expect(await catalog().file(item.id)).toEqual({ ok: false, reason: 'unavailable' })
    respond({})
    expect(await catalog().file(item.id)).toEqual({ ok: false, reason: 'offline' })

    respond({
      [`${API}/catalog/${item.id}/asset`]: () => Response.json({ url: 'https://files.test/rain.mp3' }),
      'https://files.test/': () => new Response('another file')
    })
    expect(await catalog().file(item.id)).toEqual({ ok: false, reason: 'stale' })
    expect(files()).toEqual([])
  })
})

describe('a sound’s picture and preview on the desktop', () => {
  const picture = Buffer.from('a webp picture')
  const preview = Buffer.from('a short mp3')
  const withParts = (version: number) => ({
    ...item,
    image: { version, checksum: createHash('sha256').update(picture).digest('hex') },
    hasPreview: true
  })
  const serve = (entry: object) =>
    respond({
      [`${API}/catalog/${item.id}/asset`]: () => Response.json({ url: 'https://files.test/file' }),
      [`${API}/catalog/${item.id}/image`]: () => Response.json({ url: 'https://files.test/image' }),
      [`${API}/catalog/${item.id}/preview`]: () => Response.json({ url: 'https://files.test/preview' }),
      [`${API}/catalog`]: () => Response.json({ items: [entry] }),
      'https://files.test/file': () => new Response(bytes),
      'https://files.test/image': () => new Response(picture),
      'https://files.test/preview': () => new Response(preview)
    })

  it('keeps each part apart: a new picture replaces only the old picture', async () => {
    serve(withParts(1))
    await catalog().list()
    expect(await catalog().file(item.id, 'image')).toMatchObject({ ok: true, mime: 'image/webp' })
    expect(await catalog().file(item.id, 'preview')).toMatchObject({ ok: true, mime: 'audio/mpeg' })
    expect(await catalog().file(item.id)).toMatchObject({ ok: true, mime: 'audio/mpeg' })
    expect(files().sort()).toEqual([`${item.id}-2`, `${item.id}.image-1`, `${item.id}.preview-2`].sort())

    serve(withParts(2))
    await catalog().list()
    await catalog().file(item.id, 'image')
    expect(files().sort()).toEqual([`${item.id}-2`, `${item.id}.image-2`, `${item.id}.preview-2`].sort())
    // Kept: offline, the picture is still there.
    respond({})
    const offline = await catalog().file(item.id, 'image')
    expect(offline.ok && Buffer.from(offline.data)).toEqual(picture)
  })

  it('asks for a picture or preview without an account, and has none to offer for a sound without', async () => {
    serve(withParts(1))
    await catalog().list()
    await catalog().file(item.id, 'preview')
    const asked = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/preview'))!
    expect(asked[1].headers).toEqual({})

    serve(item)
    await catalog().list()
    expect(await catalog().file(item.id, 'image')).toEqual({ ok: false, reason: 'stale' })
    expect(await catalog().file(item.id, 'preview')).toEqual({ ok: false, reason: 'stale' })
  })

  it('turns a picture that isn’t the one listed away', async () => {
    serve({ ...withParts(1), image: { version: 1, checksum: 'not-it' } })
    await catalog().list()
    expect(await catalog().file(item.id, 'image')).toEqual({ ok: false, reason: 'stale' })
    expect(files()).toEqual([])
  })
})
