import type { paths } from '@ekagram/api-client'

/**
 * What a GET route answers with, from the API's OpenAPI spec (generated into @ekagram/api-client):
 * a page reads the same shape the API promises, and a change to it fails typecheck here.
 */
export type Answer<P extends keyof paths> = paths[P] extends {
  get: { responses: { 200: { content: { 'application/json': infer T } } } }
}
  ? T
  : never
