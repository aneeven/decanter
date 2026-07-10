/**
 * Demo: 300 tasks against a fake flaky API — ~12% transient failures, ~2%
 * permanent, occasional slow calls. Run it, Ctrl-C it, run it again: resume
 * just works.
 *
 *   npx tsx examples/demo.ts
 *   DECANTER_UI=plain npx tsx examples/demo.ts   # force the non-TTY logger
 */
import { setTimeout as sleep } from 'node:timers/promises'

import { attachDashboard } from '../src/dashboard/attach.ts'
import { createRun, exponential, PermanentError, sqliteStore } from '../src/index.ts'

const fakeApi = async (sku: string, signal: AbortSignal): Promise<{ id: string }> => {
  await sleep(50 + Math.random() * 400, undefined, { signal })
  const roll = Math.random()
  if (roll < 0.12) throw new Error(`HTTP 503 Service Unavailable (${sku})`)
  if (roll < 0.14) throw new PermanentError(`HTTP 400 Bad Request (${sku})`)
  return { id: `remote-${sku}` }
}

const run = createRun<{ sku: string }, { remoteId: string }>({
  name: 'demo-catalog-sync',
  store: sqliteStore(new URL('./demo.db', import.meta.url).pathname),
  concurrency: 8,
  rate: { perSecond: 25, burst: 10 },
  retry: {
    maxAttempts: 4,
    backoff: exponential({ baseMs: 500, maxMs: 5_000, jitter: 'full' }),
  },
  timeoutMs: 10_000,
  handler: async ({ sku }, ctx) => {
    const result = await fakeApi(sku, ctx.signal)
    return { remoteId: result.id }
  },
})

await run.add(
  Array.from({ length: 300 }, (_, i) => {
    const sku = `sku-${String(i).padStart(4, '0')}`
    return { key: sku, input: { sku } }
  }),
)

attachDashboard(run)
const summary = await run.start()
process.exitCode = summary.failed > 0 ? 1 : 0
