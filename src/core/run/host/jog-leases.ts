/**
 * The machine host's leases of held jogs (DF1514): a hold lasts only while its window says so. The
 * window starts a lease before it sends the jog, renews it while the button or key is down and ends
 * it on release; main ends the leases of a window that is gone. A lease that ends or is not renewed
 * in time cancels the jog sent under it, and a jog whose lease has ended is never sent. The
 * deadline is kept here, beside the port: a window or main process that hangs cannot hold it up.
 * A hold by key also ends by itself after a while, renewed or not: a wireless keyboard that lost
 * its link never sends the release (DF1513).
 * Doc: docs/modes/run-machine.md#a-hold-is-leased-df1514, #a-hold-by-key-is-limited-df1513
 */
import type { TimerHost } from '../clock'

/** How often a window renews (ms). */
export const JOG_RENEW_MS = 250
/** A lease not renewed for this long has ended (ms); measured, see the doc. */
export const JOG_LEASE_MS = 1500
/** The longest hold by key (ms, DF1513); then the key must be released and pressed again. */
export const JOG_KEY_HOLD_MS = 3000
/**
 * A deadline seen later than this (ms) says that the host itself was busy: the renewals that came
 * meanwhile are still in its queue, so they are read first.
 */
const LATE_MS = 50

export type JogLeaseStep = 'start' | 'renew' | 'end'

/** What holds the jog, said at the start. Only `pointer` has no limit: not said counts as a key. */
export const JOG_HOLDS = ['pointer', 'key'] as const
export type JogHoldBy = (typeof JOG_HOLDS)[number]

/** Whether a lease lives; `limit`: a hold by key that ended after `JOG_KEY_HOLD_MS`. */
export type JogLeaseState = boolean | 'limit'

/** Why a lease ended: released (or its window gone), no renewal, or the limit of a key. */
export type JogLeaseEnd = 'released' | 'silent' | 'limit'

export interface JogLeases {
  /**
   * The lease after the step; an ended or unknown one is not renewed, and one that ended at the
   * limit does not start again. `by` counts at the first `start` only.
   */
  step(lease: string, step: JogLeaseStep, by?: JogHoldBy): JogLeaseState
  /** A jog is sent under `lease`; false: it has ended, the jog must not be sent. */
  take(lease: string): boolean
  live(lease: string): boolean
}

/** `cancel` stops the jog sent under a lease that ended. */
export function createJogLeases(
  timers: TimerHost,
  cancel: (lease: string, why: JogLeaseEnd) => void,
): JogLeases {
  const leases = new Map<
    string,
    { until: number; jogs: boolean; stop: () => void; readonly stopLimit: () => void }
  >()
  /** Ended at the limit, until their window says that the hold is over. */
  const limited = new Set<string>()

  const end = (lease: string, why: JogLeaseEnd): void => {
    const l = leases.get(lease)
    if (l === undefined) return
    l.stop()
    l.stopLimit()
    leases.delete(lease)
    if (why === 'limit') limited.add(lease)
    if (l.jogs) cancel(lease, why)
  }
  const watch = (lease: string, ms: number, last: boolean): (() => void) =>
    timers.setTimeout(() => {
      const l = leases.get(lease)
      if (l === undefined) return
      if (!last && timers.now() - l.until > LATE_MS) l.stop = watch(lease, LATE_MS, true)
      else end(lease, 'silent')
    }, ms)

  return {
    step(lease, step, by) {
      const l = leases.get(lease)
      if (step === 'end') {
        end(lease, 'released')
        limited.delete(lease)
        return false
      }
      if (limited.has(lease)) return 'limit'
      if (step === 'renew' && l === undefined) return false
      l?.stop()
      leases.set(lease, {
        until: timers.now() + JOG_LEASE_MS,
        jogs: l?.jogs ?? false,
        stop: watch(lease, JOG_LEASE_MS, false),
        // from the start of the hold: no renewal moves it, and a busy host gives it no grace
        stopLimit:
          l?.stopLimit ??
          (by === 'pointer'
            ? () => {}
            : timers.setTimeout(() => end(lease, 'limit'), JOG_KEY_HOLD_MS)),
      })
      return true
    },
    take(lease) {
      const l = leases.get(lease)
      if (l === undefined) return false
      l.jogs = true
      return true
    },
    live: (lease) => leases.has(lease),
  }
}
