import { PostgreSqlContainer } from '@testcontainers/postgresql'
import { fileURLToPath } from 'node:url'
import type { TestProject } from 'vitest/node'
import { createDatabase, runMigrations } from '../db/client'

const TEMPLATE_DB = 'ekagram_template'
const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url))

declare module 'vitest' {
  export interface ProvidedContext {
    /** Connection URL to the server's maintenance database (for CREATE DATABASE). */
    pgAdminUrl: string
    /** A fully migrated database that test databases are cloned from. */
    pgTemplateDb: string
  }
}

/** Starts Postgres 18 once per test run and migrates a template database with the real migrations. */
export default async function setup(project: TestProject) {
  const container = await new PostgreSqlContainer('postgres:18-alpine').withDatabase(TEMPLATE_DB).start()

  const template = createDatabase(container.getConnectionUri(), { max: 1 })
  try {
    await runMigrations(template.db, MIGRATIONS_FOLDER)
  } finally {
    // Cloning requires the template to have no open connections.
    await template.close()
  }

  const adminUrl = new URL(container.getConnectionUri())
  adminUrl.pathname = '/postgres'
  project.provide('pgAdminUrl', adminUrl.toString())
  project.provide('pgTemplateDb', TEMPLATE_DB)

  return async () => {
    await container.stop()
  }
}
