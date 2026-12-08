// The Plan simulation's host (v0.7 PW10): the column map of one job (`PlanSimulation`), swept
// toward the latest asked time in slices of a few milliseconds, its changed tiles posted after
// each slice as Run's tile messages. SM-10f: a tilted job plays on the stock model's truth
// (`TiltedPlanSimulation`) and posts the truth's surface, with the rapid marks, when the time is
// reached, and at most every `MESH_MS` on the way. A Web Worker runs it (plan-sim.worker.ts); without `Worker`
// (unit tests under jsdom) the window's own thread does, through the same host.
// Doc: docs/plans/proposal-plan-workbench.md#implementation-pw10, docs/architecture/stock-model.md#sm-10f-implemented
import type { AppResult } from '../../../../../../shared/result'
import { PlanSimulation } from '../../../../../../core/plan/sim/engine'
import type { PlanSimJob } from '../../../../../../core/plan/sim/job'
import { TiltedPlanSimulation } from '../../../../../../core/plan/sim/tilted-engine'
import type { InProcessStockMesh } from '../../../../../../core/stock/mesh'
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
  | {
      /** SM-10f: a tilted job's truth surface (part frame) at `time`. */
      readonly type: 'mesh'
      readonly id: number
      readonly mesh: InProcessStockMesh
      /** Where each rapid that removed material ended so far (stock frame, as the job's). */
      readonly marks: readonly (readonly [number, number, number])[]
      readonly time: number
    }
  | { readonly type: 'error'; readonly id: number; readonly message: string }

/** A sweep slice (ms): short enough that a newer seek waits little. */
export const SLICE_MS = 12

/** SM-10f: a tilted job's surface on the way to a time, at most this often (ms). */
export const MESH_MS = 120

export interface PlanSimHost {
  handle(request: PlanSimRequest): void
}

/** The arrays a mesh message hands over. */
export function meshBuffers(m: InProcessStockMesh): ArrayBuffer[] {
  return [m.positions.buffer, m.indices.buffer].filter(
    (b): b is ArrayBuffer => b instanceof ArrayBuffer,
  )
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
  let sim: PlanSimulation | TiltedPlanSimulation | undefined
  let id = -1
  let target = 0
  let pumping = false
  let meshed = 0
  const send = (full: boolean) => {
    if (sim instanceof TiltedPlanSimulation) {
      const mesh = sim.mesh()
      meshed = now()
      if (mesh !== undefined)
        post({ type: 'mesh', id, mesh, marks: sim.marks().map((m) => m.at), time: sim.time })
      return
    }
    const tiles = sim?.tiles(full)
    if (sim !== undefined && tiles !== undefined) post({ type: 'tiles', id, tiles, time: sim.time })
  }
  const pump = () => {
    pumping = false
    if (sim === undefined) return
    const stop = now() + SLICE_MS
    const reached = sim.advance(target, () => now() > stop)
    if (!(sim instanceof TiltedPlanSimulation) || reached || now() - meshed >= MESH_MS) send(false)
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
        const made: AppResult<PlanSimulation | TiltedPlanSimulation> =
          r.job.tilted === undefined
            ? PlanSimulation.create(r.job, r.id)
            : TiltedPlanSimulation.create(r.job, r.id)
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
