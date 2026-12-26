/**
 * DF942: which sides of a framed part's pocket the plan's toolpath opens into the waste, for the
 * plan's checks: the toolpath's own rule (`toolpath/requests/waste.ts`) over the plan's material
 * bands, through depths and other parts, and what the tool leaves at the part frame where a side or
 * a slot's end stays closed or another part's frame keeps the tool out.
 * Doc: docs/plans/proposal-stock-and-part.md#plans-checks-at-the-frame-df942
 */
import { partFace } from '../design/workpiece'
import { chainBounds, regionArea, type Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { placeOf, type RestPiece } from '../geometry/2d/rest-material'
import { localStock } from '../geometry/face'
import {
  isAnalyticOperation,
  type OperationGeometry,
  type StockGeometry,
  type Vec2,
} from '../geometry/model'
import {
  faceRectangle,
  ON_EDGE,
  openReach,
  openRegion,
  opensStock,
  rectangleCorners,
  rectangleWallCorner,
  type FaceRect,
} from '../geometry/open-sides'
import { pocketRegion, shapeOutline } from '../geometry/outline'
import { slotSplit, type SlotFrame } from '../geometry/slots'
import {
  facingOpening,
  frameWaste,
  keptFromOthers,
  openFaceFor,
  openFaceOf,
  othersNear,
  slotFrameOf,
  type FacingClosed,
  type FrameWaste,
} from '../toolpath/requests/waste'
import { roughingIdOf } from '../design/operation'
import type { LoadedPlan } from './plan'
import { keepOutFrames } from './planned-copies'
import type { ResolvedStrategy } from './strategy'
import {
  planEarlierCuts,
  planGeometry,
  planMaterialBands,
  planProfilesAfter,
  planThroughDepths,
} from './through'

type Pocket = Extract<OperationGeometry, { kind: 'pocket' }>

/** A pocket on a framed part's top or bottom, as its toolpath opens it (face frame, mm). */
export interface PocketOpening {
  readonly geometry: Pocket
  /** The stock as seen on the face. */
  readonly stock: StockGeometry
  /** The part frame's rectangle. */
  readonly frame: FaceRect
  /** The rectangle its sides open on: the part frame (`waste`), else the stock face. */
  readonly sides: FaceRect
  readonly waste: FrameWaste | undefined
  /** The frame its slots' ends run past; undefined: they stay closed there. */
  readonly slots: SlotFrame | undefined
  /** The slot rule takes its slots (not over a partly cleared region). */
  readonly slotRule: boolean
}

/** The part frame and the waste beside it on operation `g`'s face, as its toolpath reads them. */
function planFrameWaste(
  plan: LoadedPlan,
  g: OperationGeometry,
  port: Region2dPort | undefined,
): { frame: FaceRect; stock: StockGeometry; waste: FrameWaste | undefined } | undefined {
  const frames = keepOutFrames(plan, g.id, port)
  if (frames.frame === undefined) return undefined
  const direction = g.direction ?? '+z'
  const frame = partFace(frames.frame, plan.stock, direction)
  if (frame === undefined) return undefined
  const whole = stockSize(plan)
  const waste = frameWaste(
    frame,
    direction,
    planGeometry(plan, port).values(),
    whole,
    frames.others.flatMap((f) => {
      const r = partFace(f, plan.stock, direction)
      return r === undefined ? [] : [r]
    }),
    port,
    planEarlierCuts(plan, port),
  )
  return { frame, stock: localStock(direction, whole), waste }
}

/**
 * DF998: why the plan's facing `id` stops at its part frame (`facingOpening`, the toolpath's rule);
 * undefined where it runs past it, or has no side there over standing waste.
 */
export function planFacingClosed(
  plan: LoadedPlan,
  id: string,
  port: Region2dPort,
): FacingClosed | undefined {
  const g = planGeometry(plan, port).get(id)
  if (g?.kind !== 'facing' || g.plane !== undefined || g.region === undefined) return undefined
  if (g.slope !== undefined) return undefined
  const on = planFrameWaste(plan, g, port)
  const outline = shapeOutline(g.region)
  if (on === undefined || outline.kind !== 'region') return undefined
  const band = planMaterialBands(plan, port).get(id)
  const after = planProfilesAfter(plan, id, port)
  const { closed } = facingOpening(port, outline.region, on.waste, on.stock, -g.depth, band, after)
  if (closed === undefined) return undefined
  const frame = faceRectangle(on.frame)
  const past = port
    .intersect(outline.region, frame)
    .andThen((own) => port.offset(own, -SIDE))
    .andThen((r) => port.difference(r, frame))
    .andThen((r) => port.intersect(r, faceRectangle(on.stock)))
  return past.mapOr(false, (r) => regionArea(r) > SIDE * SIDE) ? closed : undefined
}

/**
 * FP1: facing `id` as its toolpath sees it: its outline and depth in the face frame, the stock
 * face, the part frame its overshoot runs past into the waste (`frame`; undefined: it does not),
 * and the frames and copies of the other parts. Undefined without its geometry.
 */
export function planFacingFace(
  plan: LoadedPlan,
  id: string,
  port: Region2dPort,
):
  | {
      readonly region: Region
      readonly depth: number
      readonly stock: Region
      readonly frame: Region | undefined
      readonly others: readonly Region[]
    }
  | undefined {
  const g = planGeometry(plan, port).get(id)
  if (g?.kind !== 'facing' || g.plane !== undefined || g.slope !== undefined) return undefined
  const on = planFrameWaste(plan, g, port)
  const whole = on?.stock ?? localStock(g.direction ?? '+z', stockSize(plan))
  const stock = faceRectangle(whole)
  const others = keepOutFrames(plan, id, port).others.flatMap((f) => {
    const r = partFace(f, plan.stock, g.direction ?? '+z')
    return r === undefined ? [] : [faceRectangle(r)]
  })
  if (g.region === undefined)
    return { region: stock, depth: g.depth, stock, frame: undefined, others }
  const outline = shapeOutline(g.region)
  if (outline.kind !== 'region') return undefined
  const band = planMaterialBands(plan, port).get(id)
  const after = planProfilesAfter(plan, id, port)
  const opened = facingOpening(port, outline.region, on?.waste, whole, -g.depth, band, after)
  return port
    .intersect(outline.region, stock)
    .mapOr<ReturnType<typeof planFacingFace>>(undefined, (region) => ({
      region,
      depth: g.depth,
      stock,
      frame: opened.waste ? faceRectangle(opened.face) : undefined,
      others,
    }))
}

const stockSize = (plan: LoadedPlan): StockGeometry => ({
  length: plan.stock.length.canonical,
  width: plan.stock.width.canonical,
  thickness: plan.stock.thickness.canonical,
})

/** How far (mm) a region is grown to see whether it lies on a side of the part frame. */
const SIDE = 0.01

/**
 * How the plan's toolpath opens pocket `id`; undefined when its face has no part frame (a side
 * face, a plane, no frame), or without its geometry.
 */
export function planPocketOpening(
  plan: LoadedPlan,
  id: string,
  strategy: ResolvedStrategy,
  port: Region2dPort | undefined,
): PocketOpening | undefined {
  const g = planGeometry(plan, port).get(id)
  if (g?.kind !== 'pocket' || g.plane !== undefined) return undefined
  const on = planFrameWaste(plan, g, port)
  if (on === undefined) return undefined
  const { frame, stock, waste } = on
  // the true floor, as the toolpath's rule reads it (`requests/pocket.ts`)
  const through = planThroughDepths(plan, port).get(id)
  const floor = through === undefined ? g.onZ - pocketRegion(g).depth : -through
  const lowest =
    strategy.kind !== 'pocket'
      ? floor
      : g.through === true
        ? floor - (strategy.breakthrough ?? 0)
        : floor
  const band = planMaterialBands(plan, port).get(id)
  const partly = band?.partial !== undefined
  const cut = [stock, roughedBefore(plan, id) ? g.onZ : 0, lowest, band, partly] as const
  const asked = openFaceOf(waste, ...cut)
  const opened =
    port === undefined ? asked : openFaceFor(port, pocketRegion(g).region, asked, stock)
  return {
    geometry: g,
    stock,
    frame,
    sides: opened.face,
    waste: opened.waste ? waste : undefined,
    slots: slotFrameOf(waste, asked),
    slotRule: !partly,
  }
}

/** Whether a roughing operation of pocket `id` comes before it (it then cuts the rest only). */
function roughedBefore(plan: LoadedPlan, id: string): boolean {
  const op = plan.part.operations.find((o) => o.id === id)
  const rough = op === undefined ? undefined : roughingIdOf(op)
  const at = (x: string) => plan.operations.findIndex((p) => p.designOperationIds.includes(x))
  return rough !== undefined && at(rough) >= 0 && at(rough) < at(id)
}

/**
 * What a tool of `diameter` leaves in the part at the square ends of `region`'s slots that lie on
 * the part frame, or less than its radius past it, and stay closed; each at its end's middle on the
 * frame.
 */
export function closedFrameEnds(
  region: Region,
  diameter: number,
  allowance: number,
  o: Pick<PocketOpening, 'stock' | 'frame' | 'slots'>,
): RestPiece[] {
  const R = diameter / 2
  const [x0, y0] = o.frame.at ?? [0, 0]
  const hi: Vec2 = [x0 + o.frame.length, y0 + o.frame.width]
  /** How far from `p` inside the frame the ray along `d` leaves it. */
  const exit = (p: Vec2, d: Vec2): number =>
    Math.min(
      ...([0, 1] as const).map((k) =>
        Math.abs(d[k]) < 1e-9 ? Infinity : ((d[k] > 0 ? hi[k] : k === 0 ? x0 : y0) - p[k]) / d[k],
      ),
    )
  return region.pieces
    .filter((p) => p.outer.elements.every((e) => e.kind === 'line'))
    .flatMap(
      (p) => slotSplit({ pieces: [p] }, diameter, allowance, o.stock, undefined, o.slots).slots,
    )
    .flatMap((s) => {
      const L = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1])
      const d: Vec2 = [(s.b[0] - s.a[0]) / L, (s.b[1] - s.a[1]) / L]
      return [
        ...(s.openA || s.wasteA === true ? [] : [{ c: s.a, d: [-d[0], -d[1]] as Vec2 }]),
        ...(s.openB || s.wasteB === true ? [] : [{ c: s.b, d }]),
      ]
    })
    .flatMap(({ c, d }): RestPiece[] => {
      if (c[0] <= x0 || c[1] <= y0 || c[0] >= hi[0] || c[1] >= hi[1]) return []
      const t = exit(c, d)
      // farther than R: the end is a wall inside the part, its corners the design's
      if (t <= ON_EDGE || t > R + ON_EDGE) return []
      const u = Math.min(t, R)
      const area = 2 * R * u - (u * Math.sqrt(R * R - u * u) + R * R * Math.asin(u / R))
      // what the round tool leaves of the square end, ahead of its last centre
      const holds = (p: Vec2): boolean => {
        const [x, y] = [p[0] - c[0], p[1] - c[1]]
        const ahead = x * d[0] + y * d[1]
        return (
          ahead >= 0 && ahead <= u && Math.abs(x * d[1] - y * d[0]) <= R && Math.hypot(x, y) >= R
        )
      }
      const box = {
        min: [c[0] - 2 * R, c[1] - 2 * R] as Vec2,
        max: [c[0] + 2 * R, c[1] + 2 * R] as Vec2,
      }
      return [{ area, at: [c[0] + d[0] * u, c[1] + d[1] * u], place: { box, holds } }]
    })
}

/**
 * What the other parts' frames keep a tool of radius `R` from cutting in the part, of what it
 * reaches of `region` with its sides open (the pocket runs past the frame no farther than they
 * allow); largest first. Nothing where they are out of its reach.
 */
export function keptByOthers(
  port: Region2dPort,
  region: Region,
  R: number,
  allowance: number,
  o: PocketOpening,
): RestPiece[] {
  const { waste } = o
  if (waste === undefined || waste.others.length === 0) return []
  const reach = openReach(R, allowance)
  if (!othersNear(o.frame, waste.others, reach)) return []
  const reached = (r: Region) =>
    port
      .offset(r, R)
      .andThen((c) => port.offset(c, -R))
      .andThen((c) => port.intersect(c, faceRectangle(o.frame)))
  return openRegion(port, region, o.sides, reach)
    .andThen((open) =>
      reached(open).andThen((all) =>
        keptFromOthers(port, open, waste)
          .andThen(reached)
          .andThen((kept) => port.difference(all, kept)),
      ),
    )
    .mapOr<RestPiece[]>([], (left) =>
      left.pieces
        .map((p): RestPiece => {
          const b = chainBounds(p.outer.elements)!
          return {
            area: regionArea({ pieces: [p] }),
            at: [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2],
            place: placeOf(p),
          }
        })
        .filter((p) => p.area > LEFT_SHARE * R * R)
        .sort((a, b) => b.area - a.area),
    )
}

/** Less than this × R² left at the frame (a sharp corner's is 0.21) is the 2D library's noise (under 1e-5). */
const LEFT_SHARE = 0.001

/**
 * Whether a tool of `diameter` leaves material in the part at a corner of a v0.1 rectangle pocket:
 * a corner inside the part; on a closed frame side one whose leftover (up to R from it along each
 * wall) reaches into the part; on an open one a corner another part's frame keeps the tool from, or
 * a slot's end that stays closed.
 */
export function framedWallCorner(
  o: PocketOpening,
  diameter: number,
  allowance: number,
  port: Region2dPort | undefined,
): boolean {
  const { contour, center } = o.geometry.shape
  if (contour.kind !== 'rectangle') return false
  const R = diameter / 2
  const region = pocketRegion(o.geometry).region
  if (o.waste === undefined) {
    const [x, y] = o.frame.at ?? [0, 0]
    const past = ([u, v]: Vec2) =>
      Math.max(x - u, u - x - o.frame.length, y - v, v - y - o.frame.width)
    const sharp = { ...contour, cornerRadius: 0 }
    const vertices = rectangleCorners(center, sharp)
    const corners = rectangleCorners(center, contour)
    const reaching = corners.filter((_, i) => past(vertices[i]!) < R - ON_EDGE)
    return rectangleWallCorner(center, contour, o.stock, (p) =>
      reaching.some((c) => c[0] === p[0] && c[1] === p[1]),
    )
  }
  if (rectangleWallCorner(center, contour, o.sides)) return true
  if (port === undefined) return false
  const slotted =
    o.slotRule &&
    isAnalyticOperation(o.geometry) &&
    (o.geometry.through === true || opensStock(port, region, o.stock))
  return (
    (slotted && closedFrameEnds(region, diameter, allowance, o).length > 0) ||
    (!(slotted && slotSplit(region, diameter, allowance, o.stock).slots.length > 0) &&
      keptByOthers(port, region, R, allowance, o).length > 0)
  )
}
