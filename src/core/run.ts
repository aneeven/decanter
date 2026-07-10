import { createBus } from '../events/bus.ts'
import { etaMs, initialMetrics, recordCompletion, throughput } from '../events/metrics.ts'
import { resolveLimiters } from '../limit/compose.ts'
import { decideFailure, resolveRetryPolicy } from '../retry/policy.ts'
import { decode, encodeInput, encodeResult } from '../store/codec.ts'
import { memoryStore } from '../store/memory.ts'
import { createAsyncQueue } from './async-queue.ts'
import { systemClock } from './clock.ts'
import { serializeError, TimeoutError } from './errors.ts'
import { nextAction } from './scheduler.ts'
import { toFailed, toPending, toRunning, toScheduled, toSucceeded } from './transitions.ts'
import { createWorkerPool } from './worker-pool.ts'

import type { Limiter } from '../limit/types.ts'
import type { FailureDecision } from '../retry/policy.ts'
import type { Store, TaskRow } from '../store/types.ts'
import type {
  AddResult,
  RateOptions,
  RecentError,
  RetryOptions,
  RunEvent,
  RunSnapshot,
  RunStatus,
  RunSummary,
  TaskContext,
  TaskHandler,
  TaskResult,
} from '../types.ts'
import type { CancelTimer, Clock } from './clock.ts'

export type RunConfig<I, R> = {
  /** Identity of this run inside the store — the resume key. */
  name: string
  handler: TaskHandler<I, R>
  /** Defaults to an ephemeral in-memory store. */
  store?: Store
  /** Concurrent workers. Default 4. */
  concurrency?: number
  /** Rate limits, or custom Limiter implementations. */
  rate?: RateOptions | Limiter[]
  retry?: RetryOptions
  /** Per-attempt timeout; fires ctx.signal and counts as a failure. */
  timeoutMs?: number
  /** Persist handler return values. Default true. */
  storeResults?: boolean
  /** Graceful SIGINT handling: drain, then abort, then hard exit. Default true. */
  handleSignals?: boolean
  /** Resurrect previously failed tasks when reopening an existing run. */
  retryFailed?: boolean
  clock?: Clock
}

export type Run<I, R> = {
  readonly id: string
  readonly name: string
  add: (tasks: ReadonlyArray<{ key: string; input: I }>) => Promise<AddResult>
  start: () => Promise<RunSummary>
  pause: () => void
  resume: () => void
  abort: (reason?: string) => Promise<void>
  results: () => AsyncIterable<TaskResult<R>>
  collect: () => Promise<Map<string, TaskResult<R>>>
  getSnapshot: () => RunSnapshot
  subscribe: (listener: (event: RunEvent) => void) => () => void
}

const RECENT_ERRORS_CAP = 50
/** Node's maximum setTimeout delay; larger values silently clamp to 1ms. */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1

export function createRun<I, R = unknown>(config: RunConfig<I, R>): Run<I, R> {
  if (typeof config.name !== 'string' || config.name.length === 0) {
    throw new TypeError('run name must be a non-empty string')
  }
  if (typeof config.handler !== 'function') {
    throw new TypeError('handler must be a function')
  }
  const concurrency = config.concurrency ?? 4
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError(`concurrency must be a positive integer, got ${concurrency}`)
  }
  if (config.timeoutMs !== undefined && !(config.timeoutMs > 0)) {
    throw new RangeError(`timeoutMs must be > 0, got ${config.timeoutMs}`)
  }

  const clock = config.clock ?? systemClock
  const store = config.store ?? memoryStore()
  const policy = resolveRetryPolicy(config.retry)
  const { limiters, description: rateDescription } = resolveLimiters(config.rate)
  // A limiter that can become dispatchable out-of-band (e.g. reservoir.grant())
  // wakes the scheduler; tick() is a no-op unless the run is actively running.
  for (const limiter of limiters) limiter.onWake?.(() => tick())
  const storeResults = config.storeResults ?? true
  const handler = config.handler
  const bus = createBus()
  const pool = createWorkerPool(concurrency)
  const resultsQueue = createAsyncQueue<TaskResult<R>>()

  const configJson = JSON.stringify({
    name: config.name,
    concurrency,
    timeoutMs: config.timeoutMs ?? null,
    maxAttempts: policy.maxAttempts,
    rate: Array.isArray(config.rate) ? 'custom' : (config.rate ?? null),
  })

  const opened = store.openRun(config.name, configJson, clock.now())
  const runId = opened.runId
  if (opened.existing && opened.configChanged) {
    process.emitWarning(
      `decanter run "${config.name}" reopened with a different configuration — the live config wins`,
    )
  }
  store.recoverStaleRunning(runId)
  if (config.retryFailed) store.resetFailed(runId)

  let runStatus: RunStatus = 'idle'
  let started = false
  let finished = false
  let startedAt: number | undefined
  let timer: { at: number; cancel: CancelTimer } | null = null
  let ticking = false
  let retick = false
  let lastThrottleEmitUntil = 0
  let metrics = initialMetrics(clock.now())
  const recentErrors: RecentError[] = []

  let resolveStart!: (summary: RunSummary) => void
  const startPromise = new Promise<RunSummary>((resolve) => {
    resolveStart = resolve
  })
  let resolveAbort: (() => void) | null = null
  const abortPromise = new Promise<void>((resolve) => {
    resolveAbort = resolve
  })

  let cachedSnapshot: RunSnapshot | null = null
  let cachedSnapshotAt = 0

  const emit = (input: Parameters<typeof bus.emit>[0]): void => {
    cachedSnapshot = null
    bus.emit(input, clock.now())
  }

  const pushRecentError = (error: RecentError): void => {
    recentErrors.unshift(error)
    if (recentErrors.length > RECENT_ERRORS_CAP) recentErrors.length = RECENT_ERRORS_CAP
  }

  const summary = (aborted: boolean): RunSummary => {
    const counts = store.counts(runId)
    return {
      runId,
      name: config.name,
      total: counts.total,
      succeeded: counts.succeeded,
      failed: counts.failed,
      durationMs: startedAt === undefined ? 0 : clock.now() - startedAt,
      aborted,
    }
  }

  const cancelTimer = (): void => {
    timer?.cancel()
    timer = null
  }

  const armTimer = (at: number): void => {
    if (timer !== null && timer.at <= at) return
    cancelTimer()
    // Node clamps any setTimeout delay above 2^31-1 ms to 1ms, which would turn
    // a far-future park (e.g. an exhausted reservoir's ~9e15 retry time) into a
    // 1ms busy-loop. Cap the delay so it genuinely parks; a limiter that gains
    // capacity out-of-band re-ticks us via onWake.
    const delay = Math.min(MAX_TIMER_DELAY_MS, Math.max(1, at - clock.now()))
    timer = {
      at,
      cancel: clock.setTimeout(() => {
        timer = null
        tick()
      }, delay),
    }
  }

  const installSignals = (): (() => void) => {
    if (config.handleSignals === false) return () => {}
    const onSigint = (): void => {
      if (runStatus === 'running' || runStatus === 'paused') {
        runStatus = 'draining'
        cancelTimer()
        emit({ type: 'run:draining' })
        tick()
      } else if (runStatus === 'draining') {
        void abort('interrupted')
      } else {
        process.exit(130)
      }
    }
    process.on('SIGINT', onSigint)
    return () => process.removeListener('SIGINT', onSigint)
  }
  let removeSignals: () => void = () => {}

  const finalize = (): void => {
    finished = true
    cancelTimer()
    resultsQueue.end()
    removeSignals()
  }

  const finishDrained = (): void => {
    if (finished) return
    if (runStatus === 'draining') {
      // Interrupted but every in-flight task settled — resumable later.
      runStatus = 'paused'
      store.setRunStatus(runId, 'paused', clock.now())
      emit({ type: 'run:paused' })
      finalize()
      resolveStart(summary(false))
    } else {
      runStatus = 'completed'
      store.setRunStatus(runId, 'completed', clock.now())
      finalize()
      const finalSummary = summary(false)
      emit({ type: 'run:completed', summary: finalSummary })
      resolveStart(finalSummary)
    }
  }

  const finalizeAbort = (): void => {
    if (finished) return
    store.setRunStatus(runId, 'aborted', clock.now())
    finalize()
    resolveStart(summary(true))
    resolveAbort?.()
  }

  const settleSuccess = (row: TaskRow, attempt: number, dispatchedAt: number, value: R): void => {
    const now = clock.now()
    const durationMs = now - dispatchedAt
    store.updateTaskState(runId, row.key, toSucceeded(attempt, now, durationMs), {
      resultJson: storeResults ? encodeResult(value) : null,
    })
    metrics = recordCompletion(metrics, now)
    emit({ type: 'task:succeeded', key: row.key, attempts: attempt, durationMs })
    resultsQueue.push({ key: row.key, status: 'succeeded', value, attempts: attempt, durationMs })
  }

  const settleFailure = (row: TaskRow, attempt: number, error: unknown): void => {
    const now = clock.now()
    if (runStatus === 'aborted') {
      // The attempt was interrupted, not genuinely failed — hand it back.
      store.updateTaskState(runId, row.key, toPending(), { attempts: attempt - 1 })
      return
    }
    const serialized = serializeError(error)
    // decideFailure calls user-supplied backoff/retryIf. If those throw, don't
    // let the exception escape and strand the task in 'running' — fail it
    // terminally and surface the callback error as a warning.
    let decision: FailureDecision
    try {
      decision = decideFailure(policy, error, attempt)
    } catch (callbackError) {
      process.emitWarning(
        `decanter retry policy threw for task "${row.key}": ${serializeError(callbackError).message}`,
      )
      decision = { kind: 'dead', reason: 'permanent' }
    }
    if (decision.kind === 'retry') {
      const nextRunAt = now + decision.delayMs
      store.updateTaskState(runId, row.key, toScheduled(attempt, nextRunAt, serialized))
      emit({ type: 'task:retry-scheduled', key: row.key, attempt, nextRunAt, error: serialized })
      pushRecentError({
        at: now,
        key: row.key,
        attempt,
        message: serialized.message,
        terminal: false,
      })
      try {
        policy.onRetry?.({ key: row.key, attempt, error, delayMs: decision.delayMs })
      } catch (hookError) {
        process.emitWarning(
          `decanter onRetry hook threw for task "${row.key}": ${serializeError(hookError).message}`,
        )
      }
    } else {
      store.updateTaskState(runId, row.key, toFailed(attempt, now, serialized, decision.reason))
      emit({
        type: 'task:failed',
        key: row.key,
        attempts: attempt,
        error: serialized,
        reason: decision.reason,
      })
      pushRecentError({
        at: now,
        key: row.key,
        attempt,
        message: serialized.message,
        terminal: true,
      })
      resultsQueue.push({
        key: row.key,
        status: 'failed',
        error: serialized,
        attempts: attempt,
        reason: decision.reason,
      })
    }
  }

  const settledByAbort = (signal: AbortSignal): Promise<{ ok: false; error: unknown }> =>
    new Promise((resolve) => {
      const settle = (): void => resolve({ ok: false, error: signal.reason })
      if (signal.aborted) settle()
      else signal.addEventListener('abort', settle, { once: true })
    })

  const settleUndispatchable = (
    row: TaskRow,
    attempt: number,
    now: number,
    error: unknown,
  ): void => {
    const serialized = serializeError(error)
    store.updateTaskState(runId, row.key, toFailed(attempt, now, serialized, 'permanent'))
    emit({
      type: 'task:failed',
      key: row.key,
      attempts: attempt,
      error: serialized,
      reason: 'permanent',
    })
    pushRecentError({ at: now, key: row.key, attempt, message: serialized.message, terminal: true })
    resultsQueue.push({
      key: row.key,
      status: 'failed',
      error: serialized,
      attempts: attempt,
      reason: 'permanent',
    })
  }

  const dispatchOne = (now: number): 'dispatched' | 'exhausted' | 'skipped' => {
    const row = store.nextDue(runId, now)
    if (row === undefined) return 'exhausted'
    const attempt = row.attempts + 1
    const claim = pool.claim(row.key, attempt, now)
    if (claim === null) {
      // Invariant: the scheduler only dispatches with a free worker, and
      // nothing async happens between that check and this claim.
      throw new Error('decanter internal error: dispatch with no free worker')
    }
    const { workerId, controller } = claim

    let input: I
    try {
      store.updateTaskState(runId, row.key, toRunning(attempt, now, workerId))
      input = decode<I>(row.inputJson) as I
    } catch (error) {
      // Never leak the slot we just claimed. If the store write already moved
      // the task to 'running' (an undecodable persisted input), fail it
      // terminally so it can't strand the run; if the write itself threw
      // (transient store error) the task is untouched, so let it retry.
      pool.release(workerId)
      if (store.getTask(runId, row.key)?.status === 'running') {
        settleUndispatchable(row, attempt, now, error)
        return 'skipped'
      }
      throw error
    }
    emit({ type: 'task:started', key: row.key, attempt, workerId })

    let cancelTimeout: CancelTimer | null = null
    if (config.timeoutMs !== undefined) {
      const timeoutMs = config.timeoutMs
      cancelTimeout = clock.setTimeout(() => {
        controller.abort(new TimeoutError(timeoutMs))
      }, timeoutMs)
    }

    const ctx: TaskContext = {
      key: row.key,
      attempt,
      maxAttempts: policy.maxAttempts,
      signal: controller.signal,
      logger: {
        debug: (message) => emit({ type: 'task:log', key: row.key, level: 'debug', message }),
        info: (message) => emit({ type: 'task:log', key: row.key, level: 'info', message }),
        warn: (message) => emit({ type: 'task:log', key: row.key, level: 'warn', message }),
        error: (message) => emit({ type: 'task:log', key: row.key, level: 'error', message }),
      },
    }

    void (async () => {
      let outcome: { ok: true; value: R } | { ok: false; error: unknown }
      try {
        // Race the handler against its abort signal so a timeout or run-abort
        // frees the worker slot deterministically even if the handler hangs.
        outcome = await Promise.race([
          handler(input, ctx).then(
            (value) => ({ ok: true, value }) as const,
            (error) => ({ ok: false, error }) as const,
          ),
          settledByAbort(controller.signal),
        ])
      } catch (error) {
        outcome = { ok: false, error }
      }
      cancelTimeout?.()
      try {
        if (outcome.ok) settleSuccess(row, attempt, now, outcome.value)
        else settleFailure(row, attempt, outcome.error)
      } finally {
        pool.release(workerId)
        if (runStatus === 'aborted' && pool.inFlight() === 0) finalizeAbort()
        else tick()
      }
    })()

    return 'dispatched'
  }

  function tick(): void {
    if (finished) return
    if (runStatus === 'aborted') {
      if (pool.inFlight() === 0) finalizeAbort()
      return
    }
    if (ticking) {
      retick = true
      return
    }
    ticking = true
    try {
      dispatchLoop()
    } finally {
      // Always clear the flag: a throw from the store/a user limiter must not
      // wedge the engine so every later tick() short-circuits on `ticking`.
      ticking = false
    }
  }

  function dispatchLoop(): void {
    do {
      retick = false
      let looping = true
      while (looping) {
        const now = clock.now()
        const action = nextAction(
          {
            runStatus,
            freeWorkers: pool.freeCount(),
            dispatchableNow: store.hasDue(runId, now),
            nextScheduledAt: store.nextScheduledAt(runId),
            inFlight: pool.inFlight(),
            limiters,
          },
          now,
        )
        switch (action.type) {
          case 'dispatch': {
            // Commit the limiter reservation only when a task actually starts,
            // so a failed or empty dispatch never burns quota.
            const outcome = dispatchOne(now)
            if (outcome === 'dispatched') action.commit()
            else if (outcome === 'exhausted') looping = false
            break
          }
          case 'wait':
            if (action.reason === 'limiter' && action.untilMs > lastThrottleEmitUntil) {
              lastThrottleEmitUntil = action.untilMs
              emit({ type: 'limiter:throttled', untilMs: action.untilMs })
            }
            armTimer(action.untilMs)
            looping = false
            break
          case 'idle':
            looping = false
            break
          case 'drained':
            finishDrained()
            looping = false
            break
        }
      }
    } while (retick && !finished)
  }

  const abort = (reason?: string): Promise<void> => {
    if (finished) return Promise.resolve()
    if (runStatus === 'aborted') return abortPromise
    runStatus = 'aborted'
    cancelTimer()
    emit(reason === undefined ? { type: 'run:aborted' } : { type: 'run:aborted', reason })
    pool.abortAll(new Error(`run aborted${reason === undefined ? '' : `: ${reason}`}`))
    if (pool.inFlight() === 0) finalizeAbort()
    return abortPromise
  }

  const getSnapshot = (): RunSnapshot => {
    const now = clock.now()
    // Cache only within the same instant: an event clears the cache, but time
    // itself advancing (elapsed, throughput, worker age) must also invalidate
    // it, or a poll between events would read stale time-derived fields.
    if (cachedSnapshot !== null && cachedSnapshotAt === now) return cachedSnapshot
    const counts = store.counts(runId)
    const elapsedMs = startedAt === undefined ? 0 : now - startedAt
    const tp = throughput(metrics, now, elapsedMs)
    const remaining = counts.pending + counts.scheduled + counts.running
    const eta = etaMs(remaining, tp.perSecond)
    cachedSnapshot = {
      seq: bus.seq(),
      runId,
      name: config.name,
      status: runStatus,
      counts,
      workers: pool.snapshot(now),
      concurrency,
      ...(startedAt === undefined ? {} : { startedAt }),
      elapsedMs,
      throughput: tp,
      ...(eta === undefined ? {} : { etaMs: eta }),
      recentErrors: [...recentErrors],
      ...(rateDescription === undefined ? {} : { rateDescription }),
    }
    cachedSnapshotAt = now
    return cachedSnapshot
  }

  return Object.freeze({
    id: runId,
    name: config.name,

    add(tasks) {
      // add() is declared to return a Promise, so every failure — including
      // synchronous key/encode validation — must reject, not throw, or a
      // caller's .catch() is bypassed by an uncaught synchronous exception.
      try {
        if (finished) throw new Error('cannot add tasks to a finished run')
        const encoded = tasks.map((task) => {
          if (typeof task.key !== 'string' || task.key.length === 0) {
            throw new TypeError('every task needs a non-empty string key')
          }
          return { key: task.key, inputJson: encodeInput(task.input) }
        })
        const result = store.transaction(() => store.insertTasks(runId, encoded, clock.now()))
        emit({ type: 'task:added', count: result.added, skipped: result.skipped })
        if (runStatus === 'running') tick()
        return Promise.resolve(result)
      } catch (error) {
        return Promise.reject(error)
      }
    },

    start() {
      if (started) throw new Error('run already started')
      started = true
      runStatus = 'running'
      startedAt = clock.now()
      store.setRunStatus(runId, 'running', startedAt)
      removeSignals = installSignals()
      emit({ type: 'run:started' })
      tick()
      return startPromise
    },

    pause() {
      if (runStatus !== 'running') return
      runStatus = 'paused'
      cancelTimer()
      store.setRunStatus(runId, 'paused', clock.now())
      emit({ type: 'run:paused' })
    },

    resume() {
      if (runStatus !== 'paused' && runStatus !== 'draining') return
      runStatus = 'running'
      store.setRunStatus(runId, 'running', clock.now())
      emit({ type: 'run:resumed' })
      tick()
    },

    abort,

    results() {
      return resultsQueue
    },

    async collect() {
      const collected = new Map<string, TaskResult<R>>()
      for await (const result of resultsQueue) collected.set(result.key, result)
      return collected
    },

    getSnapshot,
    subscribe: bus.subscribe,
  })
}
