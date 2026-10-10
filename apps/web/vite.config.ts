import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// A fixed port: the origin the local API trusts (TRUSTED_ORIGINS in deploy/docker/compose.dev.yml),
// so it must not drift. Not Vite's default 5173, which the desktop app's dev server uses.
export default defineConfig(({ command, mode }) => {
  // A build without VITE_API_URL talks to the local stack: right for `preview` and CI, wrong for any
  // deploy, which must set it. Say so loudly rather than ship a site that can't reach its API.
  if (command === 'build' && !loadEnv(mode, process.cwd(), 'VITE_').VITE_API_URL && !process.env.VITE_API_URL) {
    console.warn('VITE_API_URL is not set: this build calls the local API (http://localhost:3000).')
  }
  return {
    // This build's version, for the remote config's minimum (#159).
    define: { __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? '0.0.0') },
    plugins: [
      react(),
      // Installable, and opens offline after the first visit (#128): a service worker precaches the
      // whole built app (code, styles, images, sounds). A new deploy waits for the user's go-ahead
      // (UpdatePrompt), so a running timer is never reloaded out from under them.
      VitePWA({
        registerType: 'prompt',
        manifest: {
          name: 'Ekagram',
          short_name: 'Ekagram',
          description: 'A focused Pomodoro timer with tasks, on every device.',
          start_url: '/',
          scope: '/',
          display: 'standalone',
          background_color: '#101923',
          theme_color: '#101923',
          icons: [
            { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
            { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
          ]
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,png,webp,svg,wav,txt,webmanifest}'],
          // Every address is the app (client-side routes): offline, they all open it. Except the API's,
          // where it's served from the same host (under /api, or its /auth links): those go to the server.
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [/^\/api(\/|$)/, /^\/auth\//],
          cleanupOutdatedCaches: true
        }
      })
    ],
    server: { port: 5180, strictPort: true },
    preview: { port: 5180, strictPort: true }
  }
})
