# decanter

A modern, functional task-execution engine for local batch API work — queues, concurrency, rate limits, retries, crash-safe persistence, idempotency, and a live terminal dashboard.

Built for the script you write every few weeks: _iterate over N items, call an API for each, don't melt the other system, survive Ctrl-C, and actually see what's happening._

```
╭──────────────────────────────────────────────────────────────────────╮
│ sync-products ── ● running                  elapsed 02:41 · eta 05:12 │
│                                                                       │
│ ████████████████████░░░░░░░░░░░░░░░░░░░░  2,318 / 5,000  46%          │
│                                                                       │
│ ✔ 2,281 ok   ✖ 4 failed   ↻ 3 retrying   ● 8 running   ○ 2,704 pending│
│                                                                       │
│ 4.9/s  ▂▃▅▆▅▆▇▆▇█▇▆▇▆▅▆▇▆▇▇   limit 5/s · concurrency 8/8            │
│                                                                       │
│ workers                                                               │
│ #1 ● prod-4021  1.2s              #5 ● prod-4025  0.3s                │
│ #2 ● prod-4022  0.8s              #6 ● prod-4026  2.1s  attempt 2     │
│                                                                       │
│ recent errors                                                         │
│ 12:03:41  prod-3990  2  HTTP 503 Service Unavailable      → retry     │
│ 12:03:12  prod-3712  3  ETIMEDOUT api.example.com         ✖ dead      │
│                                                                       │
│ [p] pause · [a] abort · [e] errors · [q] quit ui                      │
╰──────────────────────────────────────────────────────────────────────╯
```

## Quick start

```ts
import { createRun, exponential, sqliteStore } from '@aneeven/decanter'
import { attachDashboard } from '@aneeven/decanter/dashboard'

const run = createRun<Product, { remoteId: string }>({
  name: 'sync-products', // resume identity inside the db
  store: sqliteStore('./sync.db'), // omit for an ephemeral in-memory run
  concurrency: 8,
  rate: { perSecond: 5, burst: 5 },
  retry: {
    maxAttempts: 3,
    backoff: exponential({ baseMs: 1_000, maxMs: 30_000, jitter: 'full' }),
    retryIf: (err) => !(err instanceof ApiError) || err.status >= 500 || err.status === 429,
  },
  timeoutMs: 60_000, // per attempt; fires ctx.signal
  handler: async (product, ctx) => {
    const res = await api.upsert(product, { signal: ctx.signal })
    return { remoteId: res.id }
  },
})

await run.add(products.map((p) => ({ key: p.id, input: p }))) // dedup by key
attachDashboard(run) // TTY → live dashboard; piped → plain lines

const summary = await run.start()
console.log(`${summary.succeeded} ok, ${summary.failed} failed`)
```

**Re-running this script after a Ctrl-C or crash _is_ resume.** Same db + same run name: `add()` skips keys that already succeeded, orphaned in-flight tasks are recovered, and only unfinished work runs.

## Why

Every locally-run batch job against an API grows the same needs — retries, a queue, rate limits, persistence, idempotency, some concurrency — and the same blind spot: no visibility until you bolt on logging you'll delete tomorrow. decanter packages the engine _and_ the visibility, library-first:

- **Core is UI-free.** `import '@aneeven/decanter'` never loads React or ink. The dashboard consumes the same public `subscribe()`/`getSnapshot()` API a web UI could.
- **Functional style.** Factories and closures, frozen config, pure scheduler/transition/metrics functions, states as discriminated unions. No classes to subclass, no globals.
- **Zero native deps.** Persistence is `node:sqlite` (built into Node ≥ 24) behind a small `Store` interface (`memoryStore()` included, bring your own if you like).
- **Honest semantics.** Execution is at-least-once: every state transition is written to SQLite _before_ the engine acts on it, so a crash can only ever re-run work, never lose it. Give tasks stable keys and idempotent handlers.

## Features

### Concurrency + rate limiting

```ts
concurrency: 8,
rate: { perSecond: 5, burst: 10 },        // token bucket
rate: { minDelayMs: 200 },                // minimum delay between dispatches
rate: { reservoir: { size: 1000, refresh: { everyMs: 3600_000 } } }, // finite quota
rate: [myCustomLimiter],                  // Limiter = { reserve(now) } — two functions
```

Limiters compose (all must allow a dispatch) and **retries pass through the same limiters** as fresh tasks.

### Retries

```ts
retry: {
  maxAttempts: 4,
  backoff: exponential({ baseMs: 500, maxMs: 30_000, jitter: 'full' }), // or fixed(), linear()
  retryIf: (err) => isTransient(err),
  onRetry: ({ key, attempt, delayMs }) => {},
}
```

- `throw new PermanentError('bad payload')` — skip remaining retries.
- `throw new RetryAfterError(5000)` — honor an HTTP `Retry-After`, overriding backoff.
- Retry delays are **persisted as absolute times** — a crash mid-backoff resumes correctly.
- Exhausted tasks stay queryable in the db (the tasks table _is_ the dead-letter queue).

### Ctrl-C protocol

1st SIGINT → stop dispatching, let in-flight finish, flush, resolve (resumable). 2nd → abort in-flight (tasks revert to pending, the interrupted attempt isn't counted). 3rd → hard exit. Disable with `handleSignals: false`.

### Observability

```ts
run.subscribe((event) => {}) // seq-numbered deltas: task:started, task:failed, …
run.getSnapshot() // counts, workers, throughput, ETA, recent errors
for await (const result of run.results()) {
} // terminal results, completion order
```

## The CLI

The dashboard renders in-process (your script owns the handler). The `decanter` bin is the operations companion for the `.db` artifact:

```bash
decanter status  ./sync.db --json
decanter inspect ./sync.db --errors            # or --status scheduled, --key prod-42
decanter retry-failed ./sync.db --filter "503" # failed → pending, then re-run your script
decanter export  ./sync.db --status failed --format csv --fields key,attempts,error
decanter tail    ./sync.db                     # live read-only dashboard from another terminal
decanter prune   ./sync.db --keep-failed      # shrink the db
```

Every read/write command takes `--json` for scripting. `tail` works against a **live run** in another process (SQLite WAL).

## API sketch

```ts
createRun(config): Run
  config: { name, handler, store?, concurrency?, rate?, retry?, timeoutMs?,
            storeResults?, handleSignals?, retryFailed?, clock? }

run.add(tasks)      // Promise<{ added, skipped }> — insert-or-ignore by key
run.start()         // Promise<RunSummary> — resolves when drained
run.pause() / run.resume() / run.abort(reason?)
run.results()       // AsyncIterable<TaskResult>
run.collect()       // Promise<Map<key, TaskResult>>
run.getSnapshot()   // RunSnapshot
run.subscribe(fn)   // () => void

handler(input, ctx) // ctx: { key, attempt, maxAttempts, signal, logger }
```

`ctx.logger` routes to the event stream (visible in the dashboard), not the console.

## Requirements

- Node ≥ 24.11 (for `node:sqlite`). The engine silences its ExperimentalWarning only in the CLI; in your own script you may see it once.
- ESM only.

## Development

```bash
nvm use            # v24.11.1
pnpm install
pnpm test          # vitest — unit, engine, store conformance, crash/resume E2E, TUI, CLI
pnpm build         # tsc → dist/
pnpm tsx examples/demo.ts  # the money screenshot, with a fake flaky API
```

## Design notes

- All engine timing flows through an injectable `Clock` — tests advance time deterministically, no fake-timer framework required.
- The scheduler is one pure function `(view, now) → action`; the shell executes actions and arms exactly one timer.
- Stores are synchronous by contract: transitions are write-ahead with no async gap for a crash to slip through.
- `decanter tail` renders the exact same `<Dashboard/>` component from a store-polling source — the forcing function that keeps the UI decoupled from the engine.
