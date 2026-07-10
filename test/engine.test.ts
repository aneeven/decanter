import { PermanentError, RetryAfterError } from '../src/core/errors.ts'
import { createRun } from '../src/core/run.ts'
import { fixed } from '../src/retry/backoff.ts'
import { memoryStore } from '../src/store/memory.ts'
import { createTestClock, settle } from './helpers/test-clock.ts'

import type { RunEvent } from '../src/types.ts'

const keys = (n: number, prefix = 'task'): Array<{ key: string; input: { n: number } }> =>
  Array.from({ length: n }, (_, i) => ({ key: `${prefix}-${i}`, input: { n: i } }))

describe('engine: queue + concurrency', () => {
  it('runs every task to completion and resolves with a summary', async () => {
    const clock = createTestClock()
    const seen: number[] = []
    const run = createRun<{ n: number }, number>({
      name: 'happy',
      clock,
      concurrency: 8,
      handleSignals: false,
      handler: async (input) => {
        seen.push(input.n)
        return input.n * 2
      },
    })
    await run.add(keys(100))
    const summary = await run.start()

    expect(summary).toMatchObject({ total: 100, succeeded: 100, failed: 0, aborted: false })
    expect(seen).toHaveLength(100)
    expect(run.getSnapshot().counts).toMatchObject({ succeeded: 100, pending: 0, running: 0 })
  })

  it('never exceeds the configured concurrency', async () => {
    const clock = createTestClock()
    let inFlight = 0
    let peak = 0
    const run = createRun({
      name: 'concurrency',
      clock,
      concurrency: 3,
      handleSignals: false,
      handler: async () => {
        inFlight += 1
        peak = Math.max(peak, inFlight)
        await settle()
        inFlight -= 1
      },
    })
    await run.add(keys(30))
    await run.start()
    expect(peak).toBe(3)
  })

  it('streams results in completion order and collect() maps them by key', async () => {
    const clock = createTestClock()
    const run = createRun<{ n: number }, number>({
      name: 'results',
      clock,
      concurrency: 2,
      handleSignals: false,
      handler: async ({ n }) => n + 1,
    })
    await run.add(keys(5))
    const [collected] = await Promise.all([run.collect(), run.start()])
    expect(collected.size).toBe(5)
    const r0 = collected.get('task-0')
    expect(r0).toMatchObject({ status: 'succeeded', value: 1, attempts: 1 })
  })

  it('deduplicates by key: re-adding skips existing tasks', async () => {
    const clock = createTestClock()
    const run = createRun({
      name: 'dedup',
      clock,
      handleSignals: false,
      handler: async () => 'ok',
    })
    expect(await run.add(keys(10))).toEqual({ added: 10, skipped: 0 })
    expect(await run.add(keys(15))).toEqual({ added: 5, skipped: 10 })
  })

  it('tasks added while running are picked up', async () => {
    const clock = createTestClock()
    let handled = 0
    const run = createRun({
      name: 'late-add',
      clock,
      concurrency: 1,
      handleSignals: false,
      handler: async () => {
        handled += 1
        if (handled === 1) await run.add([{ key: 'late', input: {} }])
      },
    })
    await run.add(keys(1))
    const summary = await run.start()
    expect(summary.succeeded).toBe(2)
  })

  it('completes immediately when started with zero tasks', async () => {
    const run = createRun({
      name: 'empty',
      clock: createTestClock(),
      handleSignals: false,
      handler: async () => 'ok',
    })
    const summary = await run.start()
    expect(summary).toMatchObject({ total: 0, succeeded: 0, failed: 0 })
  })

  it('rejects invalid config loudly', () => {
    const handler = async (): Promise<void> => {}
    expect(() => createRun({ name: '', handler })).toThrow(TypeError)
    expect(() => createRun({ name: 'x', handler, concurrency: 0 })).toThrow(RangeError)
    expect(() => createRun({ name: 'x', handler, timeoutMs: -1 })).toThrow(RangeError)
  })
})

describe('engine: retries', () => {
  it('retries with backoff and eventually succeeds', async () => {
    const clock = createTestClock()
    const attemptsByCall: number[] = []
    const run = createRun<{ n: number }, string>({
      name: 'flaky',
      clock,
      handleSignals: false,
      retry: { maxAttempts: 3, backoff: fixed(1000) },
      handler: async (_input, ctx) => {
        attemptsByCall.push(ctx.attempt)
        if (ctx.attempt < 3) throw new Error(`fail ${ctx.attempt}`)
        return 'finally'
      },
    })
    await run.add([{ key: 'only', input: { n: 0 } }])
    const startP = run.start()
    await settle()
    expect(run.getSnapshot().counts.scheduled).toBe(1)

    clock.advance(1000)
    await settle()
    clock.advance(1000)
    await settle()

    const summary = await startP
    expect(summary.succeeded).toBe(1)
    expect(attemptsByCall).toEqual([1, 2, 3])
  })

  it('a retry is not dispatched before its backoff elapses', async () => {
    const clock = createTestClock()
    let calls = 0
    const run = createRun({
      name: 'backoff-timing',
      clock,
      handleSignals: false,
      retry: { maxAttempts: 2, backoff: fixed(5000) },
      handler: async () => {
        calls += 1
        if (calls === 1) throw new Error('first')
        return 'ok'
      },
    })
    await run.add(keys(1))
    const startP = run.start()
    await settle()
    clock.advance(4999)
    await settle()
    expect(calls).toBe(1)
    clock.advance(1)
    await settle()
    expect(calls).toBe(2)
    await startP
  })

  it('exhausted tasks land in failed with the last error preserved', async () => {
    const clock = createTestClock()
    const run = createRun({
      name: 'doomed',
      clock,
      handleSignals: false,
      retry: { maxAttempts: 2, backoff: fixed(10) },
      handler: async (_input, ctx) => {
        throw new Error(`attempt ${ctx.attempt} failed`)
      },
    })
    await run.add(keys(1))
    const startP = run.start()
    await settle()
    clock.advance(10)
    await settle()
    const summary = await startP
    expect(summary.failed).toBe(1)
    const snapshot = run.getSnapshot()
    expect(snapshot.counts.failed).toBe(1)
    expect(snapshot.recentErrors[0]).toMatchObject({
      message: 'attempt 2 failed',
      terminal: true,
    })
  })

  it('PermanentError skips remaining retries', async () => {
    const clock = createTestClock()
    let calls = 0
    const run = createRun({
      name: 'permanent',
      clock,
      handleSignals: false,
      retry: { maxAttempts: 5, backoff: fixed(10) },
      handler: async () => {
        calls += 1
        throw new PermanentError('bad request')
      },
    })
    await run.add(keys(1))
    const summary = await run.start()
    expect(calls).toBe(1)
    expect(summary.failed).toBe(1)
  })

  it('RetryAfterError overrides the backoff delay', async () => {
    const clock = createTestClock()
    let calls = 0
    const run = createRun({
      name: 'retry-after',
      clock,
      handleSignals: false,
      retry: { maxAttempts: 2, backoff: fixed(10) },
      handler: async () => {
        calls += 1
        if (calls === 1) throw new RetryAfterError(60_000)
        return 'ok'
      },
    })
    await run.add(keys(1))
    const startP = run.start()
    await settle()
    clock.advance(59_999)
    await settle()
    expect(calls).toBe(1)
    clock.advance(1)
    await settle()
    const summary = await startP
    expect(summary.succeeded).toBe(1)
  })

  it('onRetry hook fires with attempt and delay', async () => {
    const clock = createTestClock()
    const hooks: Array<{ attempt: number; delayMs: number }> = []
    const run = createRun({
      name: 'hook',
      clock,
      handleSignals: false,
      retry: {
        maxAttempts: 2,
        backoff: fixed(42),
        onRetry: ({ attempt, delayMs }) => hooks.push({ attempt, delayMs }),
      },
      handler: async (_input, ctx) => {
        if (ctx.attempt === 1) throw new Error('once')
        return 'ok'
      },
    })
    await run.add(keys(1))
    const startP = run.start()
    await settle()
    clock.advance(42)
    await settle()
    await startP
    expect(hooks).toEqual([{ attempt: 1, delayMs: 42 }])
  })
})

describe('engine: rate limiting', () => {
  it('shapes dispatch to the configured min delay', async () => {
    const clock = createTestClock()
    const startedAt: number[] = []
    const run = createRun({
      name: 'shaped',
      clock,
      concurrency: 8,
      handleSignals: false,
      rate: { minDelayMs: 200 },
      handler: async () => 'ok',
    })
    run.subscribe((event: RunEvent) => {
      if (event.type === 'task:started') startedAt.push(event.at)
    })
    await run.add(keys(5))
    const startP = run.start()
    for (let i = 0; i < 12; i += 1) {
      clock.advance(100)
      await settle()
    }
    await startP
    expect(startedAt).toHaveLength(5)
    for (let i = 1; i < startedAt.length; i += 1) {
      expect(startedAt[i]! - startedAt[i - 1]!).toBeGreaterThanOrEqual(200)
    }
  })

  it('allows a burst then sustains the rate', async () => {
    const clock = createTestClock()
    const startedAt: number[] = []
    const run = createRun({
      name: 'burst',
      clock,
      concurrency: 8,
      handleSignals: false,
      rate: { perSecond: 1, burst: 3 },
      handler: async () => 'ok',
    })
    run.subscribe((event: RunEvent) => {
      if (event.type === 'task:started') startedAt.push(event.at)
    })
    await run.add(keys(5))
    const startP = run.start()
    await settle()
    // burst of 3 immediately
    expect(startedAt).toHaveLength(3)
    for (let i = 0; i < 30; i += 1) {
      clock.advance(100)
      await settle()
    }
    await startP
    expect(startedAt).toHaveLength(5)
    expect(startedAt[3]! - startedAt[2]!).toBeGreaterThanOrEqual(1000)
    expect(startedAt[4]! - startedAt[3]!).toBeGreaterThanOrEqual(1000)
  })

  it('retries pass through the same rate limiter as fresh dispatches', async () => {
    const clock = createTestClock()
    const startedAt: number[] = []
    let first = true
    const run = createRun({
      name: 'retry-shaped',
      clock,
      concurrency: 2,
      handleSignals: false,
      rate: { minDelayMs: 500 },
      retry: { maxAttempts: 2, backoff: fixed(1) },
      handler: async () => {
        if (first) {
          first = false
          throw new Error('flake')
        }
        return 'ok'
      },
    })
    run.subscribe((event: RunEvent) => {
      if (event.type === 'task:started') startedAt.push(event.at)
    })
    await run.add(keys(2))
    const startP = run.start()
    for (let i = 0; i < 20; i += 1) {
      clock.advance(250)
      await settle()
    }
    await startP
    // 3 dispatches total (2 fresh + 1 retry), all >= 500ms apart
    expect(startedAt).toHaveLength(3)
    for (let i = 1; i < startedAt.length; i += 1) {
      expect(startedAt[i]! - startedAt[i - 1]!).toBeGreaterThanOrEqual(500)
    }
  })
})

describe('engine: timeout', () => {
  it('a hung handler is timed out, retried, and the worker slot freed', async () => {
    const clock = createTestClock()
    let calls = 0
    const run = createRun({
      name: 'hung',
      clock,
      concurrency: 1,
      timeoutMs: 1000,
      handleSignals: false,
      retry: { maxAttempts: 2, backoff: fixed(10) },
      handler: (_input, ctx) => {
        calls += 1
        if (calls === 1) return new Promise(() => {}) // hangs forever, ignores signal
        expect(ctx.attempt).toBe(2)
        return Promise.resolve('ok')
      },
    })
    await run.add(keys(1))
    const startP = run.start()
    await settle()
    clock.advance(1000) // timeout fires
    await settle()
    clock.advance(10) // backoff
    await settle()
    const summary = await startP
    expect(summary.succeeded).toBe(1)
    expect(calls).toBe(2)
  })

  it('exposes an AbortSignal that fires on timeout', async () => {
    const clock = createTestClock()
    let signalFired = false
    const run = createRun({
      name: 'signal',
      clock,
      timeoutMs: 500,
      handleSignals: false,
      handler: (_input, ctx) =>
        new Promise((_resolve, reject) => {
          ctx.signal.addEventListener('abort', () => {
            signalFired = true
            reject(ctx.signal.reason)
          })
        }),
    })
    await run.add(keys(1))
    const startP = run.start()
    await settle()
    clock.advance(500)
    await settle()
    const summary = await startP
    expect(signalFired).toBe(true)
    expect(summary.failed).toBe(1)
  })
})

describe('engine: lifecycle', () => {
  it('pause stops dispatch, resume continues', async () => {
    const clock = createTestClock()
    let handled = 0
    const run = createRun({
      name: 'pausable',
      clock,
      concurrency: 1,
      handleSignals: false,
      handler: async () => {
        handled += 1
        if (handled === 2) run.pause()
      },
    })
    await run.add(keys(6))
    const startP = run.start()
    await settle()
    expect(handled).toBe(2)
    expect(run.getSnapshot().status).toBe('paused')
    run.resume()
    await settle()
    const summary = await startP
    expect(summary.succeeded).toBe(6)
  })

  it('abort reverts in-flight tasks to pending and resolves start with aborted=true', async () => {
    const clock = createTestClock()
    const run = createRun({
      name: 'abortable',
      clock,
      concurrency: 2,
      handleSignals: false,
      handler: (_input, ctx) =>
        new Promise((_resolve, reject) => {
          ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason))
        }),
    })
    await run.add(keys(5))
    const startP = run.start()
    await settle()
    expect(run.getSnapshot().counts.running).toBe(2)
    await run.abort('test abort')
    const summary = await startP
    expect(summary.aborted).toBe(true)
    const counts = run.getSnapshot().counts
    expect(counts.running).toBe(0)
    expect(counts.pending).toBe(5) // 3 never started + 2 reverted
    expect(counts.failed).toBe(0)
  })

  it('an aborted attempt does not consume an attempt', async () => {
    const clock = createTestClock()
    const store = memoryStore()
    const run = createRun({
      name: 'abort-attempts',
      clock,
      store,
      concurrency: 1,
      handleSignals: false,
      handler: (_input, ctx) =>
        new Promise((_resolve, reject) => {
          ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason))
        }),
    })
    await run.add(keys(1))
    const startP = run.start()
    await settle()
    await run.abort()
    await startP
    expect(store.getTask(run.id, 'task-0')).toMatchObject({ status: 'pending', attempts: 0 })
  })

  it('start() twice throws', async () => {
    const run = createRun({
      name: 'double',
      clock: createTestClock(),
      handleSignals: false,
      handler: async () => 'ok',
    })
    await run.start()
    expect(() => run.start()).toThrow('already started')
  })

  it('add() after completion rejects', async () => {
    const run = createRun({
      name: 'closed',
      clock: createTestClock(),
      handleSignals: false,
      handler: async () => 'ok',
    })
    await run.start()
    await expect(run.add(keys(1))).rejects.toThrow('finished')
  })
})

describe('engine: resume from an existing store', () => {
  it('skips completed work and recovers orphaned running tasks', async () => {
    const clock = createTestClock()
    const store = memoryStore()

    // First run: 3 of 5 succeed, then the "process" stops mid-flight.
    let succeedFirst = 3
    const first = createRun({
      name: 'resumable',
      clock,
      store,
      concurrency: 1,
      handleSignals: false,
      handler: async () => {
        succeedFirst -= 1
        if (succeedFirst < 0) return new Promise(() => {}) // simulates a hang/crash
        return 'ok'
      },
    })
    await first.add(keys(5))
    void first.start()
    await settle()
    // 3 succeeded, task-3 stuck running — simulate crash by walking away.
    expect(store.counts(first.id)).toMatchObject({ succeeded: 3, running: 1, pending: 1 })

    // Second run against the same store: same adds are deduped, the orphaned
    // running task is recovered, and only unfinished work runs.
    const executed: string[] = []
    const second = createRun({
      name: 'resumable',
      clock,
      store,
      handleSignals: false,
      handler: async (_input, ctx) => {
        executed.push(ctx.key)
        return 'ok'
      },
    })
    const addResult = await second.add(keys(5))
    expect(addResult).toEqual({ added: 0, skipped: 5 })
    const summary = await second.start()
    expect(summary.succeeded).toBe(5)
    expect(executed.sort()).toEqual(['task-3', 'task-4'])
  })

  it('retryFailed resurrects dead tasks on reopen', async () => {
    const clock = createTestClock()
    const store = memoryStore()
    const first = createRun({
      name: 'dead-letter',
      clock,
      store,
      handleSignals: false,
      handler: async () => {
        throw new PermanentError('down')
      },
    })
    await first.add(keys(2))
    const s1 = await first.start()
    expect(s1.failed).toBe(2)

    const second = createRun({
      name: 'dead-letter',
      clock,
      store,
      retryFailed: true,
      handleSignals: false,
      handler: async () => 'ok',
    })
    const s2 = await second.start()
    expect(s2.succeeded).toBe(2)
    expect(s2.failed).toBe(0)
  })
})

describe('engine: events', () => {
  it('emits a seq-ordered event stream a UI can replay', async () => {
    const clock = createTestClock()
    const events: RunEvent[] = []
    const run = createRun({
      name: 'observable',
      clock,
      handleSignals: false,
      retry: { maxAttempts: 2, backoff: fixed(5) },
      handler: async (_input, ctx) => {
        ctx.logger.info('working')
        if (ctx.key === 'task-1' && ctx.attempt === 1) throw new Error('flake')
        return 'ok'
      },
    })
    run.subscribe((event) => events.push(event))
    await run.add(keys(3))
    const startP = run.start()
    await settle()
    clock.advance(5)
    await settle()
    await startP

    const seqs = events.map((e) => e.seq)
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b))
    const types = events.map((e) => e.type)
    expect(types).toContain('task:added')
    expect(types).toContain('run:started')
    expect(types).toContain('task:started')
    expect(types).toContain('task:log')
    expect(types).toContain('task:retry-scheduled')
    expect(types).toContain('task:succeeded')
    expect(types).toContain('run:completed')
    expect(types.filter((t) => t === 'task:succeeded')).toHaveLength(3)
  })
})
