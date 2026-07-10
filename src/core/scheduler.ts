import type { Limiter } from '../limit/types.ts'
import type { RunStatus } from '../types.ts'

/**
 * The pure heart of dispatch: given a view of the world and the time, decide
 * the single next action. The impure shell (run.ts) executes actions and arms
 * exactly one timer. Limiter.reserve without commit does not mutate, so this
 * function is referentially transparent per tick.
 */

export type SchedulerView = {
  runStatus: RunStatus
  freeWorkers: number
  /** A pending task or a due scheduled retry exists right now. */
  dispatchableNow: boolean
  /** Earliest future retry time, if any tasks are scheduled. */
  nextScheduledAt: number | null
  inFlight: number
  limiters: readonly Limiter[]
}

export type SchedulerAction =
  | { type: 'dispatch'; commit: () => void }
  | { type: 'wait'; untilMs: number; reason: 'limiter' | 'scheduled' }
  | { type: 'idle' }
  | { type: 'drained' }

export function nextAction(view: SchedulerView, now: number): SchedulerAction {
  if (view.runStatus === 'draining') {
    return view.inFlight === 0 ? { type: 'drained' } : { type: 'idle' }
  }
  if (view.runStatus !== 'running') return { type: 'idle' }

  if (view.freeWorkers > 0 && view.dispatchableNow) {
    const reservations = view.limiters.map((limiter) => limiter.reserve(now))
    if (reservations.every((r) => r.ok)) {
      return {
        type: 'dispatch',
        commit: () => {
          for (const r of reservations) if (r.ok) r.commit()
        },
      }
    }
    const retryAt = Math.max(...reservations.filter((r) => !r.ok).map((r) => r.retryAtMs))
    return { type: 'wait', untilMs: retryAt, reason: 'limiter' }
  }

  if (!view.dispatchableNow && view.nextScheduledAt === null && view.inFlight === 0) {
    return { type: 'drained' }
  }

  if (view.nextScheduledAt !== null && view.freeWorkers > 0) {
    return { type: 'wait', untilMs: view.nextScheduledAt, reason: 'scheduled' }
  }

  // Work exists but every worker is busy — completions re-tick.
  return { type: 'idle' }
}
