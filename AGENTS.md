# AGENTS.md

Guidance for AI coding agents (and humans) working in this repo.

## What this is

**decanter** — a functional task-execution engine for local batch API work:
queues, concurrency, rate limits, retries, crash-safe persistence, idempotency,
and a live terminal dashboard. Published as an npm library (`.`), a dashboard
subpath (`./dashboard`), and a `decanter` CLI.

## Setup

- **Node:** `>=24.11.0` (uses the built-in `node:sqlite`). Use `nvm use` — the
  version is pinned in `.nvmrc`.
- **Package manager:** **pnpm** (pinned via `packageManager` in `package.json`).
  Do not use npm or yarn; do not commit a `package-lock.json`.

```bash
pnpm install
```

## Commands

```bash
pnpm build         # tsc → dist/ (uses tsconfig.build.json)
pnpm test          # vitest run — unit, engine, store conformance, crash/resume E2E, TUI, CLI
pnpm run check-types  # tsc --noEmit
pnpm run lint      # eslint ./src, zero warnings allowed
pnpm run format    # prettier --write .
pnpm run format:check
```

Run `pnpm run check-types && pnpm run lint && pnpm test` before proposing a change as done.

## Conventions

- **ESM + TypeScript, `.ts` import specifiers.** Relative imports include the
  `.ts` extension (e.g. `import { createRun } from './core/run.ts'`); the build
  rewrites these to `.js` via `rewriteRelativeImportExtensions`. Keep this style.
- **Testing:** Vitest, not Jest. Tests live next to sources (`*.test.ts`) and in
  `test/`. Use `tsx` to run one-off examples.
- **Strict TypeScript:** `strict` + `noUncheckedIndexedAccess` are on. No `any`
  escapes past lint.
- **Keep the core UI-free:** `src/index.ts` must never import React, ink, or CLI
  deps. Dashboard/CLI code stays under `src/dashboard/` and `src/cli/`.

## Layout

- `src/index.ts` — public library entry point (UI-free).
- `src/core/` — engine: `run.ts`, `scheduler.ts`, `worker-pool.ts`,
  `transitions.ts`, `async-queue.ts`, `clock.ts`, `errors.ts`.
- `src/limit/` — rate limiting: token bucket, reservoir, composition.
- `src/retry/` — backoff strategies and retry policy.
- `src/store/` — persistence behind a `Store` interface: `memory.ts` and
  `sqlite.ts` (`node:sqlite`), plus `codec.ts` and conformance types.
- `src/events/` — event bus and metrics.
- `src/dashboard/` — ink/React live TUI (`./dashboard` export) and a plain
  non-TTY renderer.
- `src/cli/` — `commander`-based `decanter` CLI and subcommands.
- `test/` — cross-cutting tests, fixtures, and helpers.

## Publishing

- Published files: `dist`, `src`, `README.md`, `LICENSE` (see `files` in
  `package.json`). `prepublishOnly` runs build + tests.
- Source maps ship alongside `src` so consumers can debug into the library.
