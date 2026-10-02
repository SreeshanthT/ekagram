/** Where the Ekagram API is: VITE_API_URL at build time, else the local stack. */
export const API_URL = (import.meta.env.VITE_API_URL ?? 'http://localhost:3000').replace(/\/+$/, '')
