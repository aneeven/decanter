import pc from 'picocolors'

import { formatCount, formatDuration, formatRate, progress } from './format.ts'

import type { RunEvent } from '../types.ts'
import type { DashboardSource } from './source.ts'

/**
 * Non-TTY fallback: periodic single-line summaries plus terminal-failure
 * lines, suitable for piping to a file or CI logs.
 */

export type PlainLoggerOptions = {
  intervalMs?: number
  write?: (line: string) => void
}

export function attachPlainLogger(
  source: DashboardSource,
  options: PlainLoggerOptions = {},
): () => void {
  const intervalMs = options.intervalMs ?? 2000
  const write = options.write ?? ((line: string) => process.stdout.write(`${line}\n`))

  const statusLine = (): string => {
    const s = source.getSnapshot()
    const { percent } = progress(s.counts)
    const eta = s.etaMs === undefined ? '' : ` eta ${formatDuration(s.etaMs)}`
    return [
      pc.dim(`[${s.name}]`),
      `${percent}%`,
      pc.green(`ok ${formatCount(s.counts.succeeded)}`),
      s.counts.failed > 0 ? pc.red(`failed ${formatCount(s.counts.failed)}`) : null,
      s.counts.scheduled > 0 ? pc.yellow(`retrying ${formatCount(s.counts.scheduled)}`) : null,
      pc.cyan(`running ${s.counts.running}`),
      pc.dim(`pending ${formatCount(s.counts.pending)}`),
      pc.dim(`| ${formatRate(s.throughput.perSecond)}${eta}`),
    ]
      .filter((part): part is string => part !== null)
      .join(' ')
  }

  const interval = setInterval(() => write(statusLine()), intervalMs)

  const unsubscribe = source.subscribe((event: RunEvent) => {
    if (event.type === 'task:failed') {
      write(
        `${pc.red('✖')} ${event.key} failed after ${event.attempts} attempt(s): ${event.error.message}`,
      )
    }
    if (event.type === 'run:completed') {
      const { summary } = event
      write(
        `${pc.green('done:')} ${formatCount(summary.succeeded)} ok, ${formatCount(summary.failed)} failed in ${formatDuration(summary.durationMs)}`,
      )
    }
    if (event.type === 'run:aborted') write(pc.red('run aborted'))
    if (event.type === 'run:completed' || event.type === 'run:aborted') detach()
  })

  const detach = (): void => {
    clearInterval(interval)
    unsubscribe()
  }
  return detach
}
