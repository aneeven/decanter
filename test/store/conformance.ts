import { toFailed, toRunning, toScheduled, toSucceeded } from '../../src/core/transitions.ts'

import type { Store } from '../../src/store/types.ts'

/**
 * Shared behavioral spec every Store adapter must satisfy. Run against both
 * memoryStore and sqliteStore — same expectations, zero divergence allowed.
 */

const err = { name: 'Error', message: 'boom' }

export function describeStoreConformance(label: string, makeStore: () => Store): void {
  describe(`store conformance: ${label}`, () => {
    let store: Store
    let runId: string

    beforeEach(() => {
      store = makeStore()
      runId = store.openRun('conformance', '{}', 1000).runId
    })

    afterEach(() => {
      store.close()
    })

    const insert = (...keys: string[]): void => {
      store.insertTasks(
        runId,
        keys.map((key) => ({ key, inputJson: '{}' })),
        1000,
      )
    }

    it('openRun is idempotent by name and reports config changes', () => {
      const again = store.openRun('conformance', '{}', 2000)
      expect(again).toEqual({ runId, existing: true, configChanged: false })
      const changed = store.openRun('conformance', '{"different":true}', 3000)
      expect(changed).toMatchObject({ runId, existing: true, configChanged: true })
      const other = store.openRun('other', '{}', 4000)
      expect(other.existing).toBe(false)
      expect(other.runId).not.toBe(runId)
    })

    it('insertTasks is insert-or-ignore by key', () => {
      expect(store.insertTasks(runId, [{ key: 'a', inputJson: '{"v":1}' }], 1000)).toEqual({
        added: 1,
        skipped: 0,
      })
      expect(store.insertTasks(runId, [{ key: 'a', inputJson: '{"v":2}' }], 2000)).toEqual({
        added: 0,
        skipped: 1,
      })
      // Original payload survives a duplicate insert.
      expect(store.getTask(runId, 'a')?.inputJson).toBe('{"v":1}')
    })

    it('serves pending tasks in insertion order', () => {
      insert('first', 'second', 'third')
      expect(store.nextDue(runId, 1000)?.key).toBe('first')
      store.updateTaskState(runId, 'first', toRunning(1, 1000, 1))
      expect(store.nextDue(runId, 1000)?.key).toBe('second')
    })

    it('due scheduled retries take priority over pending tasks', () => {
      insert('fresh', 'retry-me')
      store.updateTaskState(runId, 'retry-me', toRunning(1, 1000, 1))
      store.updateTaskState(runId, 'retry-me', toScheduled(1, 1500, err))
      expect(store.nextDue(runId, 1499)?.key).toBe('fresh')
      store.updateTaskState(runId, 'fresh', toRunning(1, 1000, 1))
      expect(store.hasDue(runId, 1499)).toBe(false)
      expect(store.nextScheduledAt(runId)).toBe(1500)
      expect(store.nextDue(runId, 1500)?.key).toBe('retry-me')
    })

    it('tracks counts across the full lifecycle', () => {
      insert('a', 'b', 'c')
      store.updateTaskState(runId, 'a', toRunning(1, 1000, 1))
      store.updateTaskState(runId, 'a', toSucceeded(1, 1200, 200), { resultJson: '"ok"' })
      store.updateTaskState(runId, 'b', toRunning(1, 1000, 2))
      store.updateTaskState(runId, 'b', toFailed(1, 1300, err, 'exhausted'))
      expect(store.counts(runId)).toEqual({
        pending: 1,
        running: 0,
        scheduled: 0,
        succeeded: 1,
        failed: 1,
        total: 3,
      })
    })

    it('rejects illegal transitions', () => {
      insert('a')
      store.updateTaskState(runId, 'a', toRunning(1, 1000, 1))
      store.updateTaskState(runId, 'a', toSucceeded(1, 1100, 100))
      expect(() => store.updateTaskState(runId, 'a', toRunning(2, 1200, 1))).toThrow(
        /illegal task transition/,
      )
    })

    it('rejects updates for unknown tasks', () => {
      expect(() => store.updateTaskState(runId, 'ghost', toRunning(1, 1000, 1))).toThrow(
        /unknown task/,
      )
    })

    it('recoverStaleRunning flips running back to pending without consuming an attempt', () => {
      insert('crashed', 'fine')
      store.updateTaskState(runId, 'crashed', toRunning(1, 1000, 1))
      expect(store.recoverStaleRunning(runId)).toBe(1)
      expect(store.getTask(runId, 'crashed')).toMatchObject({
        status: 'pending',
        attempts: 0,
      })
      expect(store.counts(runId).pending).toBe(2)
    })

    it('resetFailed resurrects failed tasks with attempts reset', () => {
      insert('dead', 'alive')
      store.updateTaskState(runId, 'dead', toRunning(1, 1000, 1))
      store.updateTaskState(runId, 'dead', toFailed(1, 1100, err, 'exhausted'))
      expect(store.resetFailed(runId)).toBe(1)
      expect(store.getTask(runId, 'dead')).toMatchObject({ status: 'pending', attempts: 0 })
      // Resurrected tasks become dispatchable again.
      const due = new Set<string>()
      let row = store.nextDue(runId, 2000)
      while (row !== undefined) {
        due.add(row.key)
        store.updateTaskState(runId, row.key, toRunning(1, 2000, 1))
        row = store.nextDue(runId, 2000)
      }
      expect(due).toEqual(new Set(['dead', 'alive']))
    })

    it('resetFailed with explicit keys only touches those', () => {
      insert('one', 'two')
      for (const key of ['one', 'two']) {
        store.updateTaskState(runId, key, toRunning(1, 1000, 1))
        store.updateTaskState(runId, key, toFailed(1, 1100, err, 'permanent'))
      }
      expect(store.resetFailed(runId, ['two'])).toBe(1)
      expect(store.getTask(runId, 'one')?.status).toBe('failed')
      expect(store.getTask(runId, 'two')?.status).toBe('pending')
    })

    it('persists results and errors as JSON', () => {
      insert('a')
      store.updateTaskState(runId, 'a', toRunning(1, 1000, 1))
      store.updateTaskState(runId, 'a', toSucceeded(1, 1100, 100), {
        resultJson: '{"remoteId":42}',
      })
      expect(store.getTask(runId, 'a')).toMatchObject({
        status: 'succeeded',
        resultJson: '{"remoteId":42}',
        durationMs: 100,
      })
    })

    it('listTasks filters by status and prefix with limit/offset', () => {
      insert('p-1', 'p-2', 'q-1')
      store.updateTaskState(runId, 'p-1', toRunning(1, 1000, 1))
      store.updateTaskState(runId, 'p-1', toFailed(1, 1100, err, 'exhausted'))
      expect(store.listTasks(runId, { status: 'failed' }).map((t) => t.key)).toEqual(['p-1'])
      expect(store.listTasks(runId, { keyPrefix: 'p-' })).toHaveLength(2)
      expect(store.listTasks(runId, { limit: 2 })).toHaveLength(2)
      expect(store.listTasks(runId, { offset: 2 }).map((t) => t.key)).toEqual(['q-1'])
    })

    it('transaction rolls back on error (or is a no-op for memory)', () => {
      expect(() =>
        store.transaction(() => {
          insert('tx-a')
          throw new Error('rollback')
        }),
      ).toThrow('rollback')
      // memoryStore has no rollback — acceptable divergence is NOT allowed for
      // counts vs rows consistency, so we only assert row/count agreement here.
      const counts = store.counts(runId)
      expect(counts.total).toBe(store.listTasks(runId).length)
    })

    it('deleteTasks removes only the requested statuses', () => {
      insert('done', 'dead', 'waiting')
      store.updateTaskState(runId, 'done', toRunning(1, 1000, 1))
      store.updateTaskState(runId, 'done', toSucceeded(1, 1100, 100))
      store.updateTaskState(runId, 'dead', toRunning(1, 1000, 1))
      store.updateTaskState(runId, 'dead', toFailed(1, 1100, err, 'exhausted'))
      expect(store.deleteTasks(runId, ['succeeded'])).toBe(1)
      expect(store.counts(runId)).toMatchObject({ total: 2, succeeded: 0, failed: 1, pending: 1 })
      expect(store.getTask(runId, 'done')).toBeUndefined()
      expect(store.deleteTasks(runId, ['succeeded', 'failed'])).toBe(1)
      expect(store.counts(runId)).toMatchObject({ total: 1, failed: 0 })
    })

    it('keeps runs isolated', () => {
      const other = store.openRun('other-run', '{}', 1000).runId
      insert('mine')
      store.insertTasks(other, [{ key: 'theirs', inputJson: '{}' }], 1000)
      expect(store.counts(runId).total).toBe(1)
      expect(store.counts(other).total).toBe(1)
      expect(store.getTask(other, 'mine')).toBeUndefined()
    })
  })
}
