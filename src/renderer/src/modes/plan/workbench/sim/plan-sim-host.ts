// The Plan simulation's host (v0.7 PW10): the column map of one job (`PlanSimulation`), swept
// toward the latest asked time in slices of a few milliseconds, its changed tiles posted after
// each slice as Run's tile messages. A Web Worker runs it (plan-sim.worker.ts); without `Worker`
// (unit tests under jsdom) the window's own thread does, through the same host.
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw10
import { PlanSimulation } from '../../../../../../core/plan/sim/engine'
import type { PlanSimJob } from '../../../../../../core/plan/sim/job'
import type { SimTiles } from '../../../../../../core/run/sim/tiles'

export type PlanSimRequest =
  /** A new job: its start stock is laid and every tile sent. */
  | { readonly type: 'load'; readonly id: number; readonly job: PlanSimJob }
  /** Sweep the job `id` to `t` (s); a later seek replaces it. */
  | { readonly type: 'seek'; readonly id: number; readonly t: number }
  /** Forget the job. */
  | { readonly type: 'drop' }

export type PlanSimReply =
  | {
      readonly type: 'tiles'
      readonly id: number
      readonly tiles: SimTiles
      /** The time the map shows now (s). */
      readonly time: number
    }
  | { readonly type: 'error'; readonly id: number; readonly message: string }

/** A sweep slice (ms): short enough that a newer seek waits little. */
export const SLICE_MS = 12

export interface PlanSimHost {
  handle(request: PlanSimRequest): void
}

/** The arrays a tile message hands over (moved, not copied, to the window). */
export function tileBuffers(t: SimTiles): ArrayBuffer[] {
  return t.tiles.flatMap((x) =>
    [x.top.buffer, x.tool.buffer, ...(x.under === undefined ? [] : [x.under.buffer])].filter(
      (b): b is ArrayBuffer => b instanceof ArrayBuffer,
    ),
  )
}

/**
 * The host: `post` sends a reply, `later` runs a function after the queued messages (so a newer
 * seek is seen before the next slice), `now` reads a clock in ms.
 */
export function createPlanSimHost(
  post: (reply: PlanSimReply) => void,
  later: (fn: () => void) => void,
  now: () => number = () => performance.now(),
): PlanSimHost {
  let sim: PlanSimulation | undefined
  let id = -1
  let target = 0
  let pumping = false
  const send = (full: boolean) => {
    const tiles = sim?.tiles(full)
    if (sim !== undefined && tiles !== undefined) post({ type: 'tiles', id, tiles, time: sim.time })
  }
  const pump = () => {
    pumping = false
    if (sim === undefined) return
    const stop = now() + SLICE_MS
    const reached = sim.advance(target, () => now() > stop)
    send(false)
    if (!reached) {
      pumping = true
      later(pump)
    }
  }
  return {
    handle(r) {
      if (r.type === 'drop') {
        sim = undefined
        id = -1
        return
      }
      if (r.type === 'load') {
        const made = PlanSimulation.create(r.job, r.id)
        id = r.id
        target = 0
        if (made.isErr()) {
          sim = undefined
          post({ type: 'error', id: r.id, message: made.unwrapErr().message })
          return
        }
        sim = made.unwrap()
        send(true)
        return
      }
      if (r.id !== id || sim === undefined) return
      target = r.t
      if (!pumping) {
        pumping = true
        later(pump)
      }
    },
  }
}
