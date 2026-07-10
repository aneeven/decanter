import { nextAction } from './scheduler.ts'

import type { Limiter } from '../limit/types.ts'
import type { SchedulerView } from './scheduler.ts'

const view = (overrides: Partial<SchedulerView>): SchedulerView => ({
  runStatus: 'running',
  freeWorkers: 4,
  dispatchableNow: true,
  nextScheduledAt: null,
  inFlight: 0,
  limiters: [],
  ...overrides,
})

const allowing: Limiter = { reserve: () => ({ ok: true, commit: () => {} }) }
const denyingUntil = (retryAtMs: number): Limiter => ({ reserve: () => ({ ok: false, retryAtMs }) })

describe('nextAction', () => {
  it('dispatches when a worker is free and work is due', () => {
    expect(nextAction(view({}), 0).type).toBe('dispatch')
  })

  it('is idle when the run is not running', () => {
    for (const runStatus of ['idle', 'paused', 'aborted', 'completed'] as const) {
      expect(nextAction(view({ runStatus }), 0).type).toBe('idle')
    }
  })

  it('drains when draining and nothing is in flight', () => {
    expect(nextAction(view({ runStatus: 'draining', inFlight: 0 }), 0).type).toBe('drained')
    expect(nextAction(view({ runStatus: 'draining', inFlight: 2 }), 0).type).toBe('idle')
  })

  it('is idle when all workers are busy but work remains', () => {
    expect(nextAction(view({ freeWorkers: 0, inFlight: 4 }), 0).type).toBe('idle')
  })

  it('reports drained when nothing is queued, scheduled, or in flight', () => {
    expect(
      nextAction(view({ dispatchableNow: false, nextScheduledAt: null, inFlight: 0 }), 0).type,
    ).toBe('drained')
  })

  it('is idle (not drained) while tasks are still in flight', () => {
    expect(nextAction(view({ dispatchableNow: false, freeWorkers: 3, inFlight: 1 }), 0).type).toBe(
      'idle',
    )
  })

  it('waits for the earliest scheduled retry when nothing is due now', () => {
    const action = nextAction(view({ dispatchableNow: false, nextScheduledAt: 500 }), 0)
    expect(action).toEqual({ type: 'wait', untilMs: 500, reason: 'scheduled' })
  })

  it('waits on the limiter and commits nothing when any limiter denies', () => {
    let committed = 0
    const counting: Limiter = {
      reserve: () => ({
        ok: true,
        commit: () => {
          committed += 1
        },
      }),
    }
    const action = nextAction(view({ limiters: [counting, denyingUntil(750)] }), 0)
    expect(action).toEqual({ type: 'wait', untilMs: 750, reason: 'limiter' })
    expect(committed).toBe(0)
  })

  it('waits for the latest of multiple denying limiters', () => {
    const action = nextAction(view({ limiters: [denyingUntil(300), denyingUntil(900)] }), 0)
    expect(action).toEqual({ type: 'wait', untilMs: 900, reason: 'limiter' })
  })

  it('commits every limiter exactly once on dispatch', () => {
    let commits = 0
    const counting: Limiter = {
      reserve: () => ({
        ok: true,
        commit: () => {
          commits += 1
        },
      }),
    }
    const action = nextAction(view({ limiters: [counting, allowing, counting] }), 0)
    expect(action.type).toBe('dispatch')
    if (action.type === 'dispatch') action.commit()
    expect(commits).toBe(2)
  })
})
