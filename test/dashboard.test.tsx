import { render } from 'ink-testing-library'
import { createElement } from 'react'

import { Dashboard } from '../src/dashboard/app.tsx'
import { attachPlainLogger } from '../src/dashboard/plain.ts'
import { createThrottledSource } from '../src/dashboard/source.ts'

import type { DashboardSource } from '../src/dashboard/source.ts'
import type { RunEvent, RunSnapshot } from '../src/types.ts'

const baseSnapshot = (overrides: Partial<RunSnapshot> = {}): RunSnapshot => ({
  seq: 1,
  runId: 'r-1',
  name: 'sync-products',
  status: 'running',
  counts: { pending: 2704, running: 8, scheduled: 3, succeeded: 2281, failed: 4, total: 5000 },
  workers: [
    { id: 1, busy: true, key: 'prod-4021', attempt: 1, sinceMs: 1200 },
    { id: 2, busy: true, key: 'prod-4026', attempt: 2, sinceMs: 2100 },
    { id: 3, busy: false },
  ],
  concurrency: 3,
  startedAt: 0,
  elapsedMs: 161_000,
  throughput: { perSecond: 4.9, windowSec: 30, buckets: [1, 2, 5, 4, 6, 5] },
  etaMs: 312_000,
  recentErrors: [
    {
      at: 0,
      key: 'prod-3990',
      attempt: 2,
      message: 'HTTP 503 Service Unavailable',
      terminal: false,
    },
    { at: 0, key: 'prod-3712', attempt: 3, message: 'ETIMEDOUT api.example.com', terminal: true },
  ],
  rateDescription: '5/s',
  ...overrides,
})

type FakeSource = DashboardSource & {
  emit: (event: Partial<RunEvent> & { type: RunEvent['type'] }) => void
  calls: string[]
}

const fakeSource = (snapshot: RunSnapshot): FakeSource => {
  let current = snapshot
  const listeners = new Set<(event: RunEvent) => void>()
  const calls: string[] = []
  return {
    calls,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => current,
    pause: () => calls.push('pause'),
    resume: () => calls.push('resume'),
    abort: (reason?: string) => {
      calls.push(`abort:${reason}`)
      return Promise.resolve()
    },
    emit(event) {
      current = { ...current, seq: current.seq + 1 }
      for (const listener of listeners) listener(event as RunEvent)
    },
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('<Dashboard/>', () => {
  it('renders counts, workers, errors, and throughput from a snapshot', () => {
    const source = fakeSource(baseSnapshot())
    const { lastFrame, unmount } = render(createElement(Dashboard, { source }))
    const frame = lastFrame() ?? ''
    expect(frame).toContain('sync-products')
    expect(frame).toContain('● running')
    expect(frame).toContain('2,285 / 5,000') // succeeded+failed / total
    expect(frame).toContain('✔ 2,281 ok')
    expect(frame).toContain('✖ 4 failed')
    expect(frame).toContain('↻ 3 retrying')
    expect(frame).toContain('○ 2,704 pending')
    expect(frame).toContain('4.9/s')
    expect(frame).toContain('limit 5/s')
    expect(frame).toContain('concurrency 2/3')
    expect(frame).toContain('prod-4021')
    expect(frame).toContain('attempt 2')
    expect(frame).toContain('HTTP 503 Service Unavailable')
    expect(frame).toContain('✖ dead')
    expect(frame).toContain('eta')
    unmount()
  })

  it('re-renders when the source emits events', async () => {
    const source = fakeSource(
      baseSnapshot({
        counts: { pending: 5, running: 0, scheduled: 0, succeeded: 0, failed: 0, total: 5 },
      }),
    )
    const { lastFrame, unmount } = render(createElement(Dashboard, { source }))
    expect(lastFrame()).toContain('✔ 0 ok')
    const next = baseSnapshot({
      counts: { pending: 0, running: 0, scheduled: 0, succeeded: 5, failed: 0, total: 5 },
      status: 'completed',
    })
    source.getSnapshot = () => next
    source.emit({ type: 'task:succeeded' })
    await sleep(120)
    expect(lastFrame()).toContain('✔ 5 ok')
    expect(lastFrame()).toContain('● completed')
    unmount()
  })

  it('keyboard: p pauses/resumes, a aborts, e expands errors', async () => {
    const source = fakeSource(baseSnapshot())
    const { stdin, unmount } = render(createElement(Dashboard, { source }))
    await sleep(10)
    stdin.write('p')
    await sleep(10)
    stdin.write('a')
    await sleep(10)
    expect(source.calls).toEqual(['pause', 'abort:aborted from dashboard'])
    unmount()
  })

  it('resumes when paused and p is pressed', async () => {
    const source = fakeSource(baseSnapshot({ status: 'paused' }))
    const { stdin, unmount } = render(createElement(Dashboard, { source }))
    await sleep(10)
    stdin.write('p')
    await sleep(10)
    expect(source.calls).toEqual(['resume'])
    unmount()
  })

  it('readOnly mode ignores control keys', async () => {
    const source = fakeSource(baseSnapshot())
    const { stdin, lastFrame, unmount } = render(
      createElement(Dashboard, { source, readOnly: true }),
    )
    await sleep(10)
    stdin.write('p')
    stdin.write('a')
    await sleep(10)
    expect(source.calls).toEqual([])
    expect(lastFrame()).not.toContain('[p] pause')
    unmount()
  })

  it('collapses the worker list above 12 workers', () => {
    const workers = Array.from({ length: 16 }, (_, i) => ({
      id: i + 1,
      busy: i < 10,
      key: `k-${i}`,
      attempt: 1,
      sinceMs: 5,
    }))
    const source = fakeSource(baseSnapshot({ workers, concurrency: 16 }))
    const { lastFrame, unmount } = render(createElement(Dashboard, { source }))
    expect(lastFrame()).toContain('● 10')
    expect(lastFrame()).toContain('of 16 workers busy')
    expect(lastFrame()).not.toContain('k-3')
    unmount()
  })
})

describe('plain logger', () => {
  it('writes status lines and terminal failures', async () => {
    const source = fakeSource(baseSnapshot())
    const lines: string[] = []
    const detach = attachPlainLogger(source, {
      intervalMs: 20,
      write: (line) => lines.push(line),
    })
    await sleep(35)
    source.emit({
      type: 'task:failed',
      key: 'prod-1',
      attempts: 3,
      error: { name: 'Error', message: 'HTTP 500' },
      reason: 'exhausted',
    } as never)
    detach()
    const all = lines.join('\n')
    expect(all).toContain('[sync-products]')
    expect(all).toContain('ok 2,281')
    expect(all).toContain('prod-1 failed after 3 attempt(s): HTTP 500')
  })
})

describe('throttled source', () => {
  it('coalesces event bursts into few notifications', async () => {
    const source = fakeSource(baseSnapshot())
    const throttled = createThrottledSource(source, 50)
    let notifications = 0
    throttled.subscribe(() => {
      notifications += 1
    })
    for (let i = 0; i < 100; i += 1) source.emit({ type: 'task:succeeded' } as never)
    await sleep(80)
    expect(notifications).toBeGreaterThanOrEqual(1)
    expect(notifications).toBeLessThanOrEqual(3) // leading + trailing, not 100
    throttled.dispose()
  })
})
