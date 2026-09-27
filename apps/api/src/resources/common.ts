import { and, asc, eq, gt, isNull, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import type { ListQuery } from '@ekagram/contract'

/** Columns every user-owned, tombstoned table has. */
export interface OwnedTable {
  userId: AnyPgColumn
  id: AnyPgColumn
  updatedAt: AnyPgColumn
  deletedAt: AnyPgColumn
}

/** The live (non-deleted) row `id` owned by `userId`. Rows of other users are simply not found. */
export function ownedLive(table: OwnedTable, userId: string, id: string) {
  return and(eq(table.userId, userId), eq(table.id, id), isNull(table.deletedAt))
}

/**
 * Conditions for a page of a user's live rows, ordered by id: keyset pagination (`after` = last id
 * of the previous page) plus the optional `updatedSince` filter.
 */
export function pageConditions(table: OwnedTable, userId: string, query: ListQuery, extra: (SQL | undefined)[] = []) {
  return and(
    eq(table.userId, userId),
    isNull(table.deletedAt),
    query.after ? gt(table.id, query.after) : undefined,
    query.updatedSince ? gt(table.updatedAt, new Date(query.updatedSince)) : undefined,
    ...extra
  )
}

export const pageOrder = (table: OwnedTable) => asc(table.id)

/** Fetch `limit + 1` rows, then call this: it trims the extra row and derives the next cursor. */
export function toPage<Row extends { id: string }, Item>(rows: Row[], limit: number, map: (row: Row) => Item) {
  const hasMore = rows.length > limit
  const pageRows = hasMore ? rows.slice(0, limit) : rows
  return { items: pageRows.map(map), nextCursor: hasMore ? pageRows[pageRows.length - 1].id : null }
}
