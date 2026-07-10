import type { RunEvent } from '../types.ts'

/**
 * Minimal typed event bus with monotonically increasing sequence numbers.
 * Snapshot + seq-numbered deltas is the contract every UI (ink today, web
 * tomorrow) consumes: connect, take a snapshot, apply events with seq > snapshot.seq.
 */

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

export type RunEventInput = DistributiveOmit<RunEvent, 'seq' | 'at'>

export type Listener = (event: RunEvent) => void

export type Bus = {
  emit: (input: RunEventInput, at: number) => RunEvent
  subscribe: (listener: Listener) => () => void
  seq: () => number
}

export function createBus(): Bus {
  const listeners = new Set<Listener>()
  let seq = 0

  return {
    emit(input, at) {
      seq += 1
      const event = { ...input, seq, at } as RunEvent
      for (const listener of listeners) {
        try {
          listener(event)
        } catch {
          // A broken subscriber must never take down the engine.
        }
      }
      return event
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    seq: () => seq,
  }
}
