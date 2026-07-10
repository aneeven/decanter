import type { ThroughputSnapshot } from '../types.ts'

/**
 * Pure throughput/ETA reducers. State is a ring of per-second completion
 * buckets; every function returns a new state object, so this is trivially
 * unit-testable and reusable verbatim by a future web UI backend.
 */

export const BUCKET_COUNT = 60
export const WINDOW_SEC = 30

export type MetricsState = {
  /** Second index (floor(ms/1000)) of the newest bucket. */
  endSec: number
  /** Per-second completion counts, oldest first; length BUCKET_COUNT. */
  buckets: readonly number[]
}

export function initialMetrics(nowMs: number): MetricsState {
  return { endSec: Math.floor(nowMs / 1000), buckets: new Array<number>(BUCKET_COUNT).fill(0) }
}

/** Slide the ring forward so the newest bucket covers nowMs. */
export function advanceTo(state: MetricsState, nowMs: number): MetricsState {
  const nowSec = Math.floor(nowMs / 1000)
  if (nowSec <= state.endSec) return state
  const shift = Math.min(BUCKET_COUNT, nowSec - state.endSec)
  const buckets = [...state.buckets.slice(shift), ...new Array<number>(shift).fill(0)]
  return { endSec: nowSec, buckets }
}

export function recordCompletion(state: MetricsState, atMs: number, count = 1): MetricsState {
  const advanced = advanceTo(state, atMs)
  const atSec = Math.floor(atMs / 1000)
  const index = advanced.buckets.length - 1 - Math.max(0, advanced.endSec - atSec)
  if (index < 0) return advanced // too old for the window
  const buckets = [...advanced.buckets]
  buckets[index] = (buckets[index] ?? 0) + count
  return { endSec: advanced.endSec, buckets }
}

export function throughput(
  state: MetricsState,
  nowMs: number,
  elapsedMs: number,
): ThroughputSnapshot {
  const current = advanceTo(state, nowMs)
  const windowSec = Math.max(1, Math.min(WINDOW_SEC, Math.ceil(elapsedMs / 1000)))
  const window = current.buckets.slice(-windowSec)
  const completed = window.reduce((sum, n) => sum + n, 0)
  return {
    perSecond: completed / windowSec,
    windowSec,
    buckets: [...current.buckets],
  }
}

export function etaMs(remaining: number, perSecond: number): number | undefined {
  if (remaining <= 0 || perSecond <= 0) return undefined
  return Math.round((remaining / perSecond) * 1000)
}
