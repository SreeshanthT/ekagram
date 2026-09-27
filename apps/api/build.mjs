// Bundles the server (dist/server.js) and the migration runner (dist/migrate.js, the deploy's release
// command). Workspace packages (@ekagram/*) ship TypeScript source, so they are bundled in; every other
// package stays external and is loaded from node_modules at runtime.
import { build } from 'esbuild'
import { rm } from 'node:fs/promises'

await rm('dist', { recursive: true, force: true })

await build({
  entryPoints: ['src/server.ts', 'src/migrate.ts'],
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  logLevel: 'info',
  plugins: [
    {
      name: 'externalize-third-party',
      setup(b) {
        b.onResolve({ filter: /^[^./]/ }, (args) =>
          args.path.startsWith('@ekagram/') ? undefined : { path: args.path, external: true }
        )
      }
    }
  ]
})
