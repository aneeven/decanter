import { createReservoir } from './reservoir.ts'
import { createTokenBucket } from './token-bucket.ts'

import type { RateOptions } from '../types.ts'
import type { Limiter } from './types.ts'

/**
 * Expand the RateOptions sugar into composed limiters. Power users pass
 * Limiter[] directly and bypass all of this.
 */

export type ResolvedLimiters = {
  limiters: readonly Limiter[]
  description?: string
}

/** Join limiter descriptions into a dashboard label, omitting it when empty. */
function describeLimiters(limiters: readonly Limiter[]): ResolvedLimiters {
  const description = limiters
    .map((limiter) => limiter.describe?.())
    .filter((d): d is string => d !== undefined)
    .join(' · ')
  return description === '' ? { limiters } : { limiters, description }
}

export function resolveLimiters(rate: RateOptions | Limiter[] | undefined): ResolvedLimiters {
  if (rate === undefined) return { limiters: [] }
  if (Array.isArray(rate)) return describeLimiters(rate)

  const limiters: Limiter[] = []
  if (rate.perSecond !== undefined) {
    if (!(rate.perSecond > 0)) {
      throw new RangeError(`rate.perSecond must be > 0, got ${rate.perSecond}`)
    }
    limiters.push(
      createTokenBucket({
        capacity: rate.burst ?? Math.max(1, rate.perSecond),
        refillPerSecond: rate.perSecond,
        description: `${rate.perSecond}/s`,
      }),
    )
  }
  if (rate.minDelayMs !== undefined) {
    if (!(rate.minDelayMs > 0)) {
      throw new RangeError(`rate.minDelayMs must be > 0, got ${rate.minDelayMs}`)
    }
    limiters.push(
      createTokenBucket({
        capacity: 1,
        refillPerSecond: 1000 / rate.minDelayMs,
        description: `min ${rate.minDelayMs}ms`,
      }),
    )
  }
  if (rate.reservoir !== undefined) {
    const reservoirOptions =
      rate.reservoir.refresh === undefined
        ? { size: rate.reservoir.size }
        : { size: rate.reservoir.size, refresh: rate.reservoir.refresh }
    limiters.push(createReservoir(reservoirOptions))
  }

  return describeLimiters(limiters)
}
