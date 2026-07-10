/**
 * All timing in the engine flows through this interface so tests can inject a
 * deterministic clock — no fake-timer framework magic required.
 */

export type CancelTimer = () => void

export type Clock = {
  now: () => number
  setTimeout: (fn: () => void, ms: number) => CancelTimer
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const handle = setTimeout(fn, ms)
    return () => clearTimeout(handle)
  },
}
