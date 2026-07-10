import { Box, Text } from 'ink'

import { formatDuration } from '../format.ts'

import type { RunStatus } from '../../types.ts'

const STATUS_COLOR: Record<RunStatus, string> = {
  idle: 'gray',
  running: 'green',
  paused: 'yellow',
  draining: 'yellow',
  aborted: 'red',
  completed: 'green',
}

export function Header(props: {
  name: string
  status: RunStatus
  elapsedMs: number
  etaMs?: number | undefined
}): React.JSX.Element {
  const { name, status, elapsedMs, etaMs } = props
  return (
    <Box justifyContent="space-between">
      <Box>
        <Text bold>{name}</Text>
        <Text dimColor> ── </Text>
        <Text color={STATUS_COLOR[status]}>● {status}</Text>
      </Box>
      <Box>
        <Text dimColor>elapsed </Text>
        <Text>{formatDuration(elapsedMs)}</Text>
        {etaMs !== undefined && (
          <>
            <Text dimColor> · eta </Text>
            <Text>{formatDuration(etaMs)}</Text>
          </>
        )}
      </Box>
    </Box>
  )
}
