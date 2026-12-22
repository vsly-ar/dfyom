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
import type { Direction } from '../../geometry/face'
import { tabLifts, type MaterialBand } from '../../geometry/through-depth'
import { Ok, type AppResult } from '../../../shared/result'

/** Levels this close (mm) count as the stock face, or as a holding level's top. */
const LEVEL_EPS = 1e-6
/** An area (mm²) that counts as none. */
const AREA_EPS = 1e-3

/** A profile of another face whose tabs or skin hold the part. */
export interface HoldElsewhere {
  readonly id: string
  /**
   * From the opposite face: a facing that stays above this z (face frame) leaves the hold whole.
   * Undefined: from a side face or a plane.
   */
  readonly facingZ: number | undefined
}

/** The waste of a framed part on a setup's face (face frame, mm). */
export interface FrameWaste {
  /** The part frame's rectangle on the face: its sides open into the waste. */
  readonly face: FaceRect
  /**
   * The highest z (face frame) of the material that holds the part: the top of a through profile's
   * tabs or onion skin on this face (DF970: every skin, whoever cuts it later, at the highest any
   * setup order leaves them); a cut that reaches it or deeper keeps its frame sides and its slots'
   * ends closed. `-Infinity`: nothing holds the part from this face; `Infinity`: where the hold ends
   * is not known. Undefined: a holding profile on another face (its tabs lie at this face).
   */
  readonly holdZ: number | undefined
  /** `holdZ` of the profiles of this face alone. */
  readonly ownZ: number
  /** DF998: the profiles of other faces whose tabs or skin hold the part (`facingOpening`). */
  readonly elsewhere: readonly HoldElsewhere[]
  /**
   * PF6 (DF917): the frames of the other parts on the stock in the face frame: what the cut takes
   * of the waste keeps out of them. Empty = none.
   */
  readonly others: readonly FaceRect[]
}

type Profile = Extract<OperationGeometry, { kind: 'profile' }>

/**
 * Whether a profile leaves tabs or an onion skin that holds the part. A skin holds it until its own
 * pass or the user's hand cuts it (DF970), so also one that geometry has as a blind cut.
 */
function holds(o: OperationGeometry): o is Profile {
  if (o.kind !== 'profile' || o.roughing === true) return false
  if (o.skin !== undefined) return true
  return o.depth === undefined && (o.tabs.count > 0 || (o.tabs.positions?.length ?? 0) > 0)
}

/** The thickness (mm) of what a profile leaves to hold the part. */
const thick = (o: Profile): number => o.skin?.thickness ?? o.tabs.thickness

/** What runs cut before in another version (DF135 C4): the plan's hidden as-cut removals. */
export interface EarlierCuts {
  readonly cuts: readonly OperationGeometry[]
  /** Some of it can't be placed in the part any more: how high it lifted a hold is not known. */
  readonly unknown: boolean
}

/**
 * The waste on the face of `direction` for a framed part (`face`: `partFace`), from the part's
 * operations (each in its own face frame) and what runs cut `earlier`. Undefined without a frame
 * there.
 */
export function frameWaste(
  face: FaceRect | undefined,
  direction: Direction,
  operations: Iterable<OperationGeometry>,
  stock: StockGeometry,
  others: readonly FaceRect[] = [],
  port?: Region2dPort,
  earlier: EarlierCuts = { cuts: [], unknown: false },
): FrameWaste | undefined {
  if (face === undefined) return undefined
  const all = [...operations, ...earlier.cuts]
  const holding = all.filter(holds)
  const here = holding.filter((o) => (o.direction ?? '+z') === direction && o.plane === undefined)
  const ownZ = ownHoldZ(here, all, stock, port, earlier.unknown)
  const elsewhere = holding
    .filter((o) => !here.includes(o))
    .map((o) => ({
      id: o.id,
      facingZ: isOpposite(o, direction) ? thick(o) - stock.thickness : undefined,
    }))
  return { face, holdZ: elsewhere.length > 0 ? undefined : ownZ, ownZ, elsewhere, others }
}

const isOpposite = (o: Profile, direction: Direction): boolean =>
  o.plane === undefined &&
  ((direction === '+z' && o.direction === '-z') ||
    (direction === '-z' && (o.direction ?? '+z') === '+z'))

/** The highest top (face frame z) of the tabs and skins of `holding`, all on one face. */
function ownHoldZ(
  holding: readonly Profile[],
  all: readonly OperationGeometry[],
  stock: StockGeometry,
  port: Region2dPort | undefined,
  unknown: boolean,
): number {
  if (holding.length === 0) return -Infinity
  if (unknown) return Infinity
  // every opposite cut at a hold counts, in whatever order the setups run: the highest it can end
  const lifts = tabLifts(all, stock, port, new Map(), () => true)
  return Math.max(
    ...holding.flatMap((o) => [
      -stock.thickness + thick(o) + (lifts.get(o.id)?.lift ?? 0),
      // never below where its own toolpath leaves it
      -(o.throughDepth ?? stock.thickness) +
        (o.skin !== undefined ? skinHeight(o.skin) : tabHeight(o)),
    ]),
  )
}

/**
 * The open face of a cut from `onZ` down to `lowest` (face frame z, the true floor: with a floor
 * pass its, DF970) over material `band`: the part frame when the waste may be cut there (the cut
 * starts at the stock face, its floor stays above what holds the part, and no partly cleared or
 * recut column is involved), else the stock face (`stock`, today's open sides).
 */
export function openFaceOf(
  waste: FrameWaste | undefined,
  stock: StockGeometry,
  onZ: number,
  lowest: number,
  band: MaterialBand | undefined,
  partial: boolean,
): { readonly face: FaceRect; readonly waste: boolean } {
  const usable =
    waste !== undefined &&
    waste.holdZ !== undefined &&
    !partial &&
    band?.airDown !== true &&
    onZ >= -LEVEL_EPS &&
    lowest > waste.holdZ + LEVEL_EPS
  return usable ? { face: waste.face, waste: true } : { face: stock, waste: false }
}

/**
 * DF943: the part frame the ends of a pocket's slots may run past into the waste (`slotSplit`),
 * where its sides may open (`asked`: `openFaceOf`'s); undefined: they end as at a wall.
 */
export const slotFrameOf = (
  waste: FrameWaste | undefined,
  asked: { readonly waste: boolean },
): SlotFrame | undefined =>
  waste !== undefined && asked.waste ? { face: waste.face, others: waste.others } : undefined

/** Why a facing stays closed at the part frame. */
export interface FacingClosed {
  readonly reason:
    /** The profile is cut before the facing, or not in the plan. */
    | 'order'
    /** The facing reaches what holds the part. */
    | 'depth'
    /** It covers only a part of the frame, over tabs or a skin of the opposite face. */
    | 'region'
    /** The part is held from a side face or a plane. */
    | 'otherFace'
    /** Earlier runs cut there, where is not known. */
    | 'earlier'
  /** The profile whose tabs or skin do it (with `depth`: where it is on another face). */
  readonly profile?: string
}

/**
 * DF998: where a facing of `region` down to `lowest` runs its overshoot past the part frame. A cut
 * on this face closes over tabs or a skin of the opposite one, but not a facing over the whole
 * frame that the plan cuts before their profile (`cutAfter`: the profiles cut later): the profile
 * then counts their thickness from the faced bottom (`tabLifts`).
 * Doc: docs/plans/proposal-stock-and-part.md#a-facing-and-the-hold-of-the-other-face-df998
 */
export function facingOpening(
  port: Region2dPort,
  region: Region,
  waste: FrameWaste | undefined,
  stock: StockGeometry,
  lowest: number,
  band: MaterialBand | undefined,
  cutAfter: readonly string[],
): { readonly face: FaceRect; readonly waste: boolean; readonly closed?: FacingClosed } {
  const open = { face: stock, waste: false }
  if (waste === undefined) return open
  const closed = facingClosed(port, region, waste, lowest, band, cutAfter)
  if (closed !== undefined) return { ...open, closed }
  return openFaceFor(port, region, { face: waste.face, waste: true }, stock)
}

function facingClosed(
  port: Region2dPort,
  region: Region,
  waste: FrameWaste,
  lowest: number,
  band: MaterialBand | undefined,
  cutAfter: readonly string[],
): FacingClosed | undefined {
  const { elsewhere, ownZ } = waste
  const side = elsewhere.find((h) => h.facingZ === undefined)
  if (side !== undefined) return { reason: 'otherFace', profile: side.id }
  if (elsewhere.length > 0) {
    const whole = port
      .difference(faceRectangle(waste.face), region)
      .mapOr(false, (r) => regionArea(r) < AREA_EPS)
    if (!whole) return { reason: 'region', profile: elsewhere[0]!.id }
    const first = elsewhere.find((h) => !cutAfter.includes(h.id))
    if (first !== undefined) return { reason: 'order', profile: first.id }
    const reached = elsewhere.find((h) => lowest <= h.facingZ! + LEVEL_EPS)
    if (reached !== undefined) return { reason: 'depth', profile: reached.id }
  }
  if (band?.airDown === true || ownZ === Infinity) return { reason: 'earlier' }
  return lowest <= ownZ + LEVEL_EPS ? { reason: 'depth' } : undefined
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
