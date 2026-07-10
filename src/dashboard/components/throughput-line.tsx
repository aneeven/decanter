import { Box, Text } from 'ink'

import { formatRate, sparkline } from '../format.ts'

import type { ThroughputSnapshot } from '../../types.ts'

export function ThroughputLine(props: {
  throughput: ThroughputSnapshot
  busy: number
  concurrency: number
  rateDescription?: string | undefined
}): React.JSX.Element {
  const { throughput, busy, concurrency, rateDescription } = props
  return (
    <Box gap={2}>
      <Text bold>{formatRate(throughput.perSecond)}</Text>
      <Text color="cyan">{sparkline(throughput.buckets)}</Text>
      <Text dimColor>
        {rateDescription !== undefined && `limit ${rateDescription} · `}
        concurrency {busy}/{concurrency}
      </Text>
    </Box>
  )
}
