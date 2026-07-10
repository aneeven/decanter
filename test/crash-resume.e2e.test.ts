import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { sqliteStore } from '../src/store/sqlite.ts'

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'crash-worker.ts')

const ledgerKeys = (path: string): string[] =>
  existsSync(path)
    ? readFileSync(path, 'utf8')
        .split('\n')
        .filter((line) => line.length > 0)
    : []

describe('crash/resume E2E', () => {
  let dir: string
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'decanter-e2e-'))
  })
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('a SIGKILLed run resumes with completed work skipped', { timeout: 30_000 }, async () => {
    const dbPath = join(dir, 'run.db')
    const ledger1 = join(dir, 'ledger-phase1.log')
    const ledger2 = join(dir, 'ledger-phase2.log')

    // Phase 1: run and SIGKILL once at least 6 tasks completed.
    const child = spawn(process.execPath, [fixture, dbPath, ledger1], { stdio: 'pipe' })
    const stderr: string[] = []
    child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk.toString()))
    const killed = new Promise<void>((resolve) => child.on('exit', () => resolve()))

    const deadline = Date.now() + 20_000
    for (;;) {
      if (ledgerKeys(ledger1).length >= 6) break
      if (child.exitCode !== null) {
        throw new Error(`worker exited early: ${stderr.join('')}`)
      }
      if (Date.now() > deadline) throw new Error(`worker made no progress: ${stderr.join('')}`)
      await sleep(10)
    }
    child.kill('SIGKILL')
    await killed

    // Inspect the ledger DB state at the moment of death.
    const store = sqliteStore(dbPath)
    const opened = store.openRun('crash-e2e', '{}', Date.now())
    const runId = opened.runId
    expect(opened.existing).toBe(true)
    const midCounts = store.counts(runId)
    const succeededAtCrash = new Set(
      store.listTasks(runId, { status: 'succeeded' }).map((t) => t.key),
    )
    store.close()
    expect(midCounts.succeeded).toBeGreaterThanOrEqual(6)
    expect(midCounts.succeeded).toBeLessThan(20)

    // Phase 2: rerun the exact same script — this IS resume.
    const resumed = spawn(process.execPath, [fixture, dbPath, ledger2], { stdio: 'pipe' })
    const out: string[] = []
    const errs: string[] = []
    resumed.stdout?.on('data', (chunk: Buffer) => out.push(chunk.toString()))
    resumed.stderr?.on('data', (chunk: Buffer) => errs.push(chunk.toString()))
    const exitCode = await new Promise<number | null>((resolve) =>
      resumed.on('exit', (code) => resolve(code)),
    )
    expect(exitCode, errs.join('')).toBe(0)

    // Every key is succeeded exactly once in the ledger DB.
    const after = sqliteStore(dbPath)
    const finalCounts = after.counts(runId)
    after.close()
    expect(finalCounts).toMatchObject({ succeeded: 20, pending: 0, running: 0, failed: 0 })

    // Phase 2 executed exactly the tasks that were NOT recorded succeeded —
    // completed work is never re-run.
    const phase2 = new Set(ledgerKeys(ledger2))
    const expected = new Set(
      Array.from({ length: 20 }, (_, n) => `task-${n}`).filter((k) => !succeededAtCrash.has(k)),
    )
    expect(phase2).toEqual(expected)

    // The reported summary covers the whole run.
    const summary = JSON.parse(out.join('')) as { total: number; succeeded: number }
    expect(summary).toMatchObject({ total: 20, succeeded: 20 })
  })
})
