import { confirm, isCancel } from '@clack/prompts'
import pc from 'picocolors'

import { decode } from '../../store/codec.ts'
import { openDb, printJson, resolveRun } from '../context.ts'

import type { SerializedError } from '../../types.ts'

export type RetryFailedOptions = { run?: string; filter?: string; yes?: boolean; json?: boolean }

export async function retryFailedCommand(
  dbPath: string,
  options: RetryFailedOptions,
): Promise<void> {
  const store = openDb(dbPath)
  try {
    const run = resolveRun(store, options.run, options.json === true)
    const failed = store.listTasks(run.id, { status: 'failed' })
    const matching =
      options.filter === undefined
        ? failed
        : failed.filter((row) => {
            const error = decode<SerializedError>(row.lastErrorJson)
            return error !== undefined && error.message.includes(options.filter!)
          })

    if (matching.length === 0) {
      if (options.json === true) printJson({ reset: 0 })
      else process.stdout.write(pc.dim('no matching failed tasks\n'))
      return
    }

    if (options.yes !== true) {
      const answer = await confirm({
        message: `Reset ${matching.length} failed task(s) in "${run.name}" back to pending?`,
      })
      if (isCancel(answer) || answer !== true) {
        process.stdout.write(pc.dim('aborted\n'))
        return
      }
    }

    const reset = store.resetFailed(
      run.id,
      matching.map((row) => row.key),
    )
    if (options.json === true) {
      printJson({ reset })
      return
    }
    process.stdout.write(
      `${pc.green('✔')} reset ${reset} task(s) to pending — re-run your script to process them\n`,
    )
  } finally {
    store.close()
  }
}
