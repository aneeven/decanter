import pc from 'picocolors'

import { formatCount, progress } from '../../dashboard/format.ts'
import { openDb, printJson, relativeTime, resolveRun } from '../context.ts'

export type StatusOptions = { run?: string; json?: boolean }

export function statusCommand(dbPath: string, options: StatusOptions): void {
  const store = openDb(dbPath)
  try {
    const run = resolveRun(store, options.run, options.json === true)
    const counts = store.counts(run.id)
    if (options.json === true) {
      printJson({
        run: { id: run.id, name: run.name, status: run.status, updatedAt: run.updatedAt },
        counts,
      })
      return
    }
    const { percent } = progress(counts)
    const statusColor =
      run.status === 'completed' || run.status === 'running'
        ? pc.green
        : run.status === 'aborted'
          ? pc.red
          : pc.yellow
    process.stdout.write(
      [
        `${pc.bold(run.name)} — ${statusColor(run.status)} (${percent}%)`,
        `  ${pc.green(`✔ ${formatCount(counts.succeeded)} ok`)}  ` +
          `${counts.failed > 0 ? pc.red(`✖ ${formatCount(counts.failed)} failed`) : pc.dim('✖ 0 failed')}  ` +
          `${counts.scheduled > 0 ? pc.yellow(`↻ ${formatCount(counts.scheduled)} retrying`) : pc.dim('↻ 0 retrying')}  ` +
          `${pc.cyan(`● ${formatCount(counts.running)} running`)}  ` +
          pc.dim(`○ ${formatCount(counts.pending)} pending  (${formatCount(counts.total)} total)`),
        pc.dim(`  updated ${relativeTime(run.updatedAt, Date.now())}`),
        '',
      ].join('\n'),
    )
  } finally {
    store.close()
  }
}
