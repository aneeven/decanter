import type { SerializedError, TaskState, TaskStatus } from '../types.ts'

/**
 * Pure task state-transition constructors plus the legality table. The store
 * asserts legality on every write, so an engine bug fails loudly instead of
 * corrupting the ledger.
 */

const LEGAL_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  pending: ['running'],
  // running -> pending covers crash recovery and abort reverts
  running: ['succeeded', 'scheduled', 'failed', 'pending'],
  scheduled: ['running'],
  succeeded: [],
  // failed -> pending covers retry-failed resurrection
  failed: ['pending'],
}

export function isLegalTransition(from: TaskStatus, to: TaskStatus): boolean {
  return LEGAL_TRANSITIONS[from].includes(to)
}

export function assertTransition(from: TaskStatus, to: TaskStatus, key: string): void {
  if (!isLegalTransition(from, to)) {
    throw new Error(`illegal task transition ${from} -> ${to} for key "${key}"`)
  }
}

export const toPending = (): TaskState => ({ status: 'pending' })

export const toRunning = (attempt: number, startedAt: number, workerId: number): TaskState => ({
  status: 'running',
  attempt,
  startedAt,
  workerId,
})

export const toScheduled = (
  attempt: number,
  nextRunAt: number,
  lastError: SerializedError,
): TaskState => ({ status: 'scheduled', attempt, nextRunAt, lastError })

export const toSucceeded = (
  attempts: number,
  completedAt: number,
  durationMs: number,
): TaskState => ({ status: 'succeeded', attempts, completedAt, durationMs })

export const toFailed = (
  attempts: number,
  failedAt: number,
  lastError: SerializedError,
  reason: 'exhausted' | 'permanent' | 'aborted',
): TaskState => ({ status: 'failed', attempts, failedAt, lastError, reason })
