/**
 * Where the tool's centre may not stand in the slope finish of a sloped facing: the tool rests on
 * the operation's plane, and past an edge of its region the design may stand higher than that plane
 * (a closed edge). Read from the design's own surfaces beside the region, not from what is cut yet:
 * a wall keeps the tool a radius off, a floor or another slope only as far as the tool would cut
 * into it, and an edge where the design is lower (a ridge, the stock's edge, waste) stays open.
 * Doc: docs/modes/sloped-floor.md#closed-edges-of-a-facing-sl1
 *
 * Pure, headless; the 2D port is passed in.
 */
import { Err, Ok, type AppResult } from '../../../shared/result'
import { partIndexOf } from '../../design/merged-ids'
import { chainPointAt } from '../../geometry/2d/measure'
import { line, regionArea, reverseLoop, signedArea, type Region } from '../../geometry/2d/model'
import type { Region2dPort } from '../../geometry/2d/port'
import type { OperationGeometry, StockGeometry, Vec2 } from '../../geometry/model'
import { faceRectangle } from '../../geometry/open-sides'
import { pocketRegion, profileOutlines, regionPocket } from '../../geometry/outline'
import { regionRange, slopeUphill, type SlopeFloor } from '../../geometry/slope'
import { tabOutline } from '../../geometry/tab-hold'
import { faceWaste } from '../../geometry/waste'
import { contactRadius } from '../decorative'
import { contactReach, restOffset } from '../slope-finish'
import { toolProfile } from '../tool-profile'
import type { RequestContext } from './context'
import { frameWaste, keptFromOthers } from './waste'

/** Far enough to stand for a half-plane's open sides (mm). */
export const FAR = 1e5
/** A strip narrower than twice this (mm) between two outlines is none: they share the edge. */
const SEAM = 0.005
/** Two heights this close (mm) are the same. */
const SAME_Z = 1e-6
/** Less than this (mm²) is no surface. */
const LEAST_AREA = 1e-4

/** The half-plane `slope(p) ≤ z` as a large rectangle (face frame). */
export function below(slope: SlopeFloor, z: number): Region {
  const { g, up } = slopeUphill(slope)
  // slope(p) = z0 + g (up · p): the half-plane is up · p ≤ (z − z0) / g
  const edge = (z - slope.z0) / g
  const along: Vec2 = [-up[1], up[0]]
  const at = (s: number, d: number): Vec2 => [along[0] * s + up[0] * d, along[1] * s + up[1] * d]
  const p = [at(-FAR, edge - FAR), at(FAR, edge - FAR), at(FAR, edge), at(-FAR, edge)]
  const loop = { elements: p.map((a, i) => line(a, p[(i + 1) % 4]!)) }
  return { pieces: [{ outer: signedArea(loop) > 0 ? loop : reverseLoop(loop), holes: [] }] }
}

/** A surface of the design on the face: where, and its height (face frame). */
interface Surface {
  readonly region: Region
  readonly floor: SlopeFloor
  /** How far above it the pass's tool rests by its own profile (mm; 0: a level surface). */
  readonly rest: number
}

const level = (z: number): SlopeFloor => ({ gradient: [0, 0], z0: z })

/**
 * How far (of `SEAM`) the line of equal height is moved, in turn: the 2D library drops whole pieces,
 * without an error, where two edges lie 1e-9 to 1e-5 mm apart, as the line of a slope that starts
 * at its region's edge does.
 */
const MOVED = [1, 1.7, 2.6]

/**
 * `region` where `a` lies more than `by` mm above `b`, to `MOVED` of the line where it does. The
 * whole of it when no cut's two sides make up the region: too much is kept out, never too little.
 */
function higher(
  port: Region2dPort,
  region: Region,
  a: SlopeFloor,
  b: SlopeFloor,
  by: number,
): AppResult<Region> {
  const d: SlopeFloor = {
    gradient: [a.gradient[0] - b.gradient[0], a.gradient[1] - b.gradient[1]],
    z0: a.z0 - b.z0,
  }
  if (slopeUphill(d).g < 1e-9) return Ok(d.z0 > by ? region : { pieces: [] })
  const { g } = slopeUphill(d)
  const whole = regionArea(region)
  for (const k of MOVED) {
    const under = below(d, by + k * SEAM * g)
    const parts = port
      .difference(region, under)
      .andThen((over) => port.intersect(region, under).map((rest) => ({ over, rest })))
    if (parts.isErr()) return Err(parts.unwrapErr())
    const { over, rest } = parts.unwrap()
    if (Math.abs(regionArea(over) + regionArea(rest) - whole) <= 1e-6 * whole + LEAST_AREA)
      return Ok(over)
  }
  return Ok(region)
}

/**
 * The tool-centre positions over `region` (of the sloped facing `op`) from which the tool, resting
 * on the slope, would cut into the design beside it; undefined where there are none.
 */
export function closedCentres(
  ctx: RequestContext,
  port: Region2dPort,
  op: OperationGeometry & { readonly slope: SlopeFloor },
  region: Region,
): AppResult<Region | undefined> {
  const profile = toolProfile(ctx.tool)
  const R = ctx.tool.diameter / 2
  const own = op.slope
  const rest = restOffset(profile, slopeUphill(own).g)
  const beside = surfacesBeside(ctx, port, op, region)
  if (beside.isErr()) return Err(beside.unwrapErr())
  let all: Region | undefined
  for (const s of beside.unwrap()) {
    const got = higher(port, s.region, s.floor, own, SAME_Z)
      // outlines that share an edge leave no wall between them
      .andThen((r) => (r.pieces.length === 0 ? Ok(r) : port.offset(r, SEAM)))
      .andThen((r) => (r.pieces.length === 0 ? Ok(r) : port.offset(r, -(R + SEAM))))
      // the tool rests on the slope higher than it would rest on that surface: it clears it
      .andThen((r) => higher(port, r, { ...s.floor, z0: s.floor.z0 + s.rest - rest }, own, SAME_Z))
      .andThen((r) => port.intersect(r, region))
    if (got.isErr()) return Err(got.unwrapErr())
    const r = got.unwrap()
    if (regionArea(r) < LEAST_AREA) continue
    const sum: AppResult<Region> = all === undefined ? Ok(r) : port.union(all, r)
    if (sum.isErr()) return Err(sum.unwrapErr())
    all = sum.unwrap()
  }
  return Ok(all)
}

/**
 * SL6: the tool-centre positions over the sloped pocket `op` nearer to its outline than the tool's
 * radius, where the floor runs up to the surface `onZ` and no wall stands: past that edge the plane
 * lies above the surface, so a tool that rests on it cuts nothing there. The other edges, and what
 * the design keeps higher, hold it off by its radius. `room`: the region and what the tool stands
 * over past it. Undefined where every edge has a wall.
 */
export function openTop(
  ctx: RequestContext,
  port: Region2dPort,
  op: OperationGeometry & { readonly slope: SlopeFloor },
  region: Region,
  onZ: number,
): AppResult<{ readonly centre: Region; readonly room: Region } | undefined> {
  const { gradient, z0 } = op.slope
  const { g, up } = slopeUphill(op.slope)
  const R = ctx.tool.diameter / 2
  // the floor's highest point lies under its surface: a wall all round
  if (g < 1e-9 || z0 + g * regionRange(region, up)[1] < onZ - g * SEAM) return Ok(undefined)
  const past = below({ gradient: [-gradient[0], -gradient[1]], z0: -z0 }, g * SEAM - onZ)
  const room = port
    .offset(region, -2 * R)
    .andThen((near) => port.intersect(near, past))
    .andThen((beyond) => port.union(region, beyond))
  if (room.isErr()) return Err(room.unwrapErr())
  // no farther than the tool needs to touch the floor at its edge
  const last = below(op.slope, onZ - g * contactReach(toolProfile(ctx.tool), g))
  return port
    .offset(room.unwrap(), R)
    .andThen((c) => port.intersect(c, region))
    .andThen((c) => port.intersect(c, last))
    .andThen((c) =>
      closedCentres(ctx, port, op, region).andThen((no) =>
        no === undefined ? Ok(c) : port.difference(c, no),
      ),
    )
    .map((centre) => ({ centre, room: room.unwrap() }))
}

/**
 * DF1450: the same for a decorative pass on the level face `surface` of the facing `op`: its tool's
 * tip goes `depth` below the face, so a surface that stands higher keeps it off by as much as the
 * tool is wide at that height. A surface level with the face or lower stays open: the pass's own
 * inset holds its marks inside the region.
 */
export function closedAround(
  ctx: RequestContext,
  port: Region2dPort,
  op: OperationGeometry,
  region: Region,
  surface: number,
  depth: number,
): AppResult<Region> {
  const own = level(surface)
  return surfacesBeside(ctx, port, op, region).andThen((beside) =>
    beside.reduce<AppResult<Region>>(
      (sum, s) =>
        sum.andThen((all) => {
          const reach = isLevel(s)
            ? contactRadius(ctx.tool, s.floor.z0 - surface + depth)
            : ctx.tool.diameter / 2
          return higher(port, s.region, s.floor, own, SAME_Z)
            .andThen((r) => (r.pieces.length === 0 ? Ok(r) : port.offset(r, SEAM)))
            .andThen((r) => (r.pieces.length === 0 ? Ok(r) : port.offset(r, -(reach + SEAM))))
            .andThen((r) => (r.pieces.length === 0 ? Ok(all) : port.union(all, r)))
        }),
      Ok({ pieces: [] }),
    ),
  )
}

/** The design's surfaces on the face outside `region`: floors, slopes, and the face itself. */
function surfacesBeside(
  ctx: RequestContext,
  port: Region2dPort,
  op: OperationGeometry,
  region: Region,
): AppResult<Surface[]> {
  const face = ctx.input.setup.direction
  const floors: Surface[] = []
  for (const o of ctx.partOperations.values()) {
    if (o.id === op.id || o.plane !== undefined || (o.direction ?? '+z') !== face) continue
    if (o.kind !== 'pocket' && o.kind !== 'facing') continue
    if (o.kind === 'pocket' && o.roughing === true) continue
    const at =
      o.kind === 'pocket'
        ? pocketRegion(o)
        : o.region === undefined
          ? { region: faceRectangle(ctx.stock), onZ: 0, depth: o.depth }
          : pocketRegion(regionPocket(o, o.region))
    if (at.region.pieces.length === 0) continue
    const floor = o.slope ?? level(at.onZ - at.depth)
    const rest =
      o.slope === undefined ? 0 : restOffset(toolProfile(ctx.tool), slopeUphill(o.slope).g)
    floors.push({ region: at.region, floor, rest })
  }
  const waste = wasteBeside(ctx, port)
  if (waste.isErr()) return Err(waste.unwrapErr())
  const { region: free, holds } = waste.unwrap()
  // what nothing lowers stands at the face
  let top = port
    .difference(faceRectangle(ctx.stock), region)
    .andThen((r) => port.difference(r, free))
  const out: Surface[] = [...holds]
  for (const s of floors) {
    top = top.andThen((r) => port.difference(r, s.region))
    let seen = port.difference(s.region, region).andThen((r) => port.difference(r, free))
    // a deeper level floor in it takes its place
    for (const d of floors)
      if (d !== s && isLevel(d) && isLevel(s) && d.floor.z0 < s.floor.z0 - SAME_Z)
        seen = seen.andThen((r) => port.difference(r, d.region))
    if (seen.isErr()) return Err(seen.unwrapErr())
    out.push({ ...s, region: seen.unwrap() })
  }
  return top.map((r) => [...out, { region: r, floor: level(0), rest: 0 }])
}

const isLevel = (s: Surface): boolean => slopeUphill(s.floor).g < 1e-9

/**
 * The waste beside the part (outside its frame and its outlines, less the other parts on the
 * stock), which the tool may cut, and in it what holds the part, as surfaces: a skin along the
 * whole outline, tabs where they stand; whole up to the face when another face's profile holds it
 * or how high is not known.
 */
function wasteBeside(ctx: RequestContext, port: Region2dPort): AppResult<Waste> {
  const { input, stock } = ctx
  const { direction } = input.setup
  const face = faceRectangle(stock)
  const own = partIndexOf(ctx.targets[0]!.id)
  const part = [...ctx.partOperations.values()].filter((o) => partIndexOf(o.id) === own)
  const whole: StockGeometry = {
    length: input.stock.length.canonical,
    width: input.stock.width.canonical,
    thickness: input.stock.thickness.canonical,
  }
  const outline = faceWaste(part, direction, whole, port)?.part()
  const others = ctx.waste?.others ?? []
  const frame = ctx.waste === undefined ? face : faceRectangle(ctx.waste.face)
  const free = (outline == null ? Ok(frame) : port.intersect(frame, outline))
    .andThen((kept) => port.difference(face, kept))
    .andThen((r) => keptFromOthers(port, r, ctx.waste))
  if (free.isErr()) return Err(free.unwrapErr())
  const region = free.unwrap()
  if (region.pieces.length === 0) return Ok({ region, holds: [] })
  const hold =
    ctx.waste ?? frameWaste(stock, direction, part, whole, others, port, input.earlierCuts)!
  if (hold.ownZ === -Infinity && hold.elsewhere.length === 0) return Ok({ region, holds: [] })
  const known = hold.elsewhere.length === 0 && hold.ownZ !== Infinity
  const at = (r: Region): Waste => ({
    region,
    holds: [{ region: r, floor: level(known ? hold.ownZ : 0), rest: 0 }],
  })
  const spots = known ? tabSpots(part, direction, stock) : undefined
  if (spots === undefined) return Ok(at(region))
  return spots
    .reduce<AppResult<Region>>((sum, s) => sum.andThen((r) => port.union(r, s)), Ok({ pieces: [] }))
    .andThen((r) => port.intersect(r, region))
    .map(at)
}

interface Waste {
  readonly region: Region
  readonly holds: readonly Surface[]
}

/** Where the tabs of the face's outlines stand; undefined: a skin holds the part all round. */
function tabSpots(
  part: readonly OperationGeometry[],
  direction: string,
  stock: StockGeometry,
): Region[] | undefined {
  const out: Region[] = []
  for (const o of part) {
    if (o.kind !== 'profile' || o.roughing === true || o.plane !== undefined) continue
    if ((o.direction ?? '+z') !== direction) continue
    if (o.skin !== undefined) return undefined
    for (const one of profileOutlines(o)) {
      const { chain, positions } = tabOutline(one, stock)
      // the tab's band across the slot, whichever way the outline turns there
      const r = Math.hypot(one.tabs.width / 2, one.slotWidth)
      for (const s of positions) {
        const p = chainPointAt(chain, s, true)
        if (p.isErr()) return undefined
        out.push(square(p.unwrap().point, r))
      }
    }
  }
  return out
}

const square = ([u, v]: Vec2, r: number): Region =>
  faceRectangle({ at: [u - r, v - r], length: 2 * r, width: 2 * r })
