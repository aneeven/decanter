import {
  advanceTo,
  BUCKET_COUNT,
  etaMs,
  initialMetrics,
  recordCompletion,
  throughput,
} from './metrics.ts'

describe('metrics reducer', () => {
  it('records completions into per-second buckets', () => {
    let state = initialMetrics(0)
    state = recordCompletion(state, 100)
    state = recordCompletion(state, 900)
    state = recordCompletion(state, 1500)
    const tp = throughput(state, 1500, 1500)
    expect(tp.buckets.slice(-2)).toEqual([2, 1])
  })

  it('slides the window forward and zero-fills gaps', () => {
    let state = initialMetrics(0)
    state = recordCompletion(state, 0)
    state = advanceTo(state, 5000)
    expect(state.buckets.slice(-6)).toEqual([1, 0, 0, 0, 0, 0])
    expect(state.buckets).toHaveLength(BUCKET_COUNT)
  })

  it('survives a jump far beyond the ring size', () => {
    let state = initialMetrics(0)
    state = recordCompletion(state, 0)
    state = advanceTo(state, 10 * 60 * 1000)
    expect(state.buckets.every((n) => n === 0)).toBe(true)
    expect(state.buckets).toHaveLength(BUCKET_COUNT)
  })

  it('does not mutate prior states', () => {
    const zero = initialMetrics(0)
    const one = recordCompletion(zero, 0)
    expect(zero.buckets.every((n) => n === 0)).toBe(true)
    expect(one.buckets.at(-1)).toBe(1)
  })

  it('computes perSecond over an early partial window', () => {
    let state = initialMetrics(0)
    for (const at of [200, 400, 1200, 1400]) state = recordCompletion(state, at)
    // 4 completions in ~2s of elapsed time
    const tp = throughput(state, 1900, 1900)
    expect(tp.windowSec).toBe(2)
    expect(tp.perSecond).toBe(2)
  })

  it('caps the window at 30s', () => {
    let state = initialMetrics(0)
    state = advanceTo(state, 120_000)
    const tp = throughput(state, 120_000, 120_000)
    expect(tp.windowSec).toBe(30)
  })

  it('etaMs is undefined at zero throughput or zero remaining', () => {
    expect(etaMs(10, 0)).toBeUndefined()
    expect(etaMs(0, 5)).toBeUndefined()
    expect(etaMs(10, 5)).toBe(2000)
  })
})

describe('snapshot integration', () => {
  it('exposes throughput and ETA on the run snapshot', async () => {
    const { createRun } = await import('../core/run.ts')
    const { createTestClock, settle } = await import('../../test/helpers/test-clock.ts')
    const clock = createTestClock()
    const run = createRun({
      name: 'metrics',
      clock,
      concurrency: 1,
      handleSignals: false,
      rate: { minDelayMs: 500 }, // ~2/s
      handler: async () => 'ok',
    })
    await run.add(Array.from({ length: 10 }, (_, i) => ({ key: `k${i}`, input: i })))
    const startP = run.start()
    for (let i = 0; i < 8; i += 1) {
      clock.advance(500)
      await settle()
    }
    const snapshot = run.getSnapshot()
    expect(snapshot.counts.succeeded).toBeGreaterThanOrEqual(8)
    expect(snapshot.throughput.perSecond).toBeGreaterThan(0)
    expect(snapshot.etaMs).toBeGreaterThan(0)
    for (let i = 0; i < 4; i += 1) {
      clock.advance(500)
      await settle()
    }
    await startP
    expect(run.getSnapshot().etaMs).toBeUndefined()
  })
})
