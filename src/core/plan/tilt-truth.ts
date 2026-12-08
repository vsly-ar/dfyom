/**
 * The truth before a tilted setup or one of its operations (stock model SM-10h): the earlier
 * operations' toolpaths (any approach, already-cut operations included, as the axis material
 * check counts them) swept into the tri-dexel at `tiltTruthCell`, read in the tilted setup's
 * frame as the `upper` height field (T1's conservative reader). Generation (each operation's
 * start: every operation before it), the travel pass, the material check, the links and the
 * holder check of the tilted setup (the setups before it) read it (`TiltTruth`, `truthTopOver`,
 * `groundTopOver`), so material removed earlier is no longer planned as if it were there. Kept
 * per identity (the earlier operations' input hashes, the frame, the cell) in a small cache.
 * Pure, headless.
 * Doc: docs/architecture/stock-model.md#sm-10h-implemented
 */
import type { StockSize } from '../geometry/face'
import type { SetupFrame } from '../stock/query'
import { simulateStock } from '../stock/simulate-stock'
import { STOCK_CELL } from '../toolpath/stock-heights'
import type { TiltTruth } from '../toolpath/tilt'
import { frameNumbers } from '../toolpath/setup-frame'
import type { PlanOperationInput } from './inputs'
import { seedCell, setupsOf, type UpstreamEntry } from './truth-before'

/**
 * The truth's cell (mm): the material field's (`STOCK_CELL`, 0.5), coarser on a stock whose face
 * holds more than the seed's ray bound (`seedCell`).
 */
export const tiltTruthCell = (stock: StockSize): number => Math.max(STOCK_CELL, seedCell(stock))

const CACHE_SIZE = 8
const cache = new Map<string, TiltTruth | null>()

/**
 * The truth after `earlier` (operations before a tilted `setup`'s, in machining order) in its
 * frame; undefined for an axis setup, without earlier operations, or when the
 * sweep fails (the stock box alone then, as before SM-10h: only more material).
 */
export function tiltTruth(
  setup: PlanOperationInput['setup'],
  stock: StockSize,
  earlier: readonly UpstreamEntry[],
): TiltTruth | undefined {
  const tilt = setup.tilt
  if (tilt === undefined || earlier.length === 0) return undefined
  const cell = tiltTruthCell(stock)
  const f = tilt.frame
  const frame: SetupFrame = {
    origin: [f.origin[0], f.origin[1], f.origin[2] + stock.thickness],
    u: f.u,
    v: f.v,
    n: f.n,
  }
  const key = JSON.stringify([
    earlier.map((e) => (e.input.cut === true ? `${e.input.inputHash}:cut` : e.input.inputHash)),
    cell,
    frameNumbers(frame),
  ])
  const hit = cache.get(key)
  if (hit !== undefined) {
    cache.delete(key)
    cache.set(key, hit)
    return hit ?? undefined
  }
  const sim = simulateStock({ stock, cell, setups: setupsOf(earlier) })
  const field = sim.isOk() ? sim.unwrap().model.heightField(frame, { mode: 'upper' }) : undefined
  const got: TiltTruth | null =
    field === undefined ? null : { key, field, toJSON: () => `tiltTruth:${key}` }
  cache.set(key, got)
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!)
  return got ?? undefined
}
