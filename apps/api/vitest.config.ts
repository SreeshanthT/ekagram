import { defineConfig } from 'vitest/config'

// `unit` tests run anywhere. `db` tests (*.db.test.ts) need Docker: one Postgres container is started
// per run (src/test/db-global-setup.ts) and every test file gets its own database cloned from a
// migrated template. Run one project with `vitest run --project unit`.
export default defineConfig({
  test: {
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
