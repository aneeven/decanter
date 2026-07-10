import { decode } from '../../store/codec.ts'
import { fail, openDb, resolveRun } from '../context.ts'

import type { TaskRow } from '../../store/types.ts'
import type { SerializedError, TaskStatus } from '../../types.ts'

export type ExportOptions = {
  run?: string
  status?: string
  format?: string
  fields?: string
}

const ALL_FIELDS = [
  'key',
  'status',
  'attempts',
  'input',
  'result',
  'error',
  'durationMs',
  'createdAt',
  'completedAt',
] as const

type Field = (typeof ALL_FIELDS)[number]

const fieldValue = (row: TaskRow, field: Field): unknown => {
  switch (field) {
    case 'key':
      return row.key
    case 'status':
      return row.status
    case 'attempts':
      return row.attempts
    case 'input':
      return decode(row.inputJson)
    case 'result':
      return decode(row.resultJson)
    case 'error':
      return decode<SerializedError>(row.lastErrorJson)?.message
    case 'durationMs':
      return row.durationMs
    case 'createdAt':
      return row.createdAt
    case 'completedAt':
      return row.completedAt
  }
}

const csvCell = (value: unknown): string => {
  if (value === undefined || value === null) return ''
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value)
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export function exportCommand(dbPath: string, options: ExportOptions): void {
  const store = openDb(dbPath)
  try {
    const run = resolveRun(store, options.run, true)
    const format = options.format ?? 'jsonl'
    if (!['json', 'jsonl', 'csv'].includes(format)) {
      fail(`invalid --format "${format}" — one of: json, jsonl, csv`)
    }
    const fields: Field[] =
      options.fields === undefined
        ? ['key', 'status', 'attempts', 'result', 'error', 'durationMs']
        : (options.fields.split(',').map((field) => {
            const trimmed = field.trim() as Field
            if (!ALL_FIELDS.includes(trimmed)) {
              fail(`unknown field "${trimmed}" — one of: ${ALL_FIELDS.join(', ')}`)
            }
            return trimmed
          }) as Field[])

    const rows = store.listTasks(run.id, {
      ...(options.status === undefined ? {} : { status: options.status as TaskStatus }),
    })
    const records = rows.map((row) =>
      Object.fromEntries(fields.map((field) => [field, fieldValue(row, field)])),
    )

    const out = process.stdout
    if (format === 'json') {
      out.write(`${JSON.stringify(records, null, 2)}\n`)
    } else if (format === 'jsonl') {
      for (const record of records) out.write(`${JSON.stringify(record)}\n`)
    } else {
      out.write(`${fields.join(',')}\n`)
      for (const record of records) {
        out.write(`${fields.map((field) => csvCell(record[field])).join(',')}\n`)
      }
    }
  } finally {
    store.close()
  }
}
