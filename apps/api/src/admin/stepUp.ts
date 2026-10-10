import { eq } from 'drizzle-orm'
import type { FastifyRequest } from 'fastify'
import type { Db } from '../db/client'
import { adminStepUps } from '../db/schema'
import { AppError } from '../errors'

/** How long a confirmed password lets an admin make sensitive changes (#153). */
export const STEP_UP_WINDOW_MS = 10 * 60_000

/** Until when this session may make sensitive admin changes, or null. */
export async function stepUpUntil(db: Db, sessionId: string, now = new Date()): Promise<Date | null> {
  const [row] = await db.select({ at: adminStepUps.at }).from(adminStepUps).where(eq(adminStepUps.sessionId, sessionId))
  if (!row) return null
  const until = new Date(row.at.getTime() + STEP_UP_WINDOW_MS)
  return until > now ? until : null
}

/**
 * A hook (onRequest, after requireAdmin) for sensitive admin actions: 403 step_up_required unless
 * this session's admin confirmed their password within the window (ADR 0009: admin is a high-value
 * target, so a stolen session alone can't suspend users, grant Pro or change what everyone gets).
 */
export const requireStepUp = (db: Db) => async (request: FastifyRequest) => {
  if (!request.sessionId || !(await stepUpUntil(db, request.sessionId))) {
    throw new AppError(403, 'step_up_required', 'Confirm your password to do this')
  }
}
