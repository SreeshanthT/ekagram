/** Where the Ekagram API is: VITE_API_URL at build time (vite.config.ts warns when a build has none),
 *  else the local stack. An empty value counts as unset. */
export const API_URL = (import.meta.env.VITE_API_URL || 'http://localhost:3000').replace(/\/+$/, '')

/** This build's version (package.json), compared with the remote config's minimum (#159). */
export const APP_VERSION: string = __APP_VERSION__
