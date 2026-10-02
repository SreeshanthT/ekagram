/** Where the Ekagram API is: VITE_API_URL at build time (vite.config.ts warns when a build has none),
 *  else the local stack. An empty value counts as unset. */
export const API_URL = (import.meta.env.VITE_API_URL || 'http://localhost:3000').replace(/\/+$/, '')
