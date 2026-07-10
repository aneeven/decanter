import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { toFailed, toRunning, toSucceeded } from '../src/core/transitions.ts'
import { sqliteStore } from '../src/store/sqlite.ts'

/**
 * Exercises the built bin (dist/src/cli/main.js) against a fixture db.
 * Skipped when dist is missing — run `npm run build` first.
 */

const bin = join(import.meta.dirname, '..', 'dist', 'src', 'cli', 'main.js')
const hasBuild = existsSync(bin)

describe.skipIf(!hasBuild)('decanter CLI (built bin)', () => {
  let dir: string
  let dbPath: string

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'decanter-cli-'))
    dbPath = join(dir, 'fixture.db')
    const store = sqliteStore(dbPath)
    const { runId } = store.openRun('cli-fixture', '{"concurrency":4}', 1000)
    store.insertTasks(
      runId,
      Array.from({ length: 6 }, (_, i) => ({ key: `t-${i}`, inputJson: `{"n":${i}}` })),
      1000,
    )
    for (const key of ['t-0', 't-1', 't-2']) {
      store.updateTaskState(runId, key, toRunning(1, 1000, 1))
      store.updateTaskState(runId, key, toSucceeded(1, 1500, 500), { resultJson: '"ok"' })
    }
    store.updateTaskState(runId, 't-3', toRunning(1, 1000, 1))
    store.updateTaskState(
      runId,
      't-3',
      toFailed(2, 1600, { name: 'Error', message: 'HTTP 503 upstream sad' }, 'exhausted'),
    )
    store.setRunStatus(runId, 'completed', 2000)
    store.close()
  })

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const run = (...args: string[]): string =>
    execFileSync(process.execPath, [bin, ...args], { encoding: 'utf8' })

  it('status --json reports run and counts', () => {
    const output = JSON.parse(run('status', dbPath, '--json')) as {
      run: { name: string; status: string }
      counts: Record<string, number>
    }
    expect(output.run).toMatchObject({ name: 'cli-fixture', status: 'completed' })
    expect(output.counts).toMatchObject({ succeeded: 3, failed: 1, pending: 2, total: 6 })
  })

  it('inspect --errors --json lists failed tasks with errors', () => {
    const rows = JSON.parse(run('inspect', dbPath, '--errors', '--json')) as Array<{
      key: string
      status: string
      lastError: { message: string }
    }>
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ key: 't-3', status: 'failed' })
    expect(rows[0]!.lastError.message).toContain('HTTP 503')
  })

  it('inspect --key shows one task in detail', () => {
    const task = JSON.parse(run('inspect', dbPath, '--key', 't-0', '--json')) as {
      key: string
      result: string
      input: { n: number }
    }
    expect(task).toMatchObject({ key: 't-0', result: 'ok', input: { n: 0 } })
  })

  it('export produces jsonl and csv', () => {
    const jsonl = run('export', dbPath, '--status', 'succeeded')
    const lines = jsonl.trim().split('\n')
    expect(lines).toHaveLength(3)
    expect(JSON.parse(lines[0]!)).toMatchObject({ key: 't-0', status: 'succeeded' })

    const csv = run('export', dbPath, '--format', 'csv', '--fields', 'key,status,error')
    expect(csv).toContain('key,status,error')
    expect(csv).toContain('t-3,failed,HTTP 503 upstream sad')
  })

  it('retry-failed --yes resets failed tasks and is scriptable', () => {
    const result = JSON.parse(run('retry-failed', dbPath, '--yes', '--json')) as { reset: number }
    expect(result.reset).toBe(1)
    const status = JSON.parse(run('status', dbPath, '--json')) as {
      counts: { failed: number; pending: number }
    }
    expect(status.counts).toMatchObject({ failed: 0, pending: 3 })
  })

  it('prune --yes deletes terminal rows', () => {
    const result = JSON.parse(run('prune', dbPath, '--yes', '--json')) as { deleted: number }
    expect(result.deleted).toBe(3) // the succeeded rows; failed was reset above
    const status = JSON.parse(run('status', dbPath, '--json')) as { counts: { total: number } }
    expect(status.counts.total).toBe(3)
  })

  it('fails loudly on a missing db or unknown run', () => {
    expect(() => run('status', join(dir, 'nope.db'))).toThrow(/database not found/)
    expect(() => run('status', dbPath, '--run', 'ghost')).toThrow(/no run named/)
  })

  it('does not print the sqlite ExperimentalWarning', () => {
    const result = spawnSync(process.execPath, [bin, 'status', dbPath], { encoding: 'utf8' })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('cli-fixture')
    expect(result.stderr).not.toContain('ExperimentalWarning')
  })
})
