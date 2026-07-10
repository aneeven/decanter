/**
 * The one interface every rate limiter implements. Reservation is two-phase
 * (reserve -> commit) so composed limiters never leak tokens when one of them
 * says no: a failed composite reservation commits nothing.
 */

export type Reservation = { ok: true; commit: () => void } | { ok: false; retryAtMs: number }

export type Limiter = {
  reserve: (now: number) => Reservation
  /** Human-readable description for the dashboard, e.g. "5/s". */
  describe?: () => string
  /**
   * Register a callback the limiter invokes when it may have become
   * dispatchable through some channel other than the passage of time (e.g. a
   * reservoir being granted more quota). The scheduler re-ticks on wake so a
   * limiter parked at an effectively-infinite retry time can still resume.
   */
  onWake?: (wake: () => void) => void
}
