import type { Clock } from '../../src/core/clock.ts'

/**
 * Deterministic clock: time only moves when advance() is called, firing due
 * timers in chronological order (including timers armed by earlier firings).
 */

export type TestClock = Clock & {
  advance: (ms: number) => void
  pendingTimers: () => number
}

export function createTestClock(start = 0): TestClock {
  let now = start
  let nextId = 1
  const timers = new Map<number, { at: number; fn: () => void }>()

  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = nextId
      nextId += 1
      timers.set(id, { at: now + Math.max(0, ms), fn })
      return () => timers.delete(id)
    },
    advance(ms) {
      const until = now + ms
      for (;;) {
        let dueId: number | null = null
        let dueAt = Infinity
        for (const [id, timer] of timers) {
          if (timer.at <= until && timer.at < dueAt) {
            dueAt = timer.at
            dueId = id
          }
        }
        if (dueId === null) break
        const timer = timers.get(dueId)!
        timers.delete(dueId)
        now = Math.max(now, timer.at)
        timer.fn()
      }
      now = until
    },
    pendingTimers: () => timers.size,
  }
}

/** Flush all pending microtasks (handler settlements) without moving time. */
export const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
