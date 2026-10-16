import { createHash } from 'node:crypto'
import type { CatalogEntry } from '@ekagram/contract/constants'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { API_URL } from './config'
import { webCatalog } from './webCatalog'

// Cache Storage, in memory (Node has none): enough for what the catalog does with it.
const stored = new Map<string, Response>()
const cache = {
  match: async (key: string) => stored.get(key)?.clone(),
  put: async (key: string, res: Response) => void stored.set(key, res),
  keys: async () => [...stored.keys()].map((url) => new Request(url)),
  delete: async (req: Request) => stored.delete(req.url)
}
vi.stubGlobal('caches', { open: async () => cache })

const bytes = new TextEncoder().encode('an mp3 file')
const item: CatalogEntry = {
  id: 'rain',
  type: 'sound',
  name: 'Rain',
  category: 'Nature',
  tier: 'free',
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
const catalog = { items: [item] }

let fetchMock: ReturnType<typeof vi.fn>
const respond = (routes: Record<string, () => Response | Promise<Response>>) =>
  fetchMock.mockImplementation(async (url: string) => {
    const route = Object.entries(routes).find(([prefix]) => String(url).startsWith(prefix))
    if (!route) throw new TypeError('Failed to fetch')
    return route[1]()
  })

beforeEach(() => {
  stored.clear()
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.stubGlobal('caches', { open: async () => cache })
})

describe('the catalog on the web (#156)', () => {
  it('reads the catalog, asks again with its ETag, and keeps it for offline use', async () => {
    respond({ [`${API_URL}/catalog`]: () => Response.json(catalog, { headers: { etag: '"v1"' } }) })
    expect(await webCatalog.list()).toEqual([item])

    respond({ [`${API_URL}/catalog`]: () => new Response(null, { status: 304 }) })
    expect(await webCatalog.list()).toEqual([item])
    expect(fetchMock.mock.calls.at(-1)![1].headers).toEqual({ 'if-none-match': '"v1"' })

    respond({})
    expect(await webCatalog.list()).toEqual([item])
  })

  it('has nothing to offer before it was ever read, offline', async () => {
    respond({})
    expect(await webCatalog.list()).toBeNull()
  })

  it('fetches a file once, checks it, keeps it, and plays it offline after', async () => {
    respond({
      [`${API_URL}/catalog/rain/asset`]: () => Response.json({ url: 'https://files.test/rain.mp3' }),
      'https://files.test/': () => new Response(bytes)
    })
    const first = await webCatalog.file(item)
    expect(first.ok && new Uint8Array(first.data)).toEqual(bytes)
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ credentials: 'include' })

    respond({})
    const offline = await webCatalog.file(item)
    expect(offline.ok && new Uint8Array(offline.data)).toEqual(bytes)
  })

  it('keeps only the newest version of an item', async () => {
    stored.set(`${API_URL}/catalog-files/rain/1`, new Response('old'))
    respond({
      [`${API_URL}/catalog/rain/asset`]: () => Response.json({ url: 'https://files.test/rain.mp3' }),
      'https://files.test/': () => new Response(bytes)
    })
    await webCatalog.file(item)
    expect([...stored.keys()]).toEqual([`${API_URL}/catalog-files/rain/2`])
  })

  it('says why a file can’t be had', async () => {
    const answer = (status: number) =>
      respond({ [`${API_URL}/catalog/rain/asset`]: () => new Response('{}', { status }) })
    answer(401)
    expect(await webCatalog.file(item)).toEqual({ ok: false, reason: 'sign_in' })
    answer(403)
    expect(await webCatalog.file(item)).toEqual({ ok: false, reason: 'pro_required' })
    answer(404)
    expect(await webCatalog.file(item)).toEqual({ ok: false, reason: 'stale' })
    answer(503)
    expect(await webCatalog.file(item)).toEqual({ ok: false, reason: 'unavailable' })
    respond({})
    expect(await webCatalog.file(item)).toEqual({ ok: false, reason: 'offline' })

    // A file that isn't the version listed (replaced since): the catalog is out of date.
    respond({
      [`${API_URL}/catalog/rain/asset`]: () => Response.json({ url: 'https://files.test/rain.mp3' }),
      'https://files.test/': () => new Response('another file')
    })
    expect(await webCatalog.file(item)).toEqual({ ok: false, reason: 'stale' })
    expect(stored.size).toBe(0)
  })

  it('still works where Cache Storage is blocked', async () => {
    vi.stubGlobal('caches', {
      open: async () => {
        throw new Error('SecurityError')
      }
    })
    respond({
      [`${API_URL}/catalog/rain/asset`]: () => Response.json({ url: 'https://files.test/rain.mp3' }),
      [`${API_URL}/catalog`]: () => Response.json(catalog),
      'https://files.test/': () => new Response(bytes)
    })
    expect((await webCatalog.file(item)).ok).toBe(true)
    expect(await webCatalog.list()).toEqual([item])
  })
})

describe('a sound’s picture and preview on the web', () => {
  const picture = new TextEncoder().encode('a webp picture')
  const withParts: CatalogEntry = {
    ...item,
    image: { version: 3, checksum: createHash('sha256').update(picture).digest('hex') },
    hasPreview: true
  }

  it('keeps a picture apart from the file, replacing only an older picture', async () => {
    stored.set(`${API_URL}/catalog-files/rain/2`, new Response(bytes))
    stored.set(`${API_URL}/catalog-images/rain/2`, new Response('old picture'))
    respond({
      [`${API_URL}/catalog/rain/image`]: () => Response.json({ url: 'https://files.test/rain.webp' }),
      'https://files.test/': () => new Response(picture)
    })
    const got = await webCatalog.file(withParts, 'image')
    expect(got).toMatchObject({ ok: true, mime: 'image/webp' })
    expect([...stored.keys()].sort()).toEqual(
      [`${API_URL}/catalog-files/rain/2`, `${API_URL}/catalog-images/rain/3`].sort()
    )
  })

  it('gets a preview without a check, and has none for a sound without', async () => {
    respond({
      [`${API_URL}/catalog/rain/preview`]: () => Response.json({ url: 'https://files.test/preview.mp3' }),
      'https://files.test/': () => new Response('a short mp3')
    })
    expect(await webCatalog.file(withParts, 'preview')).toMatchObject({ ok: true, mime: 'audio/mpeg' })
    expect(stored.has(`${API_URL}/catalog-previews/rain/2`)).toBe(true)
    expect(await webCatalog.file(item, 'preview')).toEqual({ ok: false, reason: 'stale' })
    expect(await webCatalog.file(item, 'image')).toEqual({ ok: false, reason: 'stale' })
  })
})
