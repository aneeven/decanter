import { createReservoir, RESERVOIR_EXHAUSTED } from './reservoir.ts'
import { createTokenBucket } from './token-bucket.ts'

const take = (
  limiter: { reserve: (now: number) => { ok: boolean; commit?: () => void } },
  now: number,
): boolean => {
  const r = limiter.reserve(now)
  if (r.ok && r.commit) r.commit()
  return r.ok
}

describe('createTokenBucket', () => {
  it('allows an initial burst up to capacity, then denies', () => {
    const bucket = createTokenBucket({ capacity: 3, refillPerSecond: 1 })
    expect(take(bucket, 0)).toBe(true)
    expect(take(bucket, 0)).toBe(true)
    expect(take(bucket, 0)).toBe(true)
    expect(take(bucket, 0)).toBe(false)
  })

  it('refills lazily from elapsed time', () => {
    const bucket = createTokenBucket({ capacity: 1, refillPerSecond: 2 }) // one token per 500ms
    expect(take(bucket, 0)).toBe(true)
    expect(take(bucket, 100)).toBe(false)
    expect(take(bucket, 500)).toBe(true)
    expect(take(bucket, 600)).toBe(false)
  })

  it('reports an accurate retryAtMs when denying', () => {
    const bucket = createTokenBucket({ capacity: 1, refillPerSecond: 2 })
    take(bucket, 0)
    const denied = bucket.reserve(100)
    expect(denied.ok).toBe(false)
    if (!denied.ok) {
      expect(denied.retryAtMs).toBeGreaterThanOrEqual(500)
      expect(denied.retryAtMs).toBeLessThanOrEqual(510)
    }
  })

  it('never exceeds capacity after a long idle period', () => {
    const bucket = createTokenBucket({ capacity: 2, refillPerSecond: 10 })
    expect(take(bucket, 60_000)).toBe(true)
    expect(take(bucket, 60_000)).toBe(true)
    expect(take(bucket, 60_000)).toBe(false)
  })

  it('reserve without commit consumes nothing', () => {
    const bucket = createTokenBucket({ capacity: 1, refillPerSecond: 1 })
    expect(bucket.reserve(0).ok).toBe(true)
    expect(bucket.reserve(0).ok).toBe(true) // still available — nothing committed
    expect(take(bucket, 0)).toBe(true)
    expect(take(bucket, 0)).toBe(false)
  })
})

describe('createReservoir', () => {
  it('exhausts a finite quota', () => {
    const reservoir = createReservoir({ size: 2 })
    expect(take(reservoir, 0)).toBe(true)
    expect(take(reservoir, 0)).toBe(true)
    const denied = reservoir.reserve(0)
    expect(denied.ok).toBe(false)
    if (!denied.ok) expect(denied.retryAtMs).toBe(RESERVOIR_EXHAUSTED)
  })

  it('refreshes on the configured period', () => {
    const reservoir = createReservoir({ size: 2, refresh: { everyMs: 1000 } })
    take(reservoir, 0) // primes lastRefreshAt
    take(reservoir, 0)
    expect(take(reservoir, 500)).toBe(false)
    expect(take(reservoir, 1000)).toBe(true)
  })

  it('can be topped up manually with grant()', () => {
    const reservoir = createReservoir({ size: 1 })
    take(reservoir, 0)
    expect(take(reservoir, 0)).toBe(false)
    reservoir.grant(1)
    expect(take(reservoir, 0)).toBe(true)
  })
})
