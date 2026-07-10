import type { WorkerSnapshot } from '../types.ts'

/**
 * Slot bookkeeping for concurrent handler execution. The pool owns one
 * AbortController per active slot; run.ts invokes handlers and settles slots.
 */

export type WorkerClaim = {
  workerId: number
  controller: AbortController
}

export type WorkerPool = {
  size: number
  freeCount: () => number
  inFlight: () => number
  claim: (key: string, attempt: number, now: number) => WorkerClaim | null
  release: (workerId: number) => void
  abortAll: (reason?: unknown) => void
  snapshot: (now: number) => WorkerSnapshot[]
}

type Slot = {
  id: number
  active: { key: string; attempt: number; startedAt: number; controller: AbortController } | null
}

export function createWorkerPool(size: number): WorkerPool {
  const slots: Slot[] = Array.from({ length: size }, (_, id) => ({ id: id + 1, active: null }))
  // Stack of free slot ids so claim/release are O(1) instead of scanning.
  const free: number[] = slots.map((slot) => slot.id)

  return {
    size,
    freeCount: () => free.length,
    inFlight: () => size - free.length,

    claim(key, attempt, now) {
      const id = free.pop()
      if (id === undefined) return null
      const slot = slots[id - 1]!
      const controller = new AbortController()
      slot.active = { key, attempt, startedAt: now, controller }
      return { workerId: slot.id, controller }
    },

    release(workerId) {
      const slot = slots[workerId - 1]
      if (!slot || slot.active === null) return
      slot.active = null
      free.push(slot.id)
    },

    abortAll(reason) {
      for (const slot of slots) slot.active?.controller.abort(reason)
    },

    snapshot(now) {
      return slots.map((slot) =>
        slot.active === null
          ? { id: slot.id, busy: false }
          : {
              id: slot.id,
              busy: true,
              key: slot.active.key,
              attempt: slot.active.attempt,
              sinceMs: now - slot.active.startedAt,
            },
      )
    },
  }
}
