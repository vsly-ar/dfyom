/**
 * The leases of held jogs by window (DF1514), kept free of Electron so it is unit-tested; the
 * wiring is in ./electron.ts. The host cancels a jog whose window goes silent; a window that is
 * known to be gone (crashed, reloaded, closed) does not wait for that. A lease's name carries its
 * window, so no window can renew or end another's hold.
 * Doc: docs/modes/run-machine.md#a-hold-is-leased-df1514
 */
import {
  JOG_HOLDS,
  type JogHoldBy,
  type JogLeaseState,
  type JogLeaseStep,
} from '../../core/run/host/jog-leases'
import type { AsyncAppResult } from '../../shared/result'

/** The host's name of a window's lease; undefined for a malformed id. */
export function windowLease(contentsId: number, id: unknown): string | undefined {
  return typeof id === 'string' && id.length > 0 && id.length <= 100
    ? `${contentsId}:${id}`
    : undefined
}

const STEPS: readonly unknown[] = ['start', 'renew', 'end'] satisfies readonly JogLeaseStep[]

export interface WindowLeases {
  /**
   * Whether the lease still lives; null when it is not known (malformed, not connected). A `by`
   * that is not known is not passed on: the hold then has the limit of a key (DF1513).
   */
  step(contentsId: number, id: unknown, step: unknown, by?: unknown): Promise<JogLeaseState | null>
  /** The window is gone: its holds end now. */
  gone(contentsId: number): void
}

export function createWindowLeases(
  send: (lease: string, step: JogLeaseStep, by?: JogHoldBy) => AsyncAppResult<JogLeaseState>,
): WindowLeases {
  const held = new Map<number, Set<string>>()
  return {
    async step(contentsId, id, step, by) {
      const lease = windowLease(contentsId, id)
      if (lease === undefined || !STEPS.includes(step)) return null
      const own = held.get(contentsId) ?? new Set<string>()
      if (step === 'start') held.set(contentsId, own.add(lease))
      else if (step === 'end') own.delete(lease)
      const r = await send(
        lease,
        step as JogLeaseStep,
        JOG_HOLDS.find((h) => h === by),
      )
      return r.isOk() ? r.unwrap() : null
    },
    gone(contentsId) {
      const own = held.get(contentsId)
      held.delete(contentsId)
      for (const lease of own ?? []) void send(lease, 'end')
    },
  }
}
