import type { SerializedError } from '../types.ts'

/** Thrown by handlers to skip remaining retries and fail the task immediately. */
export class PermanentError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'PermanentError'
  }
}

/**
 * Thrown by handlers to request a retry after a specific delay (e.g. honoring
 * an HTTP Retry-After header). Overrides the configured backoff for this attempt.
 */
export class RetryAfterError extends Error {
  readonly retryAfterMs: number

  constructor(
    retryAfterMs: number,
    message = `retry after ${retryAfterMs}ms`,
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = 'RetryAfterError'
    this.retryAfterMs = retryAfterMs
  }
}

/** Raised via the task's AbortSignal when a per-attempt timeout elapses. */
export class TimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`task timed out after ${timeoutMs}ms`)
    this.name = 'TimeoutError'
  }
}

export function serializeError(error: unknown): SerializedError {
  if (error instanceof Error) {
    const serialized: SerializedError = { name: error.name, message: error.message }
    if (error.stack !== undefined) serialized.stack = error.stack
    return serialized
  }
  return { name: 'Error', message: String(error), data: safeData(error) }
}

function safeData(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return undefined
  }
}
