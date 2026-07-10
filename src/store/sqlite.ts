import { DatabaseSync } from 'node:sqlite'

import { assertTransition } from '../core/transitions.ts'

import type { AddResult, RunStatus, StateCounts, TaskStatus } from '../types.ts'
import type { RunRow, Store, TaskFilter, TaskRow } from './types.ts'

/**
 * SQLite store via node:sqlite — zero native dependencies, synchronous by
 * design (write-ahead transitions with no async gap), WAL mode so a second
 * process (`decanter tail`) can read the db while a run is live.
 */

const SCHEMA_VERSION = 1

const SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL,
  config_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  run_id TEXT NOT NULL,
  key TEXT NOT NULL,
  input_json TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_run_at INTEGER,
  result_json TEXT,
  last_error_json TEXT,
  created_at INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  started_at INTEGER,
  completed_at INTEGER,
  duration_ms INTEGER,
  PRIMARY KEY (run_id, key)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS tasks_by_status ON tasks (run_id, status, next_run_at, seq);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
`

type SqliteTaskRecord = {
  key: string
  input_json: string
  status: string
  attempts: number
  next_run_at: number | null
  result_json: string | null
  last_error_json: string | null
  created_at: number
  started_at: number | null
  completed_at: number | null
  duration_ms: number | null
}

const toTaskRow = (record: SqliteTaskRecord): TaskRow => ({
  key: record.key,
  inputJson: record.input_json,
  status: record.status as TaskStatus,
  attempts: record.attempts,
  nextRunAt: record.next_run_at,
  resultJson: record.result_json,
  lastErrorJson: record.last_error_json,
  createdAt: record.created_at,
  startedAt: record.started_at,
  completedAt: record.completed_at,
  durationMs: record.duration_ms,
})

export function sqliteStore(path: string): Store {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA synchronous = NORMAL')
  db.exec(SCHEMA)
  db.prepare('INSERT OR IGNORE INTO meta (k, v) VALUES (?, ?)').run(
    'schema_version',
    String(SCHEMA_VERSION),
  )

  const statements = {
    getRunByName: db.prepare('SELECT * FROM runs WHERE name = ?'),
    getRunById: db.prepare('SELECT * FROM runs WHERE id = ?'),
    listRuns: db.prepare('SELECT * FROM runs ORDER BY created_at'),
    insertRun: db.prepare(
      'INSERT INTO runs (id, name, status, config_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ),
    updateRunConfig: db.prepare('UPDATE runs SET config_json = ?, updated_at = ? WHERE id = ?'),
    setRunStatus: db.prepare('UPDATE runs SET status = ?, updated_at = ? WHERE id = ?'),
    insertTask: db.prepare(
      `INSERT OR IGNORE INTO tasks (run_id, key, input_json, status, created_at, seq)
       VALUES (?, ?, ?, 'pending', ?, ?)`,
    ),
    maxSeq: db.prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM tasks WHERE run_id = ?'),
    getTask: db.prepare('SELECT * FROM tasks WHERE run_id = ? AND key = ?'),
    updateTask: db.prepare(
      `UPDATE tasks SET status = ?, attempts = ?, next_run_at = ?, result_json = ?,
        last_error_json = ?, started_at = ?, completed_at = ?, duration_ms = ?
       WHERE run_id = ? AND key = ?`,
    ),
    recoverStale: db.prepare(
      `UPDATE tasks SET status = 'pending', attempts = MAX(0, attempts - 1), started_at = NULL
       WHERE run_id = ? AND status = 'running'`,
    ),
    resetFailedAll: db.prepare(
      `UPDATE tasks SET status = 'pending', attempts = 0, completed_at = NULL, duration_ms = NULL
       WHERE run_id = ? AND status = 'failed'`,
    ),
    resetFailedOne: db.prepare(
      `UPDATE tasks SET status = 'pending', attempts = 0, completed_at = NULL, duration_ms = NULL
       WHERE run_id = ? AND key = ? AND status = 'failed'`,
    ),
    dueScheduled: db.prepare(
      `SELECT * FROM tasks WHERE run_id = ? AND status = 'scheduled' AND next_run_at <= ?
       ORDER BY next_run_at, seq LIMIT 1`,
    ),
    firstPending: db.prepare(
      `SELECT * FROM tasks WHERE run_id = ? AND status = 'pending' ORDER BY seq LIMIT 1`,
    ),
    nextScheduledAt: db.prepare(
      `SELECT MIN(next_run_at) AS at FROM tasks WHERE run_id = ? AND status = 'scheduled'`,
    ),
    counts: db.prepare('SELECT status, COUNT(*) AS n FROM tasks WHERE run_id = ? GROUP BY status'),
  }

  const runRowFrom = (record: Record<string, unknown>): RunRow => ({
    id: record.id as string,
    name: record.name as string,
    status: record.status as RunStatus,
    configJson: record.config_json as string,
    createdAt: record.created_at as number,
    updatedAt: record.updated_at as number,
  })

  let inTransaction = false
  const transaction = <T>(fn: () => T): T => {
    if (inTransaction) return fn()
    inTransaction = true
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    } finally {
      inTransaction = false
    }
  }

  return {
    openRun(name, configJson, now) {
      const existing = statements.getRunByName.get(name) as Record<string, unknown> | undefined
      if (existing !== undefined) {
        const row = runRowFrom(existing)
        const configChanged = row.configJson !== configJson
        statements.updateRunConfig.run(configJson, now, row.id)
        return { runId: row.id, existing: true, configChanged }
      }
      const id = crypto.randomUUID()
      statements.insertRun.run(id, name, 'idle', configJson, now, now)
      return { runId: id, existing: false, configChanged: false }
    },

    setRunStatus(runId, status, now) {
      statements.setRunStatus.run(status, now, runId)
    },

    getRun(runId) {
      const record = statements.getRunById.get(runId) as Record<string, unknown> | undefined
      return record === undefined ? undefined : runRowFrom(record)
    },

    listRuns() {
      return (statements.listRuns.all() as Array<Record<string, unknown>>).map(runRowFrom)
    },

    insertTasks(runId, tasks, now) {
      return transaction(() => {
        let seq = (statements.maxSeq.get(runId) as { max_seq: number }).max_seq
        const result: AddResult = { added: 0, skipped: 0 }
        for (const task of tasks) {
          seq += 1
          const { changes } = statements.insertTask.run(runId, task.key, task.inputJson, now, seq)
          if (changes > 0) result.added += 1
          else {
            result.skipped += 1
            seq -= 1
          }
        }
        return result
      })
    },

    updateTaskState(runId, key, state, extra) {
      const record = statements.getTask.get(runId, key) as SqliteTaskRecord | undefined
      if (record === undefined) throw new Error(`unknown task "${key}" in run "${runId}"`)
      const existing = toTaskRow(record)
      assertTransition(existing.status, state.status, key)

      let attempts = extra?.attempts ?? existing.attempts
      let nextRunAt: number | null = null
      let resultJson = existing.resultJson
      let lastErrorJson = existing.lastErrorJson
      let startedAt = existing.startedAt
      let completedAt = existing.completedAt
      let durationMs = existing.durationMs

      switch (state.status) {
        case 'pending':
          break
        case 'running':
          attempts = state.attempt
          startedAt = state.startedAt
          break
        case 'scheduled':
          attempts = state.attempt
          nextRunAt = state.nextRunAt
          lastErrorJson = JSON.stringify(state.lastError)
          break
        case 'succeeded':
          attempts = state.attempts
          completedAt = state.completedAt
          durationMs = state.durationMs
          if (extra?.resultJson !== undefined) resultJson = extra.resultJson
          break
        case 'failed':
          attempts = state.attempts
          completedAt = state.failedAt
          lastErrorJson = JSON.stringify(state.lastError)
          break
      }

      statements.updateTask.run(
        state.status,
        attempts,
        nextRunAt,
        resultJson,
        lastErrorJson,
        startedAt,
        completedAt,
        durationMs,
        runId,
        key,
      )
    },

    recoverStaleRunning(runId) {
      return Number(statements.recoverStale.run(runId).changes)
    },

    resetFailed(runId, keys) {
      if (keys === undefined) return Number(statements.resetFailedAll.run(runId).changes)
      return transaction(() => {
        let reset = 0
        for (const key of keys) reset += Number(statements.resetFailedOne.run(runId, key).changes)
        return reset
      })
    },

    hasDue(runId, now) {
      if (statements.dueScheduled.get(runId, now) !== undefined) return true
      return statements.firstPending.get(runId) !== undefined
    },

    nextDue(runId, now) {
      const scheduled = statements.dueScheduled.get(runId, now) as SqliteTaskRecord | undefined
      if (scheduled !== undefined) return toTaskRow(scheduled)
      const pending = statements.firstPending.get(runId) as SqliteTaskRecord | undefined
      return pending === undefined ? undefined : toTaskRow(pending)
    },

    nextScheduledAt(runId) {
      const record = statements.nextScheduledAt.get(runId) as { at: number | null } | undefined
      return record?.at ?? null
    },

    counts(runId) {
      const counts: StateCounts = {
        pending: 0,
        running: 0,
        scheduled: 0,
        succeeded: 0,
        failed: 0,
        total: 0,
      }
      for (const record of statements.counts.all(runId) as Array<{
        status: TaskStatus
        n: number
      }>) {
        counts[record.status] = record.n
        counts.total += record.n
      }
      return counts
    },

    getTask(runId, key) {
      const record = statements.getTask.get(runId, key) as SqliteTaskRecord | undefined
      return record === undefined ? undefined : toTaskRow(record)
    },

    listTasks(runId, filter?: TaskFilter) {
      const clauses = ['run_id = ?']
      const params: Array<string | number> = [runId]
      if (filter?.status !== undefined) {
        clauses.push('status = ?')
        params.push(filter.status)
      }
      if (filter?.keyPrefix !== undefined) {
        // Bracket-escape GLOB metacharacters so the prefix matches literally,
        // matching the memory store's String.startsWith semantics.
        clauses.push("key GLOB ? || '*'")
        params.push(filter.keyPrefix.replace(/[*?[]/g, (char) => `[${char}]`))
      }
      const direction = filter?.order === 'desc' ? 'DESC' : 'ASC'
      let sql = `SELECT * FROM tasks WHERE ${clauses.join(' AND ')} ORDER BY seq ${direction}`
      if (filter?.limit !== undefined) {
        sql += ' LIMIT ?'
        params.push(filter.limit)
      }
      if (filter?.offset !== undefined) {
        sql += filter.limit === undefined ? ' LIMIT -1 OFFSET ?' : ' OFFSET ?'
        params.push(filter.offset)
      }
      const records = db.prepare(sql).all(...params) as unknown as SqliteTaskRecord[]
      return records.map(toTaskRow)
    },

    deleteTasks(runId, statuses) {
      if (statuses.length === 0) return 0
      const placeholders = statuses.map(() => '?').join(', ')
      const result = db
        .prepare(`DELETE FROM tasks WHERE run_id = ? AND status IN (${placeholders})`)
        .run(runId, ...statuses)
      return Number(result.changes)
    },

    transaction,

    close() {
      db.close()
    },
  } satisfies Store
}
