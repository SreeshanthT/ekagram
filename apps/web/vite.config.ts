import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// A fixed port: the origin the local API trusts (TRUSTED_ORIGINS in deploy/docker/compose.dev.yml),
// so it must not drift. Not Vite's default 5173, which the desktop app's dev server uses.
export default defineConfig({
  plugins: [react()],
  server: { port: 5180, strictPort: true },
  preview: { port: 5180, strictPort: true }
})
