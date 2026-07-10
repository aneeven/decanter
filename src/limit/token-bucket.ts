import type { Limiter } from './types.ts'

/**
 * Lazy token bucket: tokens refill as a function of elapsed time, no interval
 * timers. capacity=1 with refillPerSecond=1000/minDelayMs doubles as a
 * min-delay limiter.
 */

export type TokenBucketOptions = {
  capacity: number
  refillPerSecond: number
  description?: string
}

export function createTokenBucket(options: TokenBucketOptions): Limiter {
  const { capacity, refillPerSecond } = options
  if (!(capacity >= 1)) throw new RangeError(`token bucket capacity must be >= 1, got ${capacity}`)
  if (!(refillPerSecond > 0)) {
    throw new RangeError(`token bucket refillPerSecond must be > 0, got ${refillPerSecond}`)
  }

  let tokens = capacity
  let lastRefillAt: number | null = null

  const refill = (now: number): void => {
    if (lastRefillAt === null) {
      lastRefillAt = now
      return
    }
    const elapsed = Math.max(0, now - lastRefillAt)
    tokens = Math.min(capacity, tokens + (elapsed / 1000) * refillPerSecond)
    lastRefillAt = now
  }

  return {
    reserve(now) {
      refill(now)
      if (tokens >= 1) {
        return {
          ok: true,
          commit: () => {
            tokens -= 1
          },
        }
      }
      const deficitMs = ((1 - tokens) / refillPerSecond) * 1000
      return { ok: false, retryAtMs: now + Math.ceil(deficitMs) }
    },
    describe: () => options.description ?? `${refillPerSecond}/s`,
  }
}
