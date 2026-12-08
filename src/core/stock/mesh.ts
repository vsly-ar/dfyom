/**
 * The in-process stock's solid (cut-state C5, stock model SM-5, SM-6): the plan's toolpaths swept
 * into the truth (`simulateStock`), the as-cut stamps lowered in, meshed from the truth's rays
 * (`dexelMesh`, SM-10f). Here, not in `plan/`, so the compute worker's tasks import it without the plan modules.
 * Doc: docs/modes/cut-state.md#in-process-stock-display-c5, docs/architecture/stock-model.md#where-it-runs,
 * docs/architecture/stock-model.md#sm-10f-implemented
 *
 * Pure, headless.
 */
import type { AppResult } from '../../shared/result'
import type { SimulateInput } from '../toolpath/simulate'
import type { Steps } from '../workers/steps'
import { dexelMesh } from './dexel-mesh'
import type { StockQuery } from './query'
import { simulateStock, type SnapshotCache } from './simulate-stock'
import type { ZStamp } from './z-dexel'

/** The in-process stock as a triangle mesh in the part frame (mm). */
export interface InProcessStockMesh {
  /** xyz per vertex. */
  readonly positions: Float32Array
  /** Three vertex indices per triangle, counter-clockwise seen from outside. */
  readonly indices: Uint32Array
}

/**
 * The in-process stock's solid (C5, SM-5): `input`'s toolpaths swept into the truth at its cell
 * (`simulateStock`, resuming from `cache`'s snapshots), the stamps lowered in, then meshed.
 */
export function inProcessStock(
  input: SimulateInput,
  stamps: readonly ZStamp[],
  opts: { readonly cache?: SnapshotCache; readonly steps?: Steps } = {},
): AppResult<InProcessStockMesh> {
  return simulateStock(input, { ...opts, stamps }).map((s) => inProcessStockMesh(s.model))
}

/**
 * The solid the stock model leaves (SM-10f): the truth's surface (`dexelMesh`), meshed from the
 * rays of every family the model holds, with no axis or setup assumed: a tilted floor lies flat,
 * an overhang or undercut is drawn as the rays hold it. Closed and wound outwards.
 */
export function inProcessStockMesh(q: StockQuery): InProcessStockMesh {
  return dexelMesh(q)
}

/** The volume a closed, outward-wound mesh encloses (mm³; the divergence theorem). Pure. */
export function meshVolume(mesh: InProcessStockMesh): number {
  const p = mesh.positions
  let v = 0
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const a = 3 * mesh.indices[t]!
    const b = 3 * mesh.indices[t + 1]!
    const c = 3 * mesh.indices[t + 2]!
    v +=
      p[a]! * (p[b + 1]! * p[c + 2]! - p[b + 2]! * p[c + 1]!) -
      p[a + 1]! * (p[b]! * p[c + 2]! - p[b + 2]! * p[c]!) +
      p[a + 2]! * (p[b]! * p[c + 1]! - p[b + 1]! * p[c]!)
  }
  return v / 6
}
