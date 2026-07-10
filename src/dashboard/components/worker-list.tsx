import { Box, Text } from 'ink'

import { formatDuration, truncate } from '../format.ts'

import type { WorkerSnapshot } from '../../types.ts'

const COLLAPSE_ABOVE = 12

function WorkerCell(props: { worker: WorkerSnapshot }): React.JSX.Element {
  const { worker } = props
  return (
    <Box width={34}>
      <Text dimColor>#{worker.id} </Text>
      {worker.busy ? (
        <>
          <Text color="cyan">● </Text>
          <Text>{truncate(worker.key ?? '', 18)}</Text>
          <Text dimColor> {formatDuration(worker.sinceMs ?? 0)}</Text>
          {worker.attempt !== undefined && worker.attempt > 1 && (
            <Text color="yellow"> attempt {worker.attempt}</Text>
          )}
        </>
      ) : (
        <Text dimColor>○ idle</Text>
      )}
    </Box>
  )
}

export function WorkerList(props: { workers: WorkerSnapshot[] }): React.JSX.Element {
  const { workers } = props
  const busy = workers.filter((w) => w.busy).length
  if (workers.length === 0) {
    return <Text dimColor>no worker telemetry (read-only view)</Text>
  }
  if (workers.length > COLLAPSE_ABOVE) {
    return (
      <Text>
        <Text color="cyan">● {busy}</Text>
        <Text dimColor> of {workers.length} workers busy</Text>
      </Text>
    )
  }
  const rows: WorkerSnapshot[][] = []
  for (let i = 0; i < workers.length; i += 2) rows.push(workers.slice(i, i + 2))
  return (
    <Box flexDirection="column">
      {rows.map((row) => (
        <Box key={row[0]?.id}>
          {row.map((worker) => (
            <WorkerCell key={worker.id} worker={worker} />
          ))}
        </Box>
      ))}
    </Box>
  )
}
