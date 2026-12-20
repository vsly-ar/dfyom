/**
 * Stock and part PF3: the waste a framed part's toolpaths may use. On the top or the bottom of a
 * framed part, a pocket's or facing's side on the part frame is open into the waste, as a side on
 * the stock edge is (DF61): the toolpath runs past it by the tool's reach (the reach band). The
 * waste is material: the cut there starts at the stock face, never at a faced level inside the
 * frame. Kept out: the waste that holds tabs or an onion skin (a cut whose floor reaches below
 * their top), and workholding (`keepOut`, applied after).
 * Doc: docs/plans/proposal-stock-and-part.md#implementation-pf3
 */
import {
  skinHeight,
  tabHeight,
  type OperationGeometry,
  type StockGeometry,
} from '../../geometry/model'
import { faceRectangle, type FaceRect } from '../../geometry/open-sides'
import { regionArea, type Region } from '../../geometry/2d/model'
import type { Region2dPort } from '../../geometry/2d/port'
import type { Direction } from '../../geometry/face'
import type { MaterialBand } from '../../geometry/through-depth'
import { Ok, type AppResult } from '../../../shared/result'

/** Levels this close (mm) count as the stock face, or as a holding level's top. */
const LEVEL_EPS = 1e-6

/** The waste of a framed part on a setup's face (face frame, mm). */
export interface FrameWaste {
  /** The part frame's rectangle on the face: its sides open into the waste. */
  readonly face: FaceRect
  /**
   * The highest z (face frame) of the material that holds the part: the top of a through
   * profile's tabs or onion skin on this face; a cut down to it or deeper keeps its frame sides
   * closed. `-Infinity`: nothing holds the part from this face. Undefined: a holding profile on
   * another face (its tabs lie at this face): nothing opens.
   */
  readonly holdZ: number | undefined
  /**
   * PF6 (DF917): the frames of the other parts on the stock in the face frame: what the cut takes
   * of the waste keeps out of them. Empty = none.
   */
  readonly others: readonly FaceRect[]
}

/** Whether a profile holds the part by tabs or an onion skin that stays. */
function holds(o: OperationGeometry): o is Extract<OperationGeometry, { kind: 'profile' }> {
  if (o.kind !== 'profile' || o.depth !== undefined || o.roughing === true) return false
  if (o.skin !== undefined) return !o.skin.pass
  return o.tabs.count > 0 || (o.tabs.positions?.length ?? 0) > 0
}

/**
 * The waste on the face of `direction` for a framed part (`face`: `partFace`), from the part's
 * operations (each in its own face frame). Undefined without a frame there.
 */
export function frameWaste(
  face: FaceRect | undefined,
  direction: Direction,
  operations: Iterable<OperationGeometry>,
  stock: StockGeometry,
  others: readonly FaceRect[] = [],
): FrameWaste | undefined {
  if (face === undefined) return undefined
  let holdZ: number | undefined = -Infinity
  for (const o of operations) {
    if (!holds(o)) continue
    if ((o.direction ?? '+z') !== direction || o.plane !== undefined) {
      holdZ = undefined
      break
    }
    const bottom = -(o.throughDepth ?? stock.thickness)
    const top = bottom + (o.skin !== undefined ? skinHeight(o.skin) : tabHeight(o))
    holdZ = Math.max(holdZ, top)
  }
  return { face, holdZ, others }
}

/**
 * The open face of a cut from `onZ` down to `deepest` (face frame z) over material `band`: the
 * part frame when the waste may be cut there (the cut starts at the stock face, its floor stays
 * above what holds the part, and no partly cleared or recut column is involved), else the stock
 * face (`stock`, today's open sides).
 */
export function openFaceOf(
  waste: FrameWaste | undefined,
  stock: StockGeometry,
  onZ: number,
  deepest: number,
  band: MaterialBand | undefined,
  partial: boolean,
): { readonly face: FaceRect; readonly waste: boolean } {
  const usable =
    waste !== undefined &&
    waste.holdZ !== undefined &&
    !partial &&
    band?.airDown !== true &&
    onZ >= -LEVEL_EPS &&
    deepest > waste.holdZ + LEVEL_EPS
  return usable ? { face: waste.face, waste: true } : { face: stock, waste: false }
}

/** The band of a cut opened into the waste: the waste stands at the stock face (no `top`). */
export function wasteBand(band: MaterialBand): MaterialBand {
  return band.bottom === undefined ? {} : { bottom: band.bottom }
}

/**
 * `opened` for `region`: a region wholly in the waste (outside the frame) keeps the stock face's
 * open sides (it is cut as before); a port failure keeps the stock face too.
 */
export function openFaceFor(
  port: Region2dPort,
  region: Region,
  opened: { readonly face: FaceRect; readonly waste: boolean },
  stock: StockGeometry,
): { readonly face: FaceRect; readonly waste: boolean } {
  if (!opened.waste) return opened
  const inFrame = port.intersect(region, faceRectangle(opened.face)).mapOr(0, (r) => regionArea(r))
  return inFrame > 0 ? opened : { face: stock, waste: false }
}

/**
 * PF6 (DF917): `region` (what a cut opened into the waste takes, face frame) without the other
 * parts' frames, so no tool reaches into another part beyond the design's own cut. `region` itself
 * when no frame touches it.
 */
export function keptFromOthers(
  port: Region2dPort,
  region: Region,
  waste: FrameWaste | undefined,
): AppResult<Region> {
  if (waste === undefined || waste.others.length === 0) return Ok(region)
  let out = region
  for (const r of waste.others) {
    const d = port.difference(out, faceRectangle(r))
    if (d.isErr()) return d
    out = d.unwrap()
  }
  return Ok(out)
}

/** Whether a frame of `others` comes within `reach` of rectangle `face` (face frame, mm). */
export function othersNear(face: FaceRect, others: readonly FaceRect[], reach: number): boolean {
  const [x0, y0] = face.at ?? [0, 0]
  const x1 = x0 + face.length
  const y1 = y0 + face.width
  return others.some((o) => {
    const [a0, b0] = o.at ?? [0, 0]
    return (
      a0 < x1 + reach && a0 + o.length > x0 - reach && b0 < y1 + reach && b0 + o.width > y0 - reach
    )
  })
}
