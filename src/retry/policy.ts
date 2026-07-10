import { PermanentError, RetryAfterError } from '../core/errors.ts'
import { exponential } from './backoff.ts'

import type { BackoffFn, RetryOptions } from '../types.ts'

export type ResolvedRetryPolicy = {
  maxAttempts: number
  backoff: BackoffFn
  retryIf: (error: unknown, attempt: number) => boolean
  onRetry?: RetryOptions['onRetry']
}

export function resolveRetryPolicy(options: RetryOptions = {}): ResolvedRetryPolicy {
  const maxAttempts = options.maxAttempts ?? 1
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new RangeError(`retry.maxAttempts must be a positive integer, got ${maxAttempts}`)
  }
  const policy: ResolvedRetryPolicy = {
    maxAttempts,
    backoff: options.backoff ?? exponential(),
    retryIf: options.retryIf ?? (() => true),
  }
  if (options.onRetry) policy.onRetry = options.onRetry
  return policy
}

export type FailureDecision =
  { kind: 'retry'; delayMs: number } | { kind: 'dead'; reason: 'exhausted' | 'permanent' }

/**
 * One pure function decides every failure. Precedence: PermanentError beats
 * everything; RetryAfterError overrides backoff but still consumes an attempt
 * and respects maxAttempts; then retryIf; then attempts remaining.
 */
export function decideFailure(
  policy: ResolvedRetryPolicy,
  error: unknown,
  attempt: number,
): FailureDecision {
  if (error instanceof PermanentError) return { kind: 'dead', reason: 'permanent' }
  if (attempt >= policy.maxAttempts) return { kind: 'dead', reason: 'exhausted' }
  if (error instanceof RetryAfterError) {
    return { kind: 'retry', delayMs: Math.max(0, error.retryAfterMs) }
  }
  if (!policy.retryIf(error, attempt)) return { kind: 'dead', reason: 'permanent' }
  return { kind: 'retry', delayMs: Math.max(0, policy.backoff(attempt, error)) }
}
