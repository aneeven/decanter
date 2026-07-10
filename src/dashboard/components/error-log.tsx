import { Box, Text } from 'ink'

import { formatClockTime, truncate } from '../format.ts'

import type { RecentError } from '../../types.ts'

export function ErrorLog(props: { errors: RecentError[]; expanded: boolean }): React.JSX.Element {
  const { errors, expanded } = props
  if (errors.length === 0) {
    return <Text dimColor>no errors</Text>
  }
  const visible = errors.slice(0, expanded ? 10 : 3)
  return (
    <Box flexDirection="column">
      {visible.map((error) => (
        <Box key={`${error.key}-${error.at}-${error.attempt}`} gap={2}>
          <Text dimColor>{formatClockTime(error.at)}</Text>
          <Text>{truncate(error.key, 20)}</Text>
          <Text dimColor>{error.attempt}</Text>
          <Text color={error.terminal ? 'red' : 'yellow'}>{truncate(error.message, 48)}</Text>
          <Text color={error.terminal ? 'red' : 'yellow'}>
            {error.terminal ? '✖ dead' : '→ retry'}
          </Text>
        </Box>
      ))}
      {!expanded && errors.length > 3 && (
        <Text dimColor>… {errors.length - 3} more — [e] to expand</Text>
      )}
    </Box>
  )
}
