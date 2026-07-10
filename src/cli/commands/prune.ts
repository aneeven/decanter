import { confirm, isCancel } from '@clack/prompts'
import pc from 'picocolors'

import { openDb, printJson, resolveRun } from '../context.ts'

import type { TaskStatus } from '../../types.ts'

export type PruneOptions = { run?: string; keepFailed?: boolean; yes?: boolean; json?: boolean }

export async function pruneCommand(dbPath: string, options: PruneOptions): Promise<void> {
  const store = openDb(dbPath)
  try {
    const run = resolveRun(store, options.run, options.json === true)
    const counts = store.counts(run.id)
    const statuses: TaskStatus[] =
      options.keepFailed === true ? ['succeeded'] : ['succeeded', 'failed']
    const target = counts.succeeded + (options.keepFailed === true ? 0 : counts.failed)

    if (target === 0) {
      if (options.json === true) printJson({ deleted: 0 })
      else process.stdout.write(pc.dim('nothing to prune\n'))
      return
    }

    if (options.yes !== true) {
      const answer = await confirm({
        message: `Delete ${target} terminal task row(s) from "${run.name}"? (results are lost)`,
      })
      if (isCancel(answer) || answer !== true) {
        process.stdout.write(pc.dim('aborted\n'))
        return
      }
    }

    const deleted = store.deleteTasks(run.id, statuses)
    if (options.json === true) printJson({ deleted })
    else process.stdout.write(`${pc.green('✔')} deleted ${deleted} task row(s)\n`)
  } finally {
    store.close()
  }
}
