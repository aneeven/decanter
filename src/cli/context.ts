import { existsSync } from 'node:fs'
import pc from 'picocolors'

import { serializeError } from '../core/errors.ts'
import { sqliteStore } from '../store/sqlite.ts'

import type { RunRow, Store } from '../store/types.ts'

export function fail(message: string): never {
  process.stderr.write(`${pc.red('error:')} ${message}\n`)
  process.exit(1)
}

export function openDb(path: string): Store {
  if (!existsSync(path)) fail(`database not found: ${path}`)
  try {
    return sqliteStore(path)
  } catch (error) {
    fail(`could not open ${path}: ${serializeError(error).message}`)
  }
}

/**
 * Pick the run to operate on: by --run name, the only run, or the most
 * recently updated one (with a note so the choice is visible).
 */
export function resolveRun(store: Store, name: string | undefined, quiet: boolean): RunRow {
  const runs = store.listRuns()
  if (runs.length === 0) fail('this database contains no runs')
  if (name !== undefined) {
    const found = runs.find((run) => run.name === name)
    if (!found) {
      fail(`no run named "${name}" — available: ${runs.map((run) => run.name).join(', ')}`)
    }
    return found
  }
  if (runs.length === 1) return runs[0]!
  const latest = [...runs].sort((a, b) => b.updatedAt - a.updatedAt)[0]!
  if (!quiet) {
    process.stderr.write(
      pc.dim(`(${runs.length} runs in db — using most recent "${latest.name}"; pick with --run)\n`),
    )
  }
  return latest
}

export function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
}

export function relativeTime(fromMs: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.round((nowMs - fromMs) / 1000))
  if (diffSec < 60) return `${diffSec}s ago`
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h ago`
  return `${Math.floor(diffSec / 86_400)}d ago`
}
