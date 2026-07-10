/**
 * Shared public contract: task states, run config, events, and snapshots.
 * Everything here is pure data — no behavior, no dependencies.
 */

export type SerializedError = {
  name: string
  message: string
  stack?: string
  data?: unknown
}

export type FailureReason = 'exhausted' | 'permanent' | 'aborted'

export type TaskStatus = 'pending' | 'running' | 'scheduled' | 'succeeded' | 'failed'

export type TaskState =
  | { status: 'pending' }
  | { status: 'running'; attempt: number; startedAt: number; workerId: number }
  | { status: 'scheduled'; attempt: number; nextRunAt: number; lastError: SerializedError }
  | { status: 'succeeded'; attempts: number; completedAt: number; durationMs: number }
  | {
      status: 'failed'
      attempts: number
      failedAt: number
      lastError: SerializedError
      reason: FailureReason
    }

export type RunStatus = 'idle' | 'running' | 'paused' | 'draining' | 'aborted' | 'completed'

export type StateCounts = {
  pending: number
  running: number
  scheduled: number
  succeeded: number
  failed: number
  total: number
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export type TaskLogger = {
  debug: (message: string) => void
  info: (message: string) => void
  warn: (message: string) => void
  error: (message: string) => void
}

export type TaskContext = {
  key: string
  attempt: number
  maxAttempts: number
  signal: AbortSignal
  logger: TaskLogger
}

export type TaskHandler<I, R> = (input: I, ctx: TaskContext) => Promise<R>

export type RateOptions = {
  /** Sustained dispatch rate (token bucket refill). */
  perSecond?: number
  /** Bucket capacity — how many dispatches may burst at once. Defaults to perSecond. */
  burst?: number
  /** Minimum delay between consecutive dispatches. */
  minDelayMs?: number
  /** Finite quota of dispatches, optionally refreshing. */
  reservoir?: { size: number; refresh?: { everyMs: number; amount?: number } }
}

export type BackoffFn = (attempt: number, error: unknown) => number

export type RetryOptions = {
  /** Total attempts including the first. Default 1 (no retries). */
  maxAttempts?: number
  /** Delay before re-dispatching a failed attempt. Default exponential 1s..30s full jitter. */
  backoff?: BackoffFn
  /** Return false to fail permanently. Default: retry every error. */
  retryIf?: (error: unknown, attempt: number) => boolean
  onRetry?: (info: { key: string; attempt: number; error: unknown; delayMs: number }) => void
}

export type RunSummary = {
  runId: string
  name: string
  total: number
  succeeded: number
  failed: number
  durationMs: number
  aborted: boolean
}

export type TaskResult<R> =
  | { key: string; status: 'succeeded'; value: R; attempts: number; durationMs: number }
  | {
      key: string
      status: 'failed'
      error: SerializedError
      attempts: number
      reason: FailureReason
    }

export type AddResult = { added: number; skipped: number }

export type RunEvent = { seq: number; at: number } & (
  | { type: 'run:started' }
  | { type: 'run:paused' }
  | { type: 'run:resumed' }
  | { type: 'run:draining' }
  | { type: 'run:completed'; summary: RunSummary }
  | { type: 'run:aborted'; reason?: string }
  | { type: 'task:added'; count: number; skipped: number }
  | { type: 'task:started'; key: string; attempt: number; workerId: number }
  | { type: 'task:succeeded'; key: string; attempts: number; durationMs: number }
  | {
      type: 'task:retry-scheduled'
      key: string
      attempt: number
      nextRunAt: number
      error: SerializedError
    }
  | {
      type: 'task:failed'
      key: string
      attempts: number
      error: SerializedError
      reason: FailureReason
    }
  | { type: 'task:log'; key: string; level: LogLevel; message: string }
  | { type: 'limiter:throttled'; untilMs: number }
)

export type RunEventType = RunEvent['type']

export type WorkerSnapshot = {
  id: number
  busy: boolean
  key?: string
  attempt?: number
  sinceMs?: number
}

export type RecentError = {
  at: number
  key: string
  attempt: number
  message: string
  terminal: boolean
}

export type ThroughputSnapshot = {
  /** Completions per second over the rolling window. */
  perSecond: number
  windowSec: number
  /** Per-second completion counts, oldest first — sparkline fuel. */
  buckets: number[]
}

export type RunSnapshot = {
  seq: number
  runId: string
  name: string
  status: RunStatus
  counts: StateCounts
  workers: WorkerSnapshot[]
  concurrency: number
  startedAt?: number
  elapsedMs: number
  throughput: ThroughputSnapshot
  etaMs?: number
  recentErrors: RecentError[]
  rateDescription?: string
}
