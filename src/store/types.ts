import type { AddResult, RunStatus, StateCounts, TaskState, TaskStatus } from '../types.ts'

/**
 * Persistence adapter contract. All methods are synchronous by design: the
 * engine writes every state transition *before* acting on it (write-ahead),
 * and a synchronous store means there is no async gap for a crash to slip
 * through. node:sqlite and the in-memory store both satisfy this trivially.
 */

export type TaskRow = {
  key: string
  inputJson: string
  status: TaskStatus
  attempts: number
  nextRunAt: number | null
  resultJson: string | null
  lastErrorJson: string | null
  createdAt: number
  startedAt: number | null
  completedAt: number | null
  durationMs: number | null
}

export type RunRow = {
  id: string
  name: string
  status: RunStatus
  configJson: string
  createdAt: number
  updatedAt: number
}

export type TaskFilter = {
  status?: TaskStatus
  keyPrefix?: string
  limit?: number
  offset?: number
  /** Insertion (seq) order. Default 'asc'. 'desc' yields the most recent first. */
  order?: 'asc' | 'desc'
}

export type OpenRunResult = {
  runId: string
  existing: boolean
  /** True when the stored config differs from the one supplied now (live config wins). */
  configChanged: boolean
}

export type Store = {
  /** Find or create the run row identified by name. */
  openRun: (name: string, configJson: string, now: number) => OpenRunResult
  setRunStatus: (runId: string, status: RunStatus, now: number) => void
  getRun: (runId: string) => RunRow | undefined
  listRuns: () => RunRow[]

  /** Insert-or-ignore by key — idempotency lives here. */
  insertTasks: (
    runId: string,
    tasks: ReadonlyArray<{ key: string; inputJson: string }>,
    now: number,
  ) => AddResult

  /**
   * Write-ahead a state transition. Throws on an illegal transition.
   * The caller must transition a task returned by nextDue to running
   * immediately — nothing else may happen in between.
   */
  updateTaskState: (
    runId: string,
    key: string,
    state: TaskState,
    extra?: { resultJson?: string | null; attempts?: number },
  ) => void

  /** Crash recovery: flip orphaned running tasks back to pending. */
  recoverStaleRunning: (runId: string) => number

  /** Resurrect failed tasks to pending (attempts reset). Returns count. */
  resetFailed: (runId: string, keys?: readonly string[]) => number

  /** A pending task or a due scheduled retry exists. */
  hasDue: (runId: string, now: number) => boolean

  /** Next dispatchable task: due scheduled retries first, then pending FIFO. */
  nextDue: (runId: string, now: number) => TaskRow | undefined

  /** Earliest future scheduled retry time, if any. */
  nextScheduledAt: (runId: string) => number | null

  counts: (runId: string) => StateCounts
  getTask: (runId: string, key: string) => TaskRow | undefined
  listTasks: (runId: string, filter?: TaskFilter) => TaskRow[]

  /** Remove terminal task rows (prune). Returns the number deleted. */
  deleteTasks: (runId: string, statuses: readonly TaskStatus[]) => number

  transaction: <T>(fn: () => T) => T
  close: () => void
}
