/**
 * node:sqlite triggers an ExperimentalWarning on load — pure noise for a CLI
 * whose whole job is reading these dbs. Replace Node's default warning
 * printer with one that filters it; everything else still prints like stock.
 */
process.removeAllListeners('warning')
process.on('warning', (warning) => {
  if (warning.name === 'ExperimentalWarning') return
  process.stderr.write(`${warning.stack ?? `${warning.name}: ${warning.message}`}\n`)
})
