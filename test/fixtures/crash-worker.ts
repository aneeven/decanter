import { appendFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

import { createRun } from '../../src/core/run.ts'
import { sqliteStore } from '../../src/store/sqlite.ts'

/**
 * E2E fixture: executes 20 tasks against a SQLite db, appending each key to a
 * ledger file on completion. The parent test SIGKILLs this process mid-run,
 * then re-runs it and asserts resume semantics from the ledger + db.
 */

const [dbPath, ledgerPath] = process.argv.slice(2)
if (!dbPath || !ledgerPath) throw new Error('usage: crash-worker <db> <ledger>')

const run = createRun<{ n: number }, string>({
  name: 'crash-e2e',
  store: sqliteStore(dbPath),
  concurrency: 2,
  handleSignals: false,
  handler: async ({ n }, ctx) => {
    await sleep(30)
    appendFileSync(ledgerPath, `${ctx.key}\n`)
    return `done-${n}`
  },
})

await run.add(Array.from({ length: 20 }, (_, n) => ({ key: `task-${n}`, input: { n } })))
const summary = await run.start()
console.log(JSON.stringify(summary))
