import closeWithGrace from 'close-with-grace'
import { buildApp } from './app'
import { ConfigError, loadConfig } from './config'

async function main() {
  const config = loadConfig()
  const app = await buildApp({ config })

  // On SIGTERM/SIGINT (deploys, Ctrl+C) stop accepting connections and let in-flight requests finish,
  // giving up after 10s; an uncaught error takes the same path after being logged.
  closeWithGrace({ delay: 10_000 }, async ({ err, signal }) => {
    if (err) app.log.error({ err }, 'Shutting down after an unhandled error')
    else app.log.info({ signal }, 'Shutting down')
    await app.close()
  })

  await app.listen({ host: config.host, port: config.port })
}

main().catch((err) => {
  // Configuration problems are listed plainly; anything else is a crash before logging was set up.
  console.error(err instanceof ConfigError ? err.message : err)
  process.exit(1)
})
