import { Box, Text } from 'ink'

import { formatCount } from '../format.ts'

import type { StateCounts } from '../../types.ts'

export function StateCounters(props: { counts: StateCounts }): React.JSX.Element {
  const { counts } = props
  return (
    <Box gap={3}>
      <Text color="green">✔ {formatCount(counts.succeeded)} ok</Text>
      <Text color={counts.failed > 0 ? 'red' : 'gray'}>✖ {formatCount(counts.failed)} failed</Text>
      <Text color={counts.scheduled > 0 ? 'yellow' : 'gray'}>
        ↻ {formatCount(counts.scheduled)} retrying
      </Text>
      <Text color="cyan">● {formatCount(counts.running)} running</Text>
      <Text dimColor>○ {formatCount(counts.pending)} pending</Text>
    </Box>
  )
}
