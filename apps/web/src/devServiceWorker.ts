// Development only. A service worker installed by a production build served on this same address
// (`npm run preview` uses port 5180 too) keeps serving that build's precached copy on ordinary loads,
// so the dev server's changes only show after a hard reload. Once the dev app does load, it removes
// any such worker and its caches, and reloads once if one was in control of the page.

const RELOADED = 'ekagram.dev.swRemoved'

export async function removeStaleServiceWorkers(): Promise<void> {
  if (!('serviceWorker' in navigator)) return
  const registrations = await navigator.serviceWorker.getRegistrations()
  if (registrations.length === 0) return
  await Promise.all(registrations.map((r) => r.unregister()))
  if ('caches' in window) await Promise.all((await caches.keys()).map((key) => caches.delete(key)))
  console.info(`Removed ${registrations.length} service worker(s) left by a production build`)
  // Once only, should something register one again.
  if (navigator.serviceWorker.controller && !sessionStorage.getItem(RELOADED)) {
    sessionStorage.setItem(RELOADED, '1')
    window.location.reload()
  }
}
