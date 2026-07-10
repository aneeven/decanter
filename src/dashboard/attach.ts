import { render } from 'ink'
import { createElement } from 'react'

import { Dashboard } from './app.tsx'
import { attachPlainLogger } from './plain.ts'

import type { DashboardSource } from './source.ts'

export type { DashboardProps } from './app.tsx'
export { Dashboard } from './app.tsx'
export { attachPlainLogger } from './plain.ts'
export type { PlainLoggerOptions } from './plain.ts'
export { createThrottledSource } from './source.ts'
export type { DashboardSource, ThrottledSource } from './source.ts'

export type AttachOptions = {
  /**
   * 'auto' (default): ink dashboard on a TTY, plain line logger otherwise.
   * The DECANTER_UI env var ('ink' | 'plain' | 'off') overrides.
   */
  mode?: 'auto' | 'ink' | 'plain' | 'off'
  /** Hide pause/abort controls. */
  readOnly?: boolean
  /** Plain mode: interval between status lines. Default 2000. */
  intervalMs?: number
}

/**
 * Attach a UI to a run (or any DashboardSource). Returns a detach function.
 * The dashboard auto-detaches when the run completes or aborts.
 */
export function attachDashboard(source: DashboardSource, options: AttachOptions = {}): () => void {
  const envMode = process.env['DECANTER_UI']
  const mode =
    envMode === 'ink' || envMode === 'plain' || envMode === 'off'
      ? envMode
      : (options.mode ?? 'auto')
  const resolved = mode === 'auto' ? (process.stdout.isTTY ? 'ink' : 'plain') : mode

  if (resolved === 'off') return () => {}

  if (resolved === 'plain') {
    const detachOptions = options.intervalMs === undefined ? {} : { intervalMs: options.intervalMs }
    return attachPlainLogger(source, detachOptions)
  }

  const app = render(
    createElement(Dashboard, { source, readOnly: options.readOnly ?? false }),
    { exitOnCtrlC: false }, // SIGINT is the engine's drain/abort protocol
  )

  // Leave the final frame on screen once the run settles.
  const unsubscribe = source.subscribe((event) => {
    if (event.type === 'run:completed' || event.type === 'run:aborted') {
      setTimeout(() => {
        unsubscribe()
        app.unmount()
      }, 120)
    }
  })

  return () => {
    unsubscribe()
    app.unmount()
  }
}
