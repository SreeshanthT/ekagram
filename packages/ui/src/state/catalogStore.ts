import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { CATALOG_PARTS, catalogPart, type CatalogEntry, type CatalogPart } from '@ekagram/contract/constants'
import { platform } from '../platform'
import { forgetBuffer } from '../hooks/useAmbientLoop'
import { useAccountStore } from './accountStore'

/** How often the catalog is asked for again: a newly published item reaches a running app soon. */
export const CATALOG_POLL_MS = 30 * 60_000
/** After an item's file turned out out of date, the catalog is read again, but not more often. */
const STALE_REFRESH_MS = 60_000

type CatalogType = CatalogEntry['type']

interface CatalogState {
  /** The published items, as last read (from the server, or the copy this device kept). */
  items: CatalogEntry[]
  /** Goes up with each read of the catalog (and on coming back online): a file that couldn't be had is
   *  tried again then. */
  attempt: number
  /** Reads the catalog now and every CATALOG_POLL_MS; returns the stop. */
  start(): () => void
  refresh(): Promise<void>
  /** A URL that plays or shows the item's file, or a sound's picture or preview (blob:); null if it
   *  can't be had now. */
  urlFor(item: CatalogEntry, part?: CatalogPart): Promise<string | null>
}

const keyOf = (item: CatalogEntry) => `${item.id}@${item.version}`
/** A part's identity: replaced (a new version), it's another URL. */
const partKey = (item: CatalogEntry, part: CatalogPart) => {
  const wanted = catalogPart(item, part)
  return wanted ? `${part}:${item.id}@${wanted.version}` : null
}
/** Files turned into URLs this run (the bytes live as long as the URL). */
const urls = new Map<string, Promise<string | null>>()
let lastStaleRefresh = 0

/**
 * The content catalog in the apps (#156): sounds, chimes and dial backgrounds the team publishes,
 * listed beside the bundled ones. The platform keeps the list and each file on this device, so what
 * was used once works offline; what can't be had falls back to the bundled choice.
 */
export const useCatalogStore = create<CatalogState>((set, get) => ({
  items: [],
  attempt: 0,

  async refresh() {
    const items = await platform.catalog.list().catch(() => null)
    if (!items) return
    // Versions no longer listed: their URLs (and bytes) can go.
    const listed = new Set(items.flatMap((item) => CATALOG_PARTS.map((part) => partKey(item, part))))
    for (const [key, url] of urls) {
      if (listed.has(key)) continue
      urls.delete(key)
      void url.then((u) => {
        if (!u) return
        URL.revokeObjectURL(u)
        forgetBuffer(u)
      })
    }
    set((s) => ({ items, attempt: s.attempt + 1 }))
  },

  urlFor(item, part = 'file') {
    const key = partKey(item, part)
    if (!key) return Promise.resolve(null)
    let pending = urls.get(key)
    if (!pending) {
      pending = platform.catalog
        .file(item, part)
        .catch(() => ({ ok: false as const, reason: 'unavailable' as const }))
        .then((result) => {
          if (result.ok) return URL.createObjectURL(new Blob([result.data], { type: result.mime }))
          // Tried again next time (back online, signed in, a new version listed).
          urls.delete(key)
          if (result.reason === 'stale' && Date.now() - lastStaleRefresh > STALE_REFRESH_MS) {
            lastStaleRefresh = Date.now()
            void get().refresh()
          }
          return null
        })
      urls.set(key, pending)
    }
    return pending
  },

  start() {
    void get().refresh()
    const timer = setInterval(() => void get().refresh(), CATALOG_POLL_MS)
    // Back online: the catalog, and any file that couldn't be had offline.
    const online = () => void get().refresh()
    globalThis.addEventListener?.('online', online)
    return () => {
      clearInterval(timer)
      globalThis.removeEventListener?.('online', online)
    }
  }
}))

/** Whether this account has the Pro catalog (the `catalog.pro` limit: Pro has it; signed out doesn't). */
export function useProCatalog(): boolean {
  return useAccountStore((s) => s.status.plan?.entitlements?.limits['catalog.pro'] === true)
}

/** Whether an item can be used here: free, or Pro with the Pro catalog. */
export const usable = (item: CatalogEntry, proCatalog: boolean) => item.tier === 'free' || proCatalog

/**
 * The URL of a sound's picture, once it's had (kept on this device after the first time); null while
 * it isn't, or when the sound has none. For everyone, Pro or not.
 */
export function useCatalogImage(item: CatalogEntry | undefined): string | null {
  const key = item ? partKey(item, 'image') : null
  const [ready, setReady] = useState<{ key: string; url: string | null } | null>(null)
  const attempt = useCatalogStore((s) => s.attempt)
  const missing = !!key && (ready?.key !== key || ready.url === null)
  useEffect(() => {
    if (!item || !key || !missing) return
    let live = true
    void useCatalogStore
      .getState()
      .urlFor(item, 'image')
      .then((url) => {
        if (live) setReady({ key, url })
      })
    return () => {
      live = false
    }
    // The picture's identity is its key (id and version).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt])
  return key && ready?.key === key ? ready.url : null
}

/**
 * The URL of the chosen catalog item's file, once it's ready; null while it isn't (none chosen, not
 * listed, Pro without Pro, or not to be had right now), for the bundled choice to stand in.
 */
export function useCatalogFile(id: string | null, type: CatalogType): string | null {
  const proCatalog = useProCatalog()
  const item = useCatalogStore((s) => (id ? s.items.find((i) => i.id === id && i.type === type) : undefined))
  const chosen = item && usable(item, proCatalog) ? item : undefined
  const [ready, setReady] = useState<{ key: string; url: string | null } | null>(null)
  const key = chosen ? keyOf(chosen) : null
  // Asked again after each read of the catalog and when the account changes (signed in: a Pro item's
  // file can be had now); one already had comes straight from the store.
  const attempt = useCatalogStore((s) => s.attempt)
  const account = useAccountStore((s) => s.status.user?.id ?? null)
  const missing = !key || ready?.key !== key || ready.url === null
  useEffect(() => {
    if (!chosen || !missing) return
    let live = true
    void useCatalogStore
      .getState()
      .urlFor(chosen)
      .then((url) => {
        if (live) setReady({ key: keyOf(chosen), url })
      })
    return () => {
      live = false
    }
    // The item's identity is its id and version.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt, account])
  return key && ready?.key === key ? ready.url : null
}
