import { createHash } from 'node:crypto'

/** A strong ETag for a JSON answer: the same value always gives the same tag. */
export const etagOf = (value: unknown) =>
  `"${createHash('sha256').update(JSON.stringify(value)).digest('base64url').slice(0, 22)}"`

/** Whether an If-None-Match header names this ETag (in a list, or weakened by a proxy: W/"…"). */
export const matchesEtag = (header: string | undefined, etag: string) =>
  !!header &&
  header
    .split(',')
    .map((tag) => tag.trim().replace(/^W\//, ''))
    .some((tag) => tag === etag || tag === '*')
