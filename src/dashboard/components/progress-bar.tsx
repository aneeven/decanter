import { Box, Text } from 'ink'

import { formatCount, progress, progressBar } from '../format.ts'

import type { StateCounts } from '../../types.ts'

export function ProgressBar(props: { counts: StateCounts; width?: number }): React.JSX.Element {
  const { counts, width = 40 } = props
  const { done, percent } = progress(counts)
  return (
    <Box>
      <Text color="green">{progressBar(done, counts.total, width)}</Text>
      <Text>
        {'  '}
        {formatCount(done)} / {formatCount(counts.total)}
      </Text>
      <Text dimColor>{`  ${percent}%`}</Text>
    </Box>
  )
}
