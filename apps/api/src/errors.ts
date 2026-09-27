import type { ApiError, ApiErrorCode, ValidationIssue } from '@ekagram/contract'
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify'
import { hasZodFastifySchemaValidationErrors, isResponseSerializationError } from 'fastify-type-provider-zod'

/** An expected, client-facing failure. Throw it from a route; the error handler turns it into the envelope. */
export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly details?: unknown
  ) {
    super(message)
    this.name = 'AppError'
  }
}

export const notFound = (message = 'Not found') => new AppError(404, 'not_found', message)

/** Fastify's own 4xx errors (bad JSON, oversized body, wrong content type, …) keep their status. */
const CODE_FOR_STATUS: Record<number, ApiErrorCode> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  405: 'method_not_allowed',
  409: 'conflict',
  413: 'payload_too_large',
  415: 'unsupported_media_type',
  429: 'rate_limited',
  503: 'unavailable'
}

export function sendError(
  reply: FastifyReply,
  request: FastifyRequest,
  statusCode: number,
  error: Omit<ApiError['error'], 'requestId'>
): FastifyReply {
  const body: ApiError = { error: { ...error, requestId: request.id } }
  return reply.status(statusCode).send(body)
}

/** Maps every thrown error to the standard envelope. Anything unexpected becomes a generic 500 so
 *  internals (stack traces, SQL, file paths) never reach the client; the full error is logged. */
export function errorHandler(err: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  if (hasZodFastifySchemaValidationErrors(err)) {
    const details: ValidationIssue[] = err.validation.map((v) => ({
      path: [err.validationContext, ...(v.instancePath ? v.instancePath.split('/').filter(Boolean) : [])].join('.'),
      message: v.message ?? 'Invalid value'
    }))
    return sendError(reply, request, 400, { code: 'validation_failed', message: 'Request validation failed', details })
  }

  if (err instanceof AppError) {
    return sendError(reply, request, err.statusCode, { code: err.code, message: err.message, details: err.details })
  }

  if (isResponseSerializationError(err)) {
    request.log.error({ err, issues: err.cause.issues }, 'Response did not match its schema')
    return sendError(reply, request, 500, { code: 'internal', message: 'Internal server error' })
  }

  const status = err.statusCode ?? 500
  if (status >= 400 && status < 500) {
    return sendError(reply, request, status, { code: CODE_FOR_STATUS[status] ?? 'bad_request', message: err.message })
  }

  request.log.error({ err }, 'Unhandled error')
  return sendError(reply, request, 500, { code: 'internal', message: 'Internal server error' })
}

export function notFoundHandler(request: FastifyRequest, reply: FastifyReply) {
  return sendError(reply, request, 404, {
    code: 'not_found',
    message: `Route ${request.method} ${request.url.split('?')[0]} not found`
  })
}
