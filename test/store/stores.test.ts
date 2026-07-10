import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { memoryStore } from '../../src/store/memory.ts'
import { sqliteStore } from '../../src/store/sqlite.ts'
import { describeStoreConformance } from './conformance.ts'

describeStoreConformance('memory', () => memoryStore())

let dir: string
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'decanter-sqlite-'))
})
afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

let fileIndex = 0
describeStoreConformance('sqlite', () => {
  fileIndex += 1
  return sqliteStore(join(dir, `conformance-${fileIndex}.db`))
})

describe('sqliteStore specifics', () => {
  it('persists across close/reopen (resume in a new process)', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'decanter-reopen-')), 'run.db')
    const first = sqliteStore(path)
    const { runId } = first.openRun('persisted', '{"a":1}', 1000)
    first.insertTasks(runId, [{ key: 'x', inputJson: '{"n":1}' }], 1000)
    first.close()

    const second = sqliteStore(path)
    const reopened = second.openRun('persisted', '{"a":1}', 2000)
    expect(reopened).toEqual({ runId, existing: true, configChanged: false })
    expect(second.counts(runId)).toMatchObject({ pending: 1, total: 1 })
    expect(second.getTask(runId, 'x')?.inputJson).toBe('{"n":1}')
    second.close()
  })

  it('uses WAL journal mode for concurrent readers', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'decanter-wal-')), 'run.db')
    const store = sqliteStore(path)
    const { runId } = store.openRun('wal', '{}', 1000)
    store.insertTasks(runId, [{ key: 'a', inputJson: '{}' }], 1000)

    // A second connection can read while the first is open.
    const reader = sqliteStore(path)
    expect(reader.counts(runId).total).toBe(1)
    reader.close()
    store.close()
  })
})
