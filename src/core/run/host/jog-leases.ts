/**
 * The machine host's leases of held jogs (DF1514): a hold lasts only while its window says so. The
 * window starts a lease before it sends the jog, renews it while the button or key is down and ends
 * it on release; main ends the leases of a window that is gone. A lease that ends or is not renewed
 * in time cancels the jog sent under it, and a jog whose lease has ended is never sent. The
 * deadline is kept here, beside the port: a window or main process that hangs cannot hold it up.
 * Doc: docs/modes/run-machine.md#a-hold-is-leased-df1514
 */
import type { TimerHost } from '../clock'

/** How often a window renews (ms). */
export const JOG_RENEW_MS = 250
/** A lease not renewed for this long has ended (ms); measured, see the doc. */
export const JOG_LEASE_MS = 1500
/**
 * A deadline seen later than this (ms) says that the host itself was busy: the renewals that came
 * meanwhile are still in its queue, so they are read first.
 */
const LATE_MS = 50

export type JogLeaseStep = 'start' | 'renew' | 'end'

export interface JogLeases {
  /** Whether the lease lives after the step; an ended or unknown one is not renewed. */
  step(lease: string, step: JogLeaseStep): boolean
  /** A jog is sent under `lease`; false: it has ended, the jog must not be sent. */
  take(lease: string): boolean
  live(lease: string): boolean
}

/** `cancel` stops the jog sent under a lease that ended; `expired`: no renewal came. */
export function createJogLeases(
  timers: TimerHost,
  cancel: (lease: string, expired: boolean) => void,
): JogLeases {
  const leases = new Map<string, { until: number; jogs: boolean; stop: () => void }>()

  const end = (lease: string, expired: boolean): void => {
    const l = leases.get(lease)
    if (l === undefined) return
    l.stop()
    leases.delete(lease)
    if (l.jogs) cancel(lease, expired)
  }
  const watch = (lease: string, ms: number, last: boolean): (() => void) =>
    timers.setTimeout(() => {
      const l = leases.get(lease)
      if (l === undefined) return
      if (!last && timers.now() - l.until > LATE_MS) l.stop = watch(lease, LATE_MS, true)
      else end(lease, true)
    }, ms)

  return {
    step(lease, step) {
      const l = leases.get(lease)
      if (step === 'end') {
        end(lease, false)
        return false
      }
      if (step === 'renew' && l === undefined) return false
      l?.stop()
      leases.set(lease, {
        until: timers.now() + JOG_LEASE_MS,
        jogs: l?.jogs ?? false,
        stop: watch(lease, JOG_LEASE_MS, false),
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
