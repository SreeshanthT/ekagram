import {
  catalogPart,
  readCatalog,
  type CatalogEntry,
  type CatalogFileResult,
  type CatalogPart
} from '@ekagram/contract/constants'
import type { PlatformApi } from '@ekagram/ui'
import { API_URL } from './config'

/** Where the catalog and its files are kept on this browser (Cache Storage), so they work offline. */
const CACHE = 'ekagram-catalog-v1'
/** The catalog list's place in the cache (not a URL anything fetches). */
const LIST_KEY = `${API_URL}/catalog-list`
/** Where a part's copies are kept: the file where it always was, a sound's picture and preview apart. */
const PART_PATHS: Record<CatalogPart, string> = {
  file: 'catalog-files',
  image: 'catalog-images',
  preview: 'catalog-previews'
}
const partPrefix = (item: CatalogEntry, part: CatalogPart) => `${API_URL}/${PART_PATHS[part]}/${item.id}/`

const openCache = async (): Promise<Cache | null> => {
  try {
    return typeof caches === 'undefined' ? null : await caches.open(CACHE)
  } catch {
    // Storage blocked (a private window, say): the catalog works online only.
    return null
  }
}

const sha256 = async (data: ArrayBuffer) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), (b) => b.toString(16).padStart(2, '0')).join(
    ''
  )

/**
 * The content catalog on the web (#156): the list from GET /catalog (asked with its ETag, kept for
 * offline use), and each file fetched through a short-lived link once, checked against its checksum,
 * and kept in Cache Storage under its version (a new version replaces the old copy); a sound's picture
 * and preview the same way.
 */
export const webCatalog: PlatformApi['catalog'] = {
  async list() {
    const cache = await openCache()
    const kept = await cache?.match(LIST_KEY).catch(() => undefined)
    try {
      const etag = kept?.headers.get('etag')
      const res = await fetch(`${API_URL}/catalog`, {
        headers: etag ? { 'if-none-match': etag } : {},
        signal: AbortSignal.timeout(15_000)
      })
      if (res.status === 304 && kept) return readCatalog(await kept.json())
      if (!res.ok) return kept ? readCatalog(await kept.json()) : null
      const body: unknown = await res.json()
      const items = readCatalog(body)
      if (items && cache) {
        await cache
          .put(LIST_KEY, new Response(JSON.stringify(body), { headers: { etag: res.headers.get('etag') ?? '' } }))
          .catch(() => {})
      }
      return items
    } catch {
      // Offline: the copy kept, if any.
      return kept ? readCatalog(await kept.json().catch(() => null)) : null
    }
  },

  async file(item, part = 'file'): Promise<CatalogFileResult> {
    const wanted = catalogPart(item, part)
    if (!wanted) return { ok: false, reason: 'stale' }
    const key = `${partPrefix(item, part)}${wanted.version}`
    const cache = await openCache()
    const kept = await cache?.match(key).catch(() => undefined)
    if (kept) return { ok: true, data: await kept.arrayBuffer(), mime: wanted.mime }
    let link: Response
    try {
      // The session cookie, if any: a Pro item's link is for a Pro account only.
      link = await fetch(`${API_URL}/catalog/${encodeURIComponent(item.id)}/${wanted.route}`, {
        credentials: 'include',
        signal: AbortSignal.timeout(15_000)
      })
    } catch {
      return { ok: false, reason: 'offline' }
    }
    if (link.status === 401) return { ok: false, reason: 'sign_in' }
    if (link.status === 403) return { ok: false, reason: 'pro_required' }
    if (link.status === 404) return { ok: false, reason: 'stale' }
    if (!link.ok) return { ok: false, reason: 'unavailable' }
    let data: ArrayBuffer
    try {
      const { url } = (await link.json()) as { url: string }
      const res = await fetch(url, { signal: AbortSignal.timeout(120_000) })
      if (!res.ok) return { ok: false, reason: res.status === 404 || res.status === 403 ? 'stale' : 'unavailable' }
      data = await res.arrayBuffer()
    } catch {
      // The API answered, so this is storage refusing the browser (its CORS rules), unless the
      // connection went meanwhile.
      return { ok: false, reason: navigator.onLine === false ? 'offline' : 'unavailable' }
    }
    // Not the version the catalog listed (it was replaced since): the catalog is out of date.
    if (wanted.checksum && (await sha256(data)) !== wanted.checksum) return { ok: false, reason: 'stale' }
    if (cache) {
      // This version replaces any older copy of the same part.
      for (const request of await cache.keys().catch(() => [] as readonly Request[])) {
        if (request.url.startsWith(partPrefix(item, part))) await cache.delete(request).catch(() => {})
      }
      await cache.put(key, new Response(data, { headers: { 'content-type': wanted.mime } })).catch(() => {})
    }
    return { ok: true, data, mime: wanted.mime }
  }
}
