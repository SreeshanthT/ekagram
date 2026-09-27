import { randomUUID } from 'node:crypto'
import { hashPassword } from 'better-auth/crypto'
import type { Db } from '../db/client'
import { accounts, users } from '../db/schema'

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

/** A verified email + password account, created directly (skipping the verification email). */
export async function createAccount(db: Db, email: string, password: string): Promise<string> {
  const id = randomUUID()
  await db.insert(users).values({ id, name: email.split('@')[0], email, emailVerified: true })
  await db.insert(accounts).values({
    id: `${id}-credential`,
    userId: id,
    accountId: id,
    providerId: 'credential',
    password: await hashPassword(password),
    updatedAt: new Date()
  })
  return id
}
