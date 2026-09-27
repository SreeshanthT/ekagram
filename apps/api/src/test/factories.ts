import { randomUUID } from 'node:crypto'
import type { Db } from '../db/client'
import { users } from '../db/schema'

/** Inserts users directly (verified, role `user`); every app row needs one because of the FK. */
export async function createUsers(db: Db, ...ids: string[]): Promise<void> {
  await db
    .insert(users)
    .values(ids.map((id) => ({ id, name: `User ${id}`, email: `${id}@test.local`, emailVerified: true })))
    .onConflictDoNothing()
}

export async function createUser(db: Db, id: string = randomUUID()): Promise<string> {
  await createUsers(db, id)
  return id
}
