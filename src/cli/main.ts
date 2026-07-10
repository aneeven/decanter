#!/usr/bin/env node

import './suppress-experimental-warnings.ts'

import { Command } from 'commander'

import { exportCommand } from './commands/export.ts'
import { inspectCommand } from './commands/inspect.ts'
import { pruneCommand } from './commands/prune.ts'
import { retryFailedCommand } from './commands/retry-failed.ts'
import { statusCommand } from './commands/status.ts'
import { tailCommand } from './commands/tail.ts'

const program = new Command()

program
  .name('decanter')
  .description('Operations companion for decanter run databases (.db)')
  .version('0.1.0')

program
  .command('status')
  .description('Show run status and per-state counts')
  .argument('<db>', 'path to the run database')
  .option('--run <name>', 'run name (defaults to the most recent run)')
  .option('--json', 'machine-readable output')
  .action(statusCommand)

program
  .command('inspect')
  .description('List tasks, filter by status/key, view errors')
  .argument('<db>', 'path to the run database')
  .option('--run <name>', 'run name')
  .option('--status <status>', 'pending | running | scheduled | succeeded | failed')
  .option('--key <key>', 'show one task in full detail')
  .option('--errors', 'shortcut for --status failed')
  .option('--limit <n>', 'max rows (default 50)')
  .option('--offset <n>', 'skip rows')
  .option('--json', 'machine-readable output')
  .action(inspectCommand)

program
  .command('retry-failed')
  .description('Reset failed tasks to pending so the next run retries them')
  .argument('<db>', 'path to the run database')
  .option('--run <name>', 'run name')
  .option('--filter <substring>', 'only tasks whose last error message contains this')
  .option('-y, --yes', 'skip confirmation')
  .option('--json', 'machine-readable output')
  .action(retryFailedCommand)

program
  .command('export')
  .description('Export tasks as json, jsonl, or csv to stdout')
  .argument('<db>', 'path to the run database')
  .option('--run <name>', 'run name')
  .option('--status <status>', 'filter by task status')
  .option('--format <format>', 'json | jsonl | csv (default jsonl)')
  .option(
    '--fields <fields>',
    'comma-separated: key,status,attempts,input,result,error,durationMs,createdAt,completedAt',
  )
  .action(exportCommand)

program
  .command('tail')
  .description('Live read-only dashboard for a run in another process')
  .argument('<db>', 'path to the run database')
  .option('--run <name>', 'run name')
  .option('--interval <ms>', 'poll interval (default 500)')
  .action(tailCommand)

program
  .command('prune')
  .description('Delete terminal task rows to shrink the database')
  .argument('<db>', 'path to the run database')
  .option('--run <name>', 'run name')
  .option('--keep-failed', 'keep failed rows (the dead-letter queue)')
  .option('-y, --yes', 'skip confirmation')
  .option('--json', 'machine-readable output')
  .action(pruneCommand)

await program.parseAsync(process.argv)
