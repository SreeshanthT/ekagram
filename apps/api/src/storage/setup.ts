import { ConfigError, loadStorageConfig } from '../config'
import { createStorage } from './storage'

// Creates the catalog's bucket in local object storage: `npm run storage:setup -w @ekagram/api`
// (the dev stack runs it on start). Production buckets are made with the provider, not by this.
async function main() {
  const { env, storage: config } = loadStorageConfig()
  if (env === 'production') throw new Error('Refusing to set up storage with NODE_ENV=production')
  if (!config) {
    console.log('No object storage configured (STORAGE_*): skipped')
    return
  }
  const made = await createStorage(config).ensureBucket()
  console.log(made ? `Bucket ${config.bucket} created` : `Bucket ${config.bucket} ready`)
}

main().catch((err) => {
  console.error(err instanceof ConfigError ? err.message : err)
  process.exit(1)
})
