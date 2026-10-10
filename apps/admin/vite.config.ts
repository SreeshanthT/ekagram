import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// A fixed port: the origin the local API trusts (TRUSTED_ORIGINS in deploy/docker/compose.dev.yml).
// In production it's its own site on the admin. subdomain (ADR 0009), deployed with v0.9.0.
export default defineConfig(({ command, mode }) => {
  if (command === 'build' && !loadEnv(mode, process.cwd(), 'VITE_').VITE_API_URL && !process.env.VITE_API_URL) {
    console.warn('VITE_API_URL is not set: this build calls the local API (http://localhost:3000).')
  }
  return {
    plugins: [react()],
    server: { port: 5175, strictPort: true },
    preview: { port: 5175, strictPort: true }
  }
})
