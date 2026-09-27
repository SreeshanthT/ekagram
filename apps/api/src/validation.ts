import type { ValidationIssue } from '@ekagram/contract'
import type { FastifySchemaCompiler } from 'fastify'
import type { ZodType, core } from 'zod'

/** A request part (`body`, `querystring`, `params`, `headers`) failed its zod schema. Keeps zod's
 *  issues intact so every failing field can be reported with its exact path. */
export class RequestValidationError extends Error {
  readonly statusCode = 400

  constructor(
    readonly part: string,
    readonly issues: core.$ZodIssue[]
  ) {
    super(`Invalid ${part}`)
    this.name = 'RequestValidationError'
  }

  toDetails(): ValidationIssue[] {
    return this.issues.map((issue) => {
      const segments = [this.part, ...issue.path.map((p) => (typeof p === 'symbol' ? p.toString() : p))]
      return { path: segments.join('.'), segments, message: issue.message }
    })
  }
}

/**
 * Replaces fastify-type-provider-zod's validator so failures keep zod's structured paths (its own
 * errors only carry a `/`-joined string, which is ambiguous for keys containing `/`). Serialization
 * and the type provider still come from the library.
 */
export const validatorCompiler: FastifySchemaCompiler<ZodType> =
  ({ schema, httpPart }) =>
  (data) => {
    const result = schema.safeParse(data)
    return result.success
      ? { value: result.data }
      : { error: new RequestValidationError(httpPart ?? 'request', result.error.issues) }
  }
