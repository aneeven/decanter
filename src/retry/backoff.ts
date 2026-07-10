import type { BackoffFn } from '../types.ts'

/**
 * Pure backoff factories. Jitter uses Math.random by default but accepts an
 * injectable random source for deterministic tests.
 */

export type Jitter = 'none' | 'full' | 'equal'

export type ExponentialOptions = {
  baseMs?: number
  factor?: number
  maxMs?: number
  jitter?: Jitter
  random?: () => number
}

export function exponential(options: ExponentialOptions = {}): BackoffFn {
  const {
    baseMs = 1_000,
    factor = 2,
    maxMs = 30_000,
    jitter = 'full',
    random = Math.random,
  } = options
  return (attempt) => {
    const raw = Math.min(maxMs, baseMs * factor ** (attempt - 1))
    if (jitter === 'none') return raw
    if (jitter === 'equal') return raw / 2 + random() * (raw / 2)
    return random() * raw
  }
}

export function fixed(ms: number): BackoffFn {
  return () => ms
}

export type LinearOptions = { baseMs: number; stepMs: number; maxMs?: number }

export function linear({ baseMs, stepMs, maxMs = Infinity }: LinearOptions): BackoffFn {
  return (attempt) => Math.min(maxMs, baseMs + stepMs * (attempt - 1))
}
