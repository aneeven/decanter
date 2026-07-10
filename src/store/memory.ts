import { assertTransition } from '../core/transitions.ts'

import type { AddResult, StateCounts, TaskState } from '../types.ts'
import type { RunRow, Store, TaskFilter, TaskRow } from './types.ts'

/**
 * In-memory store: the default for ephemeral runs and the reference
 * implementation for the conformance suite. Keeps a FIFO queue of pending
 * keys and a min-heap of scheduled retries so dispatch stays O(log n).
 */

type RunData = {
  row: RunRow
  tasks: Map<string, TaskRow>
  /** FIFO of keys that may be pending (validated lazily against task status). */
  pendingQueue: string[]
  pendingHead: number
  /** Min-heap of [nextRunAt, key] — entries validated lazily. */
  scheduledHeap: Array<[number, string]>
  counts: StateCounts
}

export function memoryStore(): Store {
  const runsById = new Map<string, RunData>()
  const runsByName = new Map<string, string>()

  const run = (runId: string): RunData => {
    const data = runsById.get(runId)
    if (!data) throw new Error(`unknown run "${runId}"`)
    return data
  }

  const pushPending = (data: RunData, key: string): void => {
    data.pendingQueue.push(key)
  }

  const compactPendingQueue = (data: RunData): void => {
    if (data.pendingHead > 1024 && data.pendingHead * 2 > data.pendingQueue.length) {
      data.pendingQueue = data.pendingQueue.slice(data.pendingHead)
      data.pendingHead = 0
    }
  }

  /**
   * First row that is genuinely pending, pruning stale queue entries but NOT
   * consuming the valid one — the row leaves the queue lazily when it
   * transitions out of 'pending'. This keeps nextDue a pure read (like the
   * sqlite store), so a dispatch that fails before the running-transition
   * leaves the task recoverable rather than orphaned.
   */
  const peekPending = (data: RunData): TaskRow | undefined => {
    while (data.pendingHead < data.pendingQueue.length) {
      const key = data.pendingQueue[data.pendingHead]
      const row = key === undefined ? undefined : data.tasks.get(key)
      if (row && row.status === 'pending') return row
      data.pendingHead += 1
      compactPendingQueue(data)
    }
    return undefined
  }

  const heapPush = (heap: Array<[number, string]>, entry: [number, string]): void => {
    heap.push(entry)
    let i = heap.length - 1
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (heap[parent]![0] <= heap[i]![0]) break
      ;[heap[parent], heap[i]] = [heap[i]!, heap[parent]!]
      i = parent
    }
  }

  const heapPop = (heap: Array<[number, string]>): [number, string] | undefined => {
    if (heap.length === 0) return undefined
    const top = heap[0]!
    const last = heap.pop()!
    if (heap.length > 0) {
      heap[0] = last
      let i = 0
      for (;;) {
        const left = 2 * i + 1
        const right = left + 1
        let smallest = i
        if (left < heap.length && heap[left]![0] < heap[smallest]![0]) smallest = left
        if (right < heap.length && heap[right]![0] < heap[smallest]![0]) smallest = right
        if (smallest === i) break
        ;[heap[smallest], heap[i]] = [heap[i]!, heap[smallest]!]
        i = smallest
      }
    }
    return top
  }

  /** Top valid heap entry (row still scheduled at that exact time), pruning stale ones. */
  const peekScheduled = (data: RunData): [number, string] | undefined => {
    while (data.scheduledHeap.length > 0) {
      const [at, key] = data.scheduledHeap[0]!
      const row = data.tasks.get(key)
      if (row && row.status === 'scheduled' && row.nextRunAt === at) return [at, key]
      heapPop(data.scheduledHeap)
    }
    return undefined
  }

  const applyState = (
    row: TaskRow,
    state: TaskState,
    extra?: { resultJson?: string | null; attempts?: number },
  ): void => {
    row.status = state.status
    if (extra?.attempts !== undefined) row.attempts = extra.attempts
    switch (state.status) {
      case 'pending':
        row.nextRunAt = null
        break
      case 'running':
        row.attempts = state.attempt
        row.startedAt = state.startedAt
        row.nextRunAt = null
        break
      case 'scheduled':
        row.attempts = state.attempt
        row.nextRunAt = state.nextRunAt
        row.lastErrorJson = JSON.stringify(state.lastError)
        break
      case 'succeeded':
        row.attempts = state.attempts
        row.completedAt = state.completedAt
        row.durationMs = state.durationMs
        row.nextRunAt = null
        if (extra?.resultJson !== undefined) row.resultJson = extra.resultJson
        break
      case 'failed':
        row.attempts = state.attempts
        row.completedAt = state.failedAt
        row.lastErrorJson = JSON.stringify(state.lastError)
        row.nextRunAt = null
        break
    }
  }

  return {
    openRun(name, configJson, now) {
      const existingId = runsByName.get(name)
      if (existingId !== undefined) {
        const data = run(existingId)
        const configChanged = data.row.configJson !== configJson
        data.row.configJson = configJson
        data.row.updatedAt = now
        return { runId: existingId, existing: true, configChanged }
      }
      const id = crypto.randomUUID()
      runsById.set(id, {
        row: { id, name, status: 'idle', configJson, createdAt: now, updatedAt: now },
        tasks: new Map(),
        pendingQueue: [],
        pendingHead: 0,
        scheduledHeap: [],
        counts: { pending: 0, running: 0, scheduled: 0, succeeded: 0, failed: 0, total: 0 },
      })
      runsByName.set(name, id)
      return { runId: id, existing: false, configChanged: false }
    },

    setRunStatus(runId, status, now) {
      const data = run(runId)
      data.row.status = status
      data.row.updatedAt = now
    },

    getRun(runId) {
      const data = runsById.get(runId)
      return data ? { ...data.row } : undefined
    },

    listRuns() {
      return [...runsById.values()].map((data) => ({ ...data.row }))
    },

    insertTasks(runId, tasks, now) {
      const data = run(runId)
      const result: AddResult = { added: 0, skipped: 0 }
      for (const task of tasks) {
        if (data.tasks.has(task.key)) {
          result.skipped += 1
          continue
        }
        data.tasks.set(task.key, {
          key: task.key,
          inputJson: task.inputJson,
          status: 'pending',
          attempts: 0,
          nextRunAt: null,
          resultJson: null,
          lastErrorJson: null,
          createdAt: now,
          startedAt: null,
          completedAt: null,
          durationMs: null,
        })
        pushPending(data, task.key)
        data.counts.pending += 1
        data.counts.total += 1
        result.added += 1
      }
      return result
    },

    updateTaskState(runId, key, state, extra) {
      const data = run(runId)
      const row = data.tasks.get(key)
      if (!row) throw new Error(`unknown task "${key}" in run "${runId}"`)
      assertTransition(row.status, state.status, key)
      data.counts[row.status] -= 1
      data.counts[state.status] += 1
      applyState(row, state, extra)
      if (state.status === 'pending') pushPending(data, key)
      if (state.status === 'scheduled') heapPush(data.scheduledHeap, [state.nextRunAt, key])
    },

    recoverStaleRunning(runId) {
      const data = run(runId)
      let recovered = 0
      for (const row of data.tasks.values()) {
        if (row.status !== 'running') continue
        row.status = 'pending'
        // The interrupted attempt never completed — don't count it.
        row.attempts = Math.max(0, row.attempts - 1)
        row.startedAt = null
        pushPending(data, row.key)
        data.counts.running -= 1
        data.counts.pending += 1
        recovered += 1
      }
      return recovered
    },

    resetFailed(runId, keys) {
      const data = run(runId)
      const wanted = keys === undefined ? null : new Set(keys)
      let reset = 0
      for (const row of data.tasks.values()) {
        if (row.status !== 'failed') continue
        if (wanted !== null && !wanted.has(row.key)) continue
        row.status = 'pending'
        row.attempts = 0
        row.completedAt = null
        row.durationMs = null
        pushPending(data, row.key)
        data.counts.failed -= 1
        data.counts.pending += 1
        reset += 1
      }
      return reset
    },

    hasDue(runId, now) {
      const data = run(runId)
      const scheduled = peekScheduled(data)
      if (scheduled !== undefined && scheduled[0] <= now) return true
      return peekPending(data) !== undefined
    },

    nextDue(runId, now) {
      const data = run(runId)
      const scheduled = peekScheduled(data)
      if (scheduled !== undefined && scheduled[0] <= now) {
        return data.tasks.get(scheduled[1])
      }
      return peekPending(data)
    },

    nextScheduledAt(runId) {
      const scheduled = peekScheduled(run(runId))
      return scheduled === undefined ? null : scheduled[0]
    },

    counts(runId) {
      return { ...run(runId).counts }
    },

    getTask(runId, key) {
      const row = run(runId).tasks.get(key)
      return row ? { ...row } : undefined
    },

    listTasks(runId, filter?: TaskFilter) {
      const data = run(runId)
      const offset = filter?.offset ?? 0
      const limit = filter?.limit ?? Infinity
      const source =
        filter?.order === 'desc' ? [...data.tasks.values()].reverse() : data.tasks.values()
      const out: TaskRow[] = []
      let matched = 0
      for (const row of source) {
        if (filter?.status !== undefined && row.status !== filter.status) continue
        if (filter?.keyPrefix !== undefined && !row.key.startsWith(filter.keyPrefix)) continue
        matched += 1
        if (matched <= offset) continue
        if (out.length >= limit) break
        out.push({ ...row })
      }
      return out
    },

    deleteTasks(runId, statuses) {
      const data = run(runId)
      const wanted = new Set(statuses)
      let deleted = 0
      for (const [key, row] of data.tasks) {
        if (!wanted.has(row.status)) continue
        data.tasks.delete(key)
        data.counts[row.status] -= 1
        data.counts.total -= 1
        deleted += 1
      }
      return deleted
    },

    transaction(fn) {
      return fn()
    },

    close() {
      runsById.clear()
      runsByName.clear()
    },
  }
}
