import { AI_CONSENT_VERSION, type AiProcessor } from '@ekagram/contract'
import { eq } from 'drizzle-orm'
import type { Db } from '../db/client'
import { aiConsents } from '../db/schema'

// Consent to AI (#151): nothing is sent to a model until the account agrees, and it agrees again when
// the consent's wording changes (its version) or the services content may go to change.

const providerList = (processors: AiProcessor[]) => processors.map((p) => p.id).join(',')

export async function hasAiConsent(db: Db, userId: string, processors: AiProcessor[]): Promise<boolean> {
  const [row] = await db.select().from(aiConsents).where(eq(aiConsents.userId, userId))
  return row !== undefined && row.version === AI_CONSENT_VERSION && row.providers === providerList(processors)
}

export async function giveAiConsent(db: Db, userId: string, processors: AiProcessor[], at: Date): Promise<void> {
  const values = { version: AI_CONSENT_VERSION, providers: providerList(processors), consentedAt: at }
  await db
    .insert(aiConsents)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: aiConsents.userId, set: values })
}

export async function withdrawAiConsent(db: Db, userId: string): Promise<void> {
  await db.delete(aiConsents).where(eq(aiConsents.userId, userId))
}
