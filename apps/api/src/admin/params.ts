import { z } from 'zod'

/** An account id in an /admin/users/:id route. */
export const userParams = z.object({ id: z.string().min(1).max(200) })
