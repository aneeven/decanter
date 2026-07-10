import { PermanentError, RetryAfterError } from '../core/errors.ts'
import { exponential, fixed, linear } from './backoff.ts'
import { decideFailure, resolveRetryPolicy } from './policy.ts'

describe('backoff factories', () => {
  it('exponential grows by factor and caps at maxMs (no jitter)', () => {
    const backoff = exponential({ baseMs: 100, factor: 2, maxMs: 500, jitter: 'none' })
    expect(backoff(1, null)).toBe(100)
    expect(backoff(2, null)).toBe(200)
    expect(backoff(3, null)).toBe(400)
    expect(backoff(4, null)).toBe(500)
    expect(backoff(10, null)).toBe(500)
  })

  it('full jitter stays within [0, raw]', () => {
    const low = exponential({ baseMs: 100, jitter: 'full', random: () => 0 })
    const high = exponential({ baseMs: 100, jitter: 'full', random: () => 0.999 })
    expect(low(1, null)).toBe(0)
    expect(high(1, null)).toBeLessThan(100)
  })

  it('equal jitter stays within [raw/2, raw]', () => {
    const low = exponential({ baseMs: 100, jitter: 'equal', random: () => 0 })
    const high = exponential({ baseMs: 100, jitter: 'equal', random: () => 0.999 })
    expect(low(1, null)).toBe(50)
    expect(high(1, null)).toBeLessThan(100)
    expect(high(1, null)).toBeGreaterThan(99)
  })

  it('fixed and linear behave as documented', () => {
    expect(fixed(250)(7, null)).toBe(250)
    const lin = linear({ baseMs: 100, stepMs: 50, maxMs: 220 })
    expect(lin(1, null)).toBe(100)
    expect(lin(2, null)).toBe(150)
    expect(lin(4, null)).toBe(220)
  })
})

describe('decideFailure', () => {
  const policy = resolveRetryPolicy({ maxAttempts: 3, backoff: fixed(100) })

  it('retries with backoff delay while attempts remain', () => {
    expect(decideFailure(policy, new Error('boom'), 1)).toEqual({ kind: 'retry', delayMs: 100 })
    expect(decideFailure(policy, new Error('boom'), 2)).toEqual({ kind: 'retry', delayMs: 100 })
  })

  it('exhausts at maxAttempts', () => {
    expect(decideFailure(policy, new Error('boom'), 3)).toEqual({
      kind: 'dead',
      reason: 'exhausted',
    })
  })

  it('PermanentError dies immediately, even on attempt 1', () => {
    expect(decideFailure(policy, new PermanentError('nope'), 1)).toEqual({
      kind: 'dead',
      reason: 'permanent',
    })
  })

  it('RetryAfterError overrides backoff but still respects maxAttempts', () => {
    expect(decideFailure(policy, new RetryAfterError(5000), 1)).toEqual({
      kind: 'retry',
      delayMs: 5000,
    })
    expect(decideFailure(policy, new RetryAfterError(5000), 3)).toEqual({
      kind: 'dead',
      reason: 'exhausted',
    })
  })

  it('retryIf=false fails permanently', () => {
    const picky = resolveRetryPolicy({ maxAttempts: 3, retryIf: () => false })
    expect(decideFailure(picky, new Error('boom'), 1)).toEqual({
      kind: 'dead',
      reason: 'permanent',
    })
  })

  it('default policy is a single attempt', () => {
    const single = resolveRetryPolicy()
    expect(decideFailure(single, new Error('boom'), 1)).toEqual({
      kind: 'dead',
      reason: 'exhausted',
    })
  })

  it('rejects non-positive maxAttempts', () => {
    expect(() => resolveRetryPolicy({ maxAttempts: 0 })).toThrow(RangeError)
  })
})
