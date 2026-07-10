/**
 * decanter — a modern, functional task-execution engine for local batch API
 * work: queues, concurrency, rate limits, retries, crash-safe persistence,
 * and a live terminal dashboard (via '@aneeven/decanter/dashboard').
 *
 * This entry point is UI-free: it never loads React, ink, or any CLI
 * dependency.
 */

export { createRun } from './core/run.ts'
export type { Run, RunConfig } from './core/run.ts'

export { PermanentError, RetryAfterError, TimeoutError } from './core/errors.ts'
export { systemClock } from './core/clock.ts'
export type { CancelTimer, Clock } from './core/clock.ts'

export { exponential, fixed, linear } from './retry/backoff.ts'
export type { ExponentialOptions, Jitter, LinearOptions } from './retry/backoff.ts'

export { createTokenBucket } from './limit/token-bucket.ts'
export type { TokenBucketOptions } from './limit/token-bucket.ts'
export { createReservoir, RESERVOIR_EXHAUSTED } from './limit/reservoir.ts'
export type { ReservoirOptions } from './limit/reservoir.ts'
export type { Limiter, Reservation } from './limit/types.ts'

export { memoryStore } from './store/memory.ts'
export { sqliteStore } from './store/sqlite.ts'
export type { OpenRunResult, RunRow, Store, TaskFilter, TaskRow } from './store/types.ts'

export type {
  AddResult,
  BackoffFn,
  FailureReason,
  LogLevel,
  RateOptions,
  RecentError,
  RetryOptions,
  RunEvent,
  RunEventType,
  RunSnapshot,
  RunStatus,
  RunSummary,
  SerializedError,
  StateCounts,
  TaskContext,
  TaskHandler,
  TaskLogger,
  TaskResult,
  TaskState,
  TaskStatus,
  ThroughputSnapshot,
  WorkerSnapshot,
} from './types.ts'
