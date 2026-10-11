import { defineConfig } from 'vitest/config'

// `unit` tests run anywhere. `db` tests (*.db.test.ts) need Docker: one Postgres container is started
// per run (src/test/db-global-setup.ts) and every test file gets its own database cloned from a
// migrated template. Run one project with `vitest run --project unit`.
export default defineConfig({
  test: {
    // `npm run test:coverage`: both projects together, so db-backed routes count. CI publishes the
    // summary on the run page and the HTML report as an artifact.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: [
        'src/**/*.test.ts',
        'src/test/**',
        // Thin process entry points; CI's image smoke test runs the server and migrations for real.
        'src/server.ts',
        'src/migrate.ts',
        'src/seed.ts',
        'src/openapi.ts',
        'src/load-sync.ts',
        'src/load-live.ts',
        'src/storage/setup.ts',
        'src/grantAdmin.ts',
        'src/db/script.ts'
      ],
      reporter: ['text-summary', 'json-summary', 'html', 'lcov'],
      // A floor a little under current coverage (~96% lines, ~92% branches) so it can't quietly erode.
      thresholds: { statements: 92, branches: 88, functions: 90, lines: 92 }
    },
    projects: [
      {
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts'],
          exclude: ['src/**/*.db.test.ts']
        }
      },
      {
        test: {
          name: 'db',
          include: ['src/**/*.db.test.ts'],
          globalSetup: ['src/test/db-global-setup.ts'],
          testTimeout: 30_000,
          hookTimeout: 120_000
        }
      }
    ]
  }
})
