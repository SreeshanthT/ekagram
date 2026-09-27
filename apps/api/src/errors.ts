import type { ApiError, ApiErrorCode } from '@ekagram/contract'
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify'
import { isResponseSerializationError } from 'fastify-type-provider-zod'
import { RequestValidationError } from './validation'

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

/** Client errors keep their status; the code follows from it. */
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

/** Shown instead of the thrown message for client errors we didn't write the message for. */
const GENERIC_MESSAGE: Partial<Record<ApiErrorCode, string>> = {
  bad_request: 'Bad request',
  unauthorized: 'Authentication required',
  forbidden: 'Forbidden',
  not_found: 'Not found',
  method_not_allowed: 'Method not allowed',
  conflict: 'Conflict',
  payload_too_large: 'Request body too large',
  unsupported_media_type: 'Unsupported media type',
  rate_limited: 'Too many requests'
}

/** Fastify's own errors (bad JSON, oversized body, wrong content type, …) have safe, useful messages. */
function isFastifyError(err: FastifyError): boolean {
  return typeof err.code === 'string' && err.code.startsWith('FST_')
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

/** Maps every thrown error to the standard envelope. Only AppError and Fastify's own errors show
 *  their message; anything else gets a generic one, so internals (SQL, file paths, stack traces)
 *  never reach the client. Unexpected errors are logged in full. */
export function errorHandler(err: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  if (err instanceof RequestValidationError) {
    return sendError(reply, request, 400, {
      code: 'validation_failed',
      message: 'Request validation failed',
      details: err.toDetails()
    })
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
    const code = CODE_FOR_STATUS[status] ?? 'bad_request'
    if (isFastifyError(err)) return sendError(reply, request, status, { code, message: err.message })
    request.log.warn({ err }, 'Client error thrown without AppError; message hidden from the response')
    return sendError(reply, request, status, { code, message: GENERIC_MESSAGE[code] ?? 'Bad request' })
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
