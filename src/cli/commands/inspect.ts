import pc from 'picocolors'

import { formatDuration } from '../../dashboard/format.ts'
import { decode } from '../../store/codec.ts'
import { fail, openDb, printJson, resolveRun } from '../context.ts'

import type { TaskRow } from '../../store/types.ts'
import type { SerializedError, TaskStatus } from '../../types.ts'

export type InspectOptions = {
  run?: string
  status?: string
  key?: string
  errors?: boolean
  limit?: string
  offset?: string
  json?: boolean
}

const TASK_STATUSES: readonly TaskStatus[] = [
  'pending',
  'running',
  'scheduled',
  'succeeded',
  'failed',
]

const rowToJson = (row: TaskRow): Record<string, unknown> => ({
  key: row.key,
  status: row.status,
  attempts: row.attempts,
  input: decode(row.inputJson),
  result: decode(row.resultJson),
  lastError: decode<SerializedError>(row.lastErrorJson),
  nextRunAt: row.nextRunAt,
  createdAt: row.createdAt,
  completedAt: row.completedAt,
  durationMs: row.durationMs,
})

const STATUS_ICON: Record<TaskStatus, string> = {
  pending: pc.dim('○'),
  running: pc.cyan('●'),
  scheduled: pc.yellow('↻'),
  succeeded: pc.green('✔'),
  failed: pc.red('✖'),
}

export function inspectCommand(dbPath: string, options: InspectOptions): void {
  const store = openDb(dbPath)
  try {
    const run = resolveRun(store, options.run, options.json === true)

    if (options.key !== undefined) {
      const task = store.getTask(run.id, options.key)
      if (task === undefined) fail(`no task with key "${options.key}" in run "${run.name}"`)
      printJson(rowToJson(task))
      return
    }

    if (options.status !== undefined && !TASK_STATUSES.includes(options.status as TaskStatus)) {
      fail(`invalid --status "${options.status}" — one of: ${TASK_STATUSES.join(', ')}`)
    }
    const limit = options.limit === undefined ? 50 : Number.parseInt(options.limit, 10)
    const offset = options.offset === undefined ? 0 : Number.parseInt(options.offset, 10)
    if (Number.isNaN(limit) || limit < 1) fail(`invalid --limit "${options.limit}"`)
    if (Number.isNaN(offset) || offset < 0) fail(`invalid --offset "${options.offset}"`)

    const status =
      options.status !== undefined
        ? (options.status as TaskStatus)
        : options.errors === true
          ? 'failed'
          : undefined
    const rows = store.listTasks(run.id, {
      ...(status === undefined ? {} : { status }),
      limit,
      offset,
    })

    if (options.json === true) {
      printJson(rows.map(rowToJson))
      return
    }
    if (rows.length === 0) {
      process.stdout.write(pc.dim('no matching tasks\n'))
      return
    }
    const keyWidth = Math.min(
      32,
      rows.reduce((max, row) => Math.max(max, row.key.length), 0),
    )
    for (const row of rows) {
      const parts = [
        STATUS_ICON[row.status],
        row.key.padEnd(keyWidth),
        pc.dim(`${row.status}`.padEnd(9)),
        pc.dim(`x${row.attempts}`),
      ]
      if (row.status === 'succeeded' && row.durationMs !== null) {
        parts.push(pc.dim(formatDuration(row.durationMs)))
      }
      const error = decode<SerializedError>(row.lastErrorJson)
      if (error !== undefined && (row.status === 'failed' || row.status === 'scheduled')) {
        parts.push((row.status === 'failed' ? pc.red : pc.yellow)(error.message))
      }
      process.stdout.write(`${parts.join('  ')}\n`)
    }
    const counts = store.counts(run.id)
    const shown = status === undefined ? counts.total : counts[status]
    if (shown > offset + rows.length) {
      process.stdout.write(
        pc.dim(`… ${shown - offset - rows.length} more — use --limit/--offset\n`),
      )
    }
  } finally {
    store.close()
  }
}
