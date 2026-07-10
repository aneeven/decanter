import { render } from 'ink'
import { createElement } from 'react'

import { Dashboard } from '../../dashboard/app.tsx'
import { etaMs, initialMetrics, recordCompletion, throughput } from '../../events/metrics.ts'
import { decode } from '../../store/codec.ts'
import { openDb, resolveRun } from '../context.ts'

import type { DashboardSource } from '../../dashboard/source.ts'
import type { Store, TaskRow } from '../../store/types.ts'
import type { RecentError, RunEvent, RunSnapshot, SerializedError } from '../../types.ts'

export type TailOptions = { run?: string; interval?: string }

/**
 * A DashboardSource fed by polling the store (WAL concurrent reader) instead
 * of a live event bus — the same <Dashboard/> renders both. Throughput is
 * derived from succeeded-count deltas between polls.
 */
export function createTailSource(
  store: Store,
  runId: string,
  intervalMs: number,
): DashboardSource & { dispose: () => void } {
  const listeners = new Set<(event: RunEvent) => void>()
  let seq = 0
  let metrics = initialMetrics(Date.now())
  let lastSucceeded: number | null = null
  let finished = false

  const buildSnapshot = (): RunSnapshot => {
    const now = Date.now()
    const run = store.getRun(runId)
    if (run === undefined) throw new Error('run disappeared from the database')
    const counts = store.counts(runId)

    if (lastSucceeded === null) lastSucceeded = counts.succeeded
    const delta = counts.succeeded - lastSucceeded
    if (delta > 0) metrics = recordCompletion(metrics, now, delta)
    lastSucceeded = counts.succeeded

    const config = decode<{ concurrency?: number; rate?: { perSecond?: number } | string | null }>(
      run.configJson,
    )
    const live = run.status === 'running' || run.status === 'draining'
    const elapsedMs = live ? Math.max(0, now - run.updatedAt) : 0
    const tp = throughput(metrics, now, elapsedMs || 1000)

    const toRecentError =
      (terminal: boolean) =>
      (row: TaskRow): RecentError => ({
        at: terminal ? (row.completedAt ?? now) : now,
        key: row.key,
        attempt: row.attempts,
        message: decode<SerializedError>(row.lastErrorJson)?.message ?? 'unknown error',
        terminal,
      })
    const recentErrors: RecentError[] = [
      ...store
        .listTasks(runId, { status: 'failed', limit: 5, order: 'desc' })
        .map(toRecentError(true)),
      ...store
        .listTasks(runId, { status: 'scheduled', limit: 5, order: 'desc' })
        .map(toRecentError(false)),
    ]
      .sort((a, b) => b.at - a.at)
      .slice(0, 10)

    seq += 1
    const remaining = counts.pending + counts.scheduled + counts.running
    const eta = etaMs(remaining, tp.perSecond)
    return {
      seq,
      runId,
      name: run.name,
      status: run.status,
      counts,
      workers: [],
      concurrency: typeof config?.concurrency === 'number' ? config.concurrency : 0,
      elapsedMs,
      throughput: tp,
      ...(eta === undefined ? {} : { etaMs: eta }),
      recentErrors,
    }
  }

  let snapshot = buildSnapshot()

  const poll = (): void => {
    snapshot = buildSnapshot()
    const status = snapshot.status
    const event: RunEvent =
      status === 'completed'
        ? ({ type: 'run:completed', seq, at: Date.now() } as RunEvent)
        : status === 'aborted'
          ? ({ type: 'run:aborted', seq, at: Date.now() } as RunEvent)
          : ({
              type: 'task:log',
              key: '',
              level: 'debug',
              message: 'poll',
              seq,
              at: Date.now(),
            } as RunEvent)
    for (const listener of listeners) listener(event)
    if ((status === 'completed' || status === 'aborted') && !finished) {
      finished = true
      dispose()
    }
  }

  const interval = setInterval(poll, intervalMs)
  const dispose = (): void => clearInterval(interval)

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => snapshot,
    dispose,
  }
}

export async function tailCommand(dbPath: string, options: TailOptions): Promise<void> {
  const store = openDb(dbPath)
  const run = resolveRun(store, options.run, false)
  const intervalMs = options.interval === undefined ? 500 : Number.parseInt(options.interval, 10)
  const source = createTailSource(store, run.id, Number.isNaN(intervalMs) ? 500 : intervalMs)

  const app = render(createElement(Dashboard, { source, readOnly: true }))
  const unsubscribe = source.subscribe((event) => {
    if (event.type === 'run:completed' || event.type === 'run:aborted') {
      setTimeout(() => app.unmount(), 200)
    }
  })
  await app.waitUntilExit()
  unsubscribe()
  source.dispose()
  store.close()
}
