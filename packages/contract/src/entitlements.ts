import { z } from 'zod'
import { LIMIT_CATALOG, LIMIT_KEYS, type LimitKey } from './limits'

export * from './limits'

// Plans and their limits (#119, ADR 0007). The catalog below is the one list of everything a plan can
// limit: the API resolves and enforces it, admins edit each plan's values (stored by the API; these
// are the defaults), and clients show them. A limit applies to an account's synced data only: the
// desktop app without an account is never limited.

export const planSchema = z.enum(['free', 'pro'])
export type Plan = z.infer<typeof planSchema>

export const limitKeySchema = z.enum(LIMIT_KEYS as [LimitKey, ...LimitKey[]])

/** A limit's value: a count (null = unlimited) or a flag. */
export const limitValueSchema = z.union([z.number().int().min(0).max(1_000_000_000), z.boolean(), z.null()])
export type LimitValue = z.infer<typeof limitValueSchema>

/** Whether `value` fits the key's kind: counts take a number or null, flags a boolean. */
export function isValidLimitValue(key: LimitKey, value: unknown): value is LimitValue {
  if (!limitValueSchema.safeParse(value).success) return false
  return LIMIT_CATALOG[key].kind === 'flag' ? typeof value === 'boolean' : typeof value !== 'boolean'
}

// Responses are keyed by plain strings, not the catalog's keys: a newer server can add a limit, and an
// older client must still read the response (and ignore the keys it doesn't know).

/** Every limit with its value. */
export const limitsSchema = z.record(z.string(), limitValueSchema)
export type Limits = Record<LimitKey, LimitValue>

/** A partial update of a plan's limits; each value must fit its key's kind. */
export const planLimitsPatchSchema = z.partialRecord(limitKeySchema, limitValueSchema).superRefine((patch, ctx) => {
  for (const [key, value] of Object.entries(patch)) {
    if (!isValidLimitValue(key as LimitKey, value)) {
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: LIMIT_CATALOG[key as LimitKey].kind === 'flag' ? 'Expected true or false' : 'Expected a count or null'
      })
    }
  }
})
export type PlanLimitsPatch = z.infer<typeof planLimitsPatchSchema>

export const entitlementSourceSchema = z.enum(['razorpay', 'play', 'comp'])
export type EntitlementSource = z.infer<typeof entitlementSourceSchema>

export const entitlementStatusSchema = z.enum(['active', 'past_due', 'canceled', 'expired'])
export type EntitlementStatus = z.infer<typeof entitlementStatusSchema>

/** What an account is entitled to, as GET /me/entitlements returns it. */
export const entitlementsSchema = z.object({
  /** The plan in effect now (a lapsed Pro subscription is back on free). */
  plan: planSchema,
  /** Where Pro comes from, while it's in effect; null on free (or a source this version doesn't know). */
  source: entitlementSourceSchema.nullable(),
  /** When the current Pro period ends (renews or lapses); null on free or for Pro without an end. */
  periodEnd: z.string().nullable(),
  limits: limitsSchema as unknown as z.ZodType<Limits>,
  /** Current use of each enforced count limit. For devices: every device that has tried to sync,
   *  including any turned away for being over the limit. */
  usage: z.record(z.string(), z.number().int().min(0)) as unknown as z.ZodType<Partial<Record<LimitKey, number>>>,
  /** Limits the account is over (e.g. after a downgrade): nothing is removed, but nothing new is added. */
  overLimit: z.array(z.string()) as unknown as z.ZodType<LimitKey[]>
})
export type Entitlements = z.infer<typeof entitlementsSchema>

/** One catalog entry, with each plan's current value, as admins see it. */
export const planLimitEntrySchema = z.object({
  key: limitKeySchema,
  kind: z.enum(['count', 'flag']),
  enforced: z.boolean(),
  description: z.string(),
  defaults: z.record(planSchema, limitValueSchema),
  values: z.record(planSchema, limitValueSchema)
})
export type PlanLimitEntry = z.infer<typeof planLimitEntrySchema>

/** Gives an account Pro without payment (support, testers); `periodEnd` null means no end. */
export const compEntitlementSchema = z.object({
  plan: z.literal('pro'),
  periodEnd: z.iso.datetime({ offset: true }).nullable()
})
export type CompEntitlement = z.infer<typeof compEntitlementSchema>

/** A limit that applies to one account instead of its plan's. */
export const limitOverrideSchema = z.object({
  value: limitValueSchema,
  reason: z.string().trim().min(1).max(500),
  expiresAt: z.iso.datetime({ offset: true }).nullable().default(null)
})
export type LimitOverride = z.infer<typeof limitOverrideSchema>
