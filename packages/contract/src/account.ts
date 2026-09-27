import { z } from 'zod'

export const userRoleSchema = z.enum(['user', 'admin'])
export type UserRole = z.infer<typeof userRoleSchema>

/** The signed-in account, as returned by GET /me. */
export const accountSchema = z.object({
  id: z.string(),
  email: z.email(),
  name: z.string(),
  emailVerified: z.boolean(),
  image: z.string().nullable(),
  role: userRoleSchema,
  createdAt: z.string()
})
export type Account = z.infer<typeof accountSchema>
