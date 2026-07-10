import type { StateCounts } from '../types.ts'

/** Small pure formatting helpers shared by the ink dashboard and plain logger. */

/** Terminal tasks (succeeded + failed) and their share of the total, floored to a percent. */
export function progress(counts: StateCounts): { done: number; percent: number } {
  const done = counts.succeeded + counts.failed
  const percent = counts.total === 0 ? 0 : Math.floor((done / counts.total) * 100)
  return { done, percent }
}

export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(totalSec / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60
  const mmss = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  return hours > 0 ? `${hours}:${mmss}` : mmss
}

export function formatClockTime(atMs: number): string {
  const date = new Date(atMs)
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}

export function formatCount(n: number): string {
  return n.toLocaleString('en-US')
}

export function formatRate(perSecond: number): string {
  if (perSecond >= 10) return `${Math.round(perSecond)}/s`
  return `${perSecond.toFixed(1)}/s`
}

const SPARK_GLYPHS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'] as const

export function sparkline(buckets: readonly number[], width = 20): string {
  const window = buckets.slice(-width)
  const max = Math.max(1, ...window)
  return window
    .map((n) => (n === 0 ? ' ' : SPARK_GLYPHS[Math.min(7, Math.floor((n / max) * 8))]))
    .join('')
}

export function progressBar(done: number, total: number, width: number): string {
  if (total <= 0) return '░'.repeat(width)
  const filled = Math.round((done / total) * width)
  return '█'.repeat(Math.min(width, filled)) + '░'.repeat(Math.max(0, width - filled))
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 1))}…`
}
