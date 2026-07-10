import { Box, Text, useApp, useInput, useStdin } from 'ink'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'

import { ErrorLog } from './components/error-log.tsx'
import { Header } from './components/header.tsx'
import { ProgressBar } from './components/progress-bar.tsx'
import { StateCounters } from './components/state-counters.tsx'
import { ThroughputLine } from './components/throughput-line.tsx'
import { WorkerList } from './components/worker-list.tsx'
import { createThrottledSource } from './source.ts'

import type { DashboardSource } from './source.ts'

export type DashboardProps = {
  source: DashboardSource
  /** Hide the pause/abort controls (decanter tail). */
  readOnly?: boolean
}

/** Re-render once a second so elapsed time moves even between events. */
function useTicker(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(interval)
  }, [])
  return now
}

export function Dashboard(props: DashboardProps): React.JSX.Element {
  const { source, readOnly = false } = props
  const throttled = useMemo(() => createThrottledSource(source), [source])
  useEffect(() => () => throttled.dispose(), [throttled])
  const snapshot = useSyncExternalStore(throttled.subscribe, throttled.getSnapshot)

  const now = useTicker()
  const [receivedAt, setReceivedAt] = useState(() => Date.now())
  useEffect(() => setReceivedAt(Date.now()), [snapshot])
  const live = snapshot.status === 'running' || snapshot.status === 'draining'
  const elapsedMs = snapshot.elapsedMs + (live ? Math.max(0, now - receivedAt) : 0)

  const [expandedErrors, setExpandedErrors] = useState(false)
  const { exit } = useApp()
  const { isRawModeSupported } = useStdin()

  useInput(
    (input) => {
      if (input === 'q') exit()
      if (input === 'e') setExpandedErrors((expanded) => !expanded)
      if (readOnly) return
      if (input === 'p') {
        if (snapshot.status === 'paused') source.resume?.()
        else source.pause?.()
      }
      if (input === 'a') void source.abort?.('aborted from dashboard')
    },
    { isActive: isRawModeSupported },
  )

  const busy =
    snapshot.workers.length > 0
      ? snapshot.workers.filter((w) => w.busy).length
      : snapshot.counts.running
  const hints = readOnly
    ? '[e] errors · [q] quit'
    : snapshot.status === 'paused'
      ? '[p] resume · [a] abort · [e] errors · [q] quit ui'
      : '[p] pause · [a] abort · [e] errors · [q] quit ui'

  return (
    <Box flexDirection="column" borderStyle="round" borderDimColor paddingX={1}>
      <Header
        name={snapshot.name}
        status={snapshot.status}
        elapsedMs={elapsedMs}
        etaMs={snapshot.etaMs}
      />
      <Box marginTop={1}>
        <ProgressBar counts={snapshot.counts} />
      </Box>
      <Box marginTop={1}>
        <StateCounters counts={snapshot.counts} />
      </Box>
      <Box marginTop={1}>
        <ThroughputLine
          throughput={snapshot.throughput}
          busy={busy}
          concurrency={snapshot.concurrency}
          rateDescription={snapshot.rateDescription}
        />
      </Box>
      <Box marginTop={1} flexDirection="column">
        <Text dimColor>workers</Text>
        <WorkerList workers={snapshot.workers} />
      </Box>
      <Box marginTop={1} flexDirection="column">
        <Text dimColor>recent errors</Text>
        <ErrorLog errors={snapshot.recentErrors} expanded={expandedErrors} />
      </Box>
      <Box marginTop={1}>
        <Text dimColor>{hints}</Text>
      </Box>
    </Box>
  )
}
