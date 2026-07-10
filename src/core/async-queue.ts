/**
 * Unbounded push queue bridging the synchronous engine to async consumers
 * (run.results()). Single-consumer: values are handed out exactly once.
 */

export type AsyncQueue<T> = {
  push: (value: T) => void
  end: () => void
  [Symbol.asyncIterator]: () => AsyncIterator<T>
}

export function createAsyncQueue<T>(): AsyncQueue<T> {
  let buffered: T[] = []
  // Head cursor instead of Array.shift() so draining a large burst stays O(n)
  // rather than O(n^2); the consumed prefix is reclaimed periodically.
  let head = 0
  let ended = false
  let wake: (() => void) | null = null

  const notify = (): void => {
    wake?.()
    wake = null
  }

  return {
    push(value) {
      if (ended) return
      buffered.push(value)
      notify()
    },
    end() {
      ended = true
      notify()
    },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (head < buffered.length) {
          const value = buffered[head]!
          head += 1
          if (head > 1024 && head * 2 > buffered.length) {
            buffered = buffered.slice(head)
            head = 0
          }
          yield value
        }
        if (ended) return
        await new Promise<void>((resolve) => {
          wake = resolve
        })
      }
    },
  }
}
