import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// A fixed port: the origin the local API trusts (TRUSTED_ORIGINS in deploy/docker/compose.dev.yml),
// so it must not drift. Not Vite's default 5173, which the desktop app's dev server uses.
export default defineConfig(({ command, mode }) => {
  // A build without VITE_API_URL talks to the local stack: right for `preview` and CI, wrong for any
  // deploy, which must set it. Say so loudly rather than ship a site that can't reach its API.
  if (command === 'build' && !loadEnv(mode, process.cwd(), 'VITE_').VITE_API_URL && !process.env.VITE_API_URL) {
    console.warn('VITE_API_URL is not set: this build calls the local API (http://localhost:3000).')
  }
  return {
    plugins: [react()],
    server: { port: 5180, strictPort: true },
    preview: { port: 5180, strictPort: true }
  }
})
