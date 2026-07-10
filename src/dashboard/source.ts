import type { RunEvent, RunSnapshot } from '../types.ts'

/**
 * The minimal surface the dashboard consumes. A live Run satisfies it
 * directly; `decanter tail` satisfies it with a store-polling adapter — the
 * forcing function that keeps the UI decoupled from the engine.
 */
export type DashboardSource = {
  subscribe: (listener: (event: RunEvent) => void) => () => void
  getSnapshot: () => RunSnapshot
  pause?: () => void
  resume?: () => void
  abort?: (reason?: string) => Promise<void>
}

export type ThrottledSource = {
  subscribe: (onChange: () => void) => () => void
  getSnapshot: () => RunSnapshot
  dispose: () => void
}

/**
 * Rate-limit snapshot notifications (~12.5 fps) so event bursts don't melt
 * the React reconciler. Leading + trailing flush.
 */
export function createThrottledSource(source: DashboardSource, intervalMs = 80): ThrottledSource {
  let cached = source.getSnapshot()
  let dirty = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const listeners = new Set<() => void>()

  const flush = (): void => {
    if (!dirty) return
    dirty = false
    cached = source.getSnapshot()
    for (const listener of listeners) listener()
  }

  const unsubscribe = source.subscribe(() => {
    dirty = true
    if (timer !== null) return
    flush() // leading edge — first event renders immediately
    timer = setTimeout(() => {
      timer = null
      flush() // trailing edge — catch everything since
    }, intervalMs)
  })

  return {
    subscribe(onChange) {
      listeners.add(onChange)
      return () => listeners.delete(onChange)
    },
    getSnapshot: () => cached,
    dispose() {
      unsubscribe()
      if (timer !== null) clearTimeout(timer)
      timer = null
    },
  }
}
