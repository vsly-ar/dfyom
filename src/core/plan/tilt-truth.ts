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
import { faceSetupFrame, type SetupFrame } from '../stock/query'
import { simulateStock } from '../stock/simulate-stock'
import type { SlopeTruth } from '../toolpath/slope-truth'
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

/** DF280 slice 2: whether a plan operation machines a sloped floor (a pocket's or facing's). */
export const isSloped = (input: PlanOperationInput): boolean =>
  input.operations.some(
    (o) => (o.kind === 'pocket' || o.kind === 'facing') && o.slope !== undefined,
  )

/**
 * DF280 slice 2: the cheap test before `readsSlopeTruth` (no earlier inputs needed): an axis
 * pocket or facing of a part with a sloped floor.
 */
export const mayReadSlopeTruth = (input: PlanOperationInput): boolean =>
  input.setup.tilt === undefined &&
  (input.kind === 'pocket' || input.kind === 'facing') &&
  input.part.operations.some(
    (o) => (o.kind === 'pocket' || o.kind === 'facing') && o.slope !== undefined,
  )

/**
 * DF280 slice 2: whether an axis operation plans against the truth before it: a pocket or
 * facing (any of its passes: the clearing, the slope finish) on an axis setup that is sloped
 * itself and follows any operation (slice 3), or follows a sloped operation on the same face.
 * Every other operation (and so every golden without a slope) reads the claims as before.
 * Doc: docs/modes/sloped-floor.md#implementation-notes-df280-slice-2
 */
export function readsSlopeTruth(
  input: PlanOperationInput,
  earlier: readonly PlanOperationInput[],
): boolean {
  if (input.setup.tilt !== undefined) return false
  if (input.kind !== 'pocket' && input.kind !== 'facing') return false
  // slice 3: a sloped one after any earlier operation (another face's too: what it cut through
  // is the partial cover a flat pocket splits on, here read from the truth)
  if (isSloped(input)) return earlier.length > 0
  const face = earlier.filter(
    (e) => e.setup.tilt === undefined && e.setup.direction === input.setup.direction,
  )
  if (face.length === 0) return false
  return face.some(isSloped)
}

const slopeCache = new Map<string, SlopeTruth | null>()

/**
 * DF280 slice 2: the truth after `earlier` (the operations before an axis operation, in
 * machining order) in the setup's face frame at the seed's cell (`seedCell`): both readers
 * (`upper` and `sample`); undefined without earlier operations or when the sweep fails (the
 * claims then, as before: only more material).
 */
export function slopeTruth(
  setup: PlanOperationInput['setup'],
  stock: StockSize,
  earlier: readonly UpstreamEntry[],
): SlopeTruth | undefined {
  if (setup.tilt !== undefined || earlier.length === 0) return undefined
  const cell = seedCell(stock)
  const frame = faceSetupFrame(setup.direction, stock)
  const key = JSON.stringify([
    earlier.map((e) => (e.input.cut === true ? `${e.input.inputHash}:cut` : e.input.inputHash)),
    cell,
    frameNumbers(frame),
  ])
  const hit = slopeCache.get(key)
  if (hit !== undefined) {
    slopeCache.delete(key)
    slopeCache.set(key, hit)
    return hit ?? undefined
  }
  const sim = simulateStock({ stock, cell, setups: setupsOf(earlier) })
  const model = sim.isOk() ? sim.unwrap().model : undefined
  const upper = model?.heightField(frame, { mode: 'upper' })
  const sample = model?.heightField(frame, { mode: 'sample' })
  const got: SlopeTruth | null =
    upper === undefined || sample === undefined
      ? null
      : { key, upper, sample, toJSON: () => `slopeTruth:${key}` }
  slopeCache.set(key, got)
  if (slopeCache.size > CACHE_SIZE) slopeCache.delete(slopeCache.keys().next().value!)
  return got ?? undefined
}
