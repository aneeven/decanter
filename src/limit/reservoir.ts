import type { Limiter } from './types.ts'

/**
 * Finite dispatch quota, optionally refreshing on a fixed period.
 * When empty and non-refreshing, reserve reports an effectively
 * infinite retry time — the run parks until quota is granted externally.
 */

export type ReservoirOptions = {
  size: number
  refresh?: { everyMs: number; amount?: number }
}

export const RESERVOIR_EXHAUSTED = Number.MAX_SAFE_INTEGER

export function createReservoir(options: ReservoirOptions): Limiter & {
  remaining: () => number
  grant: (amount: number) => void
} {
  const { size, refresh } = options
  if (!(size >= 0)) throw new RangeError(`reservoir size must be >= 0, got ${size}`)
  if (refresh !== undefined && !(refresh.everyMs > 0)) {
    throw new RangeError(`reservoir refresh.everyMs must be > 0, got ${refresh.everyMs}`)
  }

  let remaining = size
  let lastRefreshAt: number | null = null
  let wake: (() => void) | null = null

  const applyRefresh = (now: number): void => {
    if (refresh === undefined) return
    if (lastRefreshAt === null) {
      lastRefreshAt = now
      return
    }
    const periods = Math.floor((now - lastRefreshAt) / refresh.everyMs)
    if (periods > 0) {
      remaining = Math.min(size, remaining + periods * (refresh.amount ?? size))
      lastRefreshAt += periods * refresh.everyMs
    }
  }

  return {
    reserve(now) {
      applyRefresh(now)
      if (remaining >= 1) {
        return {
          ok: true,
          commit: () => {
            remaining -= 1
          },
        }
      }
      if (refresh === undefined) return { ok: false, retryAtMs: RESERVOIR_EXHAUSTED }
      return { ok: false, retryAtMs: (lastRefreshAt ?? now) + refresh.everyMs }
    },
    describe: () => `reservoir ${remaining}/${size}`,
    onWake(cb) {
      wake = cb
    },
    remaining: () => remaining,
    grant(amount) {
      remaining += amount
      // A parked run has no completion or timer to re-evaluate limiters, so
      // nudge the scheduler now that quota is available.
      wake?.()
    },
  }
}
