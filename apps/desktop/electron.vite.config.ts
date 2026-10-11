import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'

const CSP_META_TAG = /<meta\s+http-equiv="Content-Security-Policy"\s+content="[^"]*"\s*\/?>/

// unsafe-eval and the ws:/localhost connect-src exist only for the Vite dev server's HMR/React
// Fast Refresh; a production build loads static files with no dev server involved, so it can (and
// should) run under a strictly tighter policy.
// blob: in img, media and connect: catalog backgrounds and sounds (#156), whose bytes come from the main
// process and are shown or played through URLs the page makes itself.
const PRODUCTION_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' blob:"

/** Swaps the dev-mode CSP baked into each page (index, focus, mini, sticky, capture) for a stricter one, production builds only. */
function productionCsp(): Plugin {
  return {
    name: 'production-csp',
    transformIndexHtml: {
      // Runs after @vitejs/plugin-react's own html transform.
      order: 'post',
      handler(html, ctx) {
        if (ctx.server) return html // dev server is running - leave the dev CSP as-is
        return html.replace(CSP_META_TAG, `<meta http-equiv="Content-Security-Policy" content="${PRODUCTION_CSP}" />`)
      }
    }
  }
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()]
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/preload/index.ts'),
          restricted: resolve('src/preload/restricted.ts'),
          sticky: resolve('src/preload/sticky.ts'),
          capture: resolve('src/preload/capture.ts')
        }
      }
    }
  },
  renderer: {
    plugins: [react(), productionCsp()],
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/renderer/index.html'),
          focus: resolve('src/renderer/focus.html'),
          mini: resolve('src/renderer/mini.html'),
          sticky: resolve('src/renderer/sticky.html'),
          capture: resolve('src/renderer/capture.html')
        }
      }
    }
  }
})
