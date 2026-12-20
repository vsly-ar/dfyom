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
import type { SlotFrame } from '../../geometry/slots'
import { regionArea, type Region } from '../../geometry/2d/model'
import type { Region2dPort } from '../../geometry/2d/port'
import { localStock, type Direction } from '../../geometry/face'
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
   * DF943: as `holdZ` for the ends of slots, never lower: every onion skin counts (`holdZ` misses
   * those, DF970), and tabs and skins at the highest any setup order can lift them to.
   */
  readonly slotHoldZ: number | undefined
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

const OPPOSITE: Partial<Record<Direction, Direction>> = { '+z': '-z', '-z': '+z' }

/**
 * DF943: the highest top (face frame z) a profile's tabs or onion skin `o` can have, whatever the
 * setup order: on the deepest floor cut from the opposite face that leaves them standing
 * (`tabLifts`). `recut`: as-cut versions of operations count too and are not known here, so they
 * may stand anywhere.
 */
function highestHold(
  o: Extract<OperationGeometry, { kind: 'profile' }>,
  direction: Direction,
  operations: readonly OperationGeometry[],
  thickness: number,
  recut: boolean,
): number {
  if (recut) return Infinity
  const hold = o.skin?.thickness ?? o.tabs.thickness
  let cleared = 0
  for (const c of operations) {
    if ((c.direction ?? '+z') !== OPPOSITE[direction] || c.plane !== undefined) continue
    const floor =
      c.kind === 'facing'
        ? c.depth
        : c.kind === 'pocket' && c.through !== true
          ? c.depth - c.onZ
          : c.kind === 'profile'
            ? (c.depth ?? 0)
            : 0
    if (thickness - floor > hold) cleared = Math.max(cleared, floor)
  }
  return cleared + hold - thickness
}

/**
 * The waste on the face of `direction` for a framed part (`face`: `partFace`), from the part's
 * operations (each in its own face frame). Undefined without a frame there. `recut`: the part has
 * operations cut before in another version (DF135 C4).
 */
export function frameWaste(
  face: FaceRect | undefined,
  direction: Direction,
  operations: Iterable<OperationGeometry>,
  stock: StockGeometry,
  others: readonly FaceRect[] = [],
  recut = false,
): FrameWaste | undefined {
  if (face === undefined) return undefined
  const all = [...operations]
  let slotHoldZ: number | undefined = -Infinity
  for (const o of all) {
    if (o.kind !== 'profile' || o.roughing === true) continue
    const tabs = o.depth === undefined && (o.tabs.count > 0 || (o.tabs.positions?.length ?? 0) > 0)
    if (o.skin === undefined && !tabs) continue
    if ((o.direction ?? '+z') !== direction || o.plane !== undefined) {
      slotHoldZ = undefined
      break
    }
    const { thickness } = localStock(direction, stock)
    slotHoldZ = Math.max(slotHoldZ, highestHold(o, direction, all, thickness, recut))
  }
  let holdZ: number | undefined = -Infinity
  for (const o of all) {
    if (!holds(o)) continue
    if ((o.direction ?? '+z') !== direction || o.plane !== undefined) {
      holdZ = undefined
      break
    }
    const bottom = -(o.throughDepth ?? stock.thickness)
    const top = bottom + (o.skin !== undefined ? skinHeight(o.skin) : tabHeight(o))
    holdZ = Math.max(holdZ, top)
  }
  // never less strict than the sides' rule
  if (holdZ === undefined) slotHoldZ = undefined
  else if (slotHoldZ !== undefined) slotHoldZ = Math.max(slotHoldZ, holdZ)
  return { face, holdZ, slotHoldZ, others }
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

/**
 * DF943: the part frame the ends of a pocket's slots may run past into the waste (`slotSplit`), for
 * a cut as `openFaceOf`'s; undefined: they end as at a wall. Where the sides may open (`openFaceOf`)
 * and the floor stays above `slotHoldZ`.
 */
export function slotFrameOf(
  waste: FrameWaste | undefined,
  ...cut: [
    stock: StockGeometry,
    onZ: number,
    deepest: number,
    band: MaterialBand | undefined,
    partial: boolean,
  ]
): SlotFrame | undefined {
  if (waste?.slotHoldZ === undefined || !openFaceOf(waste, ...cut).waste) return undefined
  return cut[2] > waste.slotHoldZ + LEVEL_EPS
    ? { face: waste.face, others: waste.others }
    : undefined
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
