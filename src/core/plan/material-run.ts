/**
 * The material check of one setup from plain data (`MaterialRequest`, made by material-check.ts)
 * and in pieces (`Stepped`): the toolpath lane runs it on a copy, the export and Plan's own answer
 * run it at once, one function. Doc: docs/modes/safe-links.md#material-check-df224,
 * docs/architecture/workers.md#the-checks-of-new-toolpaths-ke5
 *
 * Pure, headless.
 */
import { Ok, type AppResult } from '../../shared/result'
import {
  checkingMaterial,
  claimingField,
  materialFielding,
  type EntryHeights,
  type FieldBelow,
  type FieldClaim,
  type MaterialCheck,
  type MaterialOperation,
} from '../toolpath/material-check'
import type { RawOff } from '../library/stock'
import { CutHistory, markUnknown, type StockHistory } from '../toolpath/rim-check'
import type { Vec2 } from '../toolpath/model'
import type { StockHeights } from '../toolpath/stock-heights'
import type { TiltGround } from '../toolpath/tilt'
import type { TravelSeed } from '../toolpath/travel'
import type { Stepped } from '../workers/steps'
import { floorTargetOf, type FloorData } from './floor-target'
import type { OldCut } from './recut-bevel'

/** A `MaterialOperation` whose floors are still data. */
export type MaterialOperationData = Omit<MaterialOperation, 'floors'> & {
  readonly floors?: readonly FloorData[]
}

/** The field a setup's program is checked over, and its operations. */
export interface MaterialRequest {
  /** The stock's top (WCS, mm): its size and its corner. */
  readonly stock: Vec2
  readonly origin: Vec2
  /** The largest tool radius: how far the field reaches past the moves. */
  readonly radius: number
  /** The setup's heights its operations are entered by (WCS, DF1389). */
  readonly entry: EntryHeights
  /** SM-10c: a tilted setup's stock box, SM-10h: under the truth after the earlier setups. */
  readonly ground?: TiltGround
  readonly below?: FieldBelow
  /** DF1331: how much higher an uneven raw face may stand (`unevenFace`): travel counts it. */
  readonly raw?: RawOff
  /** The earlier setups' toolpaths of the face, in this setup's WCS. */
  readonly earlier: readonly TravelSeed[]
  /** The recut units' as-cut claims, and the already-cut operations they stand on (DF252). */
  readonly claims?: {
    readonly claims: readonly FieldClaim[]
    readonly support: readonly TravelSeed[]
  }
  readonly ops: readonly MaterialOperationData[]
  /** DF1314, DF1315: the old cuts of the chamfers and Lines cut for the difference, by index. */
  readonly olds: ReadonlyMap<number, OldCut>
  /**
   * DF1388: check the rapids at the tool's edge too: the stock is known from the moves here, but at
   * the places of `claims` and `olds`.
   */
  readonly rims?: true
}

/** The setup's field before its program. */
export function* fieldOf(r: MaterialRequest): Stepped<StockHeights> {
  const field = yield* materialFielding(
    r.stock,
    r.origin,
    [...r.ops.map((o) => o.toolpath), ...r.earlier.map((b) => b.toolpath)],
    r.radius,
    r.ground,
    r.below,
    r.raw,
  )
  for (const b of r.earlier)
    yield* field.cutting(
      b.tool,
      undefined,
      b.toolpath.passes.flatMap((p) => p.moves),
      -Infinity,
    )
  if (r.claims !== undefined) yield* claimingField(field, r.claims.claims, r.claims.support)
  return field
}

/** The moves that made `field` (`fieldOf`), for the check at the tool's edge (DF1388). */
function historyOf(r: MaterialRequest, field: StockHeights): StockHistory | undefined {
  if (r.rims === undefined) return undefined
  const read = (seeds: readonly TravelSeed[]) => {
    const cuts = new CutHistory()
    for (const s of seeds)
      cuts.add(
        s.tool,
        undefined,
        s.toolpath.passes.flatMap((p) => p.moves),
      )
    return cuts
  }
  const { stock, origin, below } = r
  const history: StockHistory = {
    stock: { from: origin, to: [origin[0] + stock[0], origin[1] + stock[1]] },
    cuts: read(r.earlier),
    ...(below === undefined
      ? {}
      : { below: { cuts: read(below.cuts), thickness: below.thickness } }),
  }
  for (const c of r.claims?.claims ?? []) markUnknown(field, history, c.cells)
  for (const old of r.olds.values())
    if (old !== 'unknown')
      for (const c of [old.sure, old.perhaps]) markUnknown(field, history, c.cells)
  return history
}

/** The operations as `materialCheck` takes them. */
export const operationsOf = (r: MaterialRequest): MaterialOperation[] =>
  r.ops.map(({ floors, ...o }) => ({
    ...o,
    ...(floors === undefined ? {} : { floors: floors.map(floorTargetOf) }),
  }))

export function* checkingSetup(r: MaterialRequest): Stepped<AppResult<MaterialCheck>> {
  const ops = operationsOf(r)
  const { entry, olds } = r
  const field = yield* fieldOf(r)
  const history = historyOf(r, field)
  const first = yield* checkingMaterial(field, ops, {
    entry,
    ...(history === undefined ? {} : { history }),
  })
  if (first.isErr()) return first
  const sure = first.unwrap()
  if (![...sure.hits, ...sure.engagements].some((h) => olds.has(h.index))) return Ok(sure)
  // DF1314: what is still in the way when all the run may have cut is gone
  const loose = ops.map((o, i): MaterialOperation => {
    const old = olds.get(i)
    return old === undefined || old === 'unknown' ? o : { ...o, before: old.perhaps, touch: true }
  })
  const least = yield* checkingMaterial(yield* fieldOf(r), loose, { entry })
  return least.map((l) => certain(sure, l, olds))
}

/**
 * DF1314: `sure` with the findings on a chamfer or Line cut for the difference (`olds`) held
 * against `least`, the check with all of its old cut gone: a hit there too stands, another is `unsure`.
 */
function certain(
  sure: MaterialCheck,
  least: MaterialCheck,
  olds: ReadonlyMap<number, OldCut>,
): MaterialCheck {
  return {
    ...sure,
    hits: sure.hits.map((h) => {
      const old = olds.get(h.index)
      if (old === undefined || h.beside === true) return h
      const still =
        old === 'unknown'
          ? undefined
          : least.hits.find((x) => x.index === h.index && x.kind === h.kind && x.beside !== true)
      return still ?? { ...h, unsure: true }
    }),
    engagements: sure.engagements.filter((e) => {
      const old = olds.get(e.index)
      return (
        old === undefined ||
        (old !== 'unknown' && least.engagements.some((x) => x.index === e.index))
      )
    }),
  }
}
