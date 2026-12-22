/**
 * DF1110: what earlier operations of the face cleared beside a sloped floor. A level of the slope
 * (and the slope finish's tool-centre area) whose strip opens into such air is not closed there:
 * the tool may stand in it. The borders are the outlines of the operations themselves (a flat
 * floor at or below the level); the truth before the operation confirms that they are cut.
 * Doc: docs/modes/sloped-floor.md#beside-an-earlier-cut-df1110
 *
 * Pure, headless; the 2D port is passed in.
 */
import { Err, Ok, type AppResult } from '../../../shared/result'
import { line, regionArea, type Region } from '../../geometry/2d/model'
import type { Region2dPort } from '../../geometry/2d/port'
import type { OperationGeometry, StockGeometry } from '../../geometry/model'
import { faceRectangle, openRegion, opensStock } from '../../geometry/open-sides'
import { pocketRegion, regionPocket } from '../../geometry/outline'
import { regionRange } from '../../geometry/slope'
import { materialIn, type SlopeTruth } from '../slope-truth'
import type { RequestContext } from './context'

/** How far (mm) the tool stays off the walls of the earlier cut: no pass rubs along them. */
export const WALL_CLEAR = 0.05
/** Outlines that touch only to this (mm) count as touching. */
const JOINT = 2e-3
/** Less than this (mm²) in common is no opening. */
const LEAST_JOINT = 1e-6
/** Two heights this close (mm) are the same. */
const SAME_Z = 1e-6
/** A cleared area that adds less than this (mm²) to the part gives the tool no room. */
const LEAST_ROOM = 0.01

/** A flat floor of the face: its outline and its Z in the face frame. */
export interface FlatFloor {
  readonly region: Region
  readonly z: number
}

/**
 * The flat floors of the part on the operation's face (blind pockets and region facings, not
 * sloped), whether cut yet or not: `clearedBeside` asks the truth. None without a truth before
 * the operation, on a user plane, or on a tilted or tiled setup.
 */
export function flatFloors(ctx: RequestContext, op: OperationGeometry): FlatFloor[] {
  const { input } = ctx
  if (
    input.slopeTruth === undefined ||
    input.setup.tilt !== undefined ||
    input.tiled === true ||
    op.plane !== undefined
  )
    return []
  const face = input.setup.direction
  const out: FlatFloor[] = []
  for (const o of ctx.partOperations.values()) {
    if (o.id === op.id || o.plane !== undefined || (o.direction ?? '+z') !== face) continue
    if (o.kind !== 'pocket' && o.kind !== 'facing') continue
    if (o.slope !== undefined) continue
    const flat =
      o.kind === 'pocket' ? o : o.region === undefined ? undefined : regionPocket(o, o.region)
    if (flat === undefined) continue
    const { region, onZ, depth } = pocketRegion(flat)
    if (region.pieces.length > 0) out.push({ region, z: onZ - depth })
  }
  return out
}

/** A part of a sloped floor with the cleared area beside it. */
export interface Beside {
  /** The part and the area the tool may use beside it. */
  readonly region: Region
  /** That area alone. */
  readonly cleared: Region
}

/**
 * `part` (what may be cut at `z`) with the area beside it that earlier operations cleared down to
 * `z`, as far as a tool of radius `inset` (its allowance included) needs to take the part from
 * there; undefined where the part opens into none (or holds all of it itself). Only floors at or below `z` count (the tool
 * never reaches a floor), the area keeps `WALL_CLEAR` off everything that stands round it, and
 * what the truth still holds above `z` in it is left out.
 */
export function clearedBeside(
  port: Region2dPort,
  truth: SlopeTruth,
  floors: readonly FlatFloor[],
  part: Region,
  z: number,
  inset: number,
  stock: StockGeometry,
  up: readonly [number, number],
): AppResult<Beside | undefined> {
  const deep = floors.filter((f) => f.z <= z + SAME_Z)
  if (deep.length === 0 || part.pieces.length === 0) return Ok(undefined)
  const { cell } = truth.sample
  const metal = port.intersect(part, faceRectangle(stock))
  if (metal.isErr()) return Err(metal.unwrapErr())
  if (metal.unwrap().pieces.length === 0) return Ok(undefined)
  const span = (d: readonly [number, number]) => {
    const [lo, hi] = regionRange(metal.unwrap(), d)
    return hi - lo
  }
  // the farthest tool position that touches the part still has the tool's width beside it
  const reach = Math.min(span(up), span([-up[1], up[0]])) + 2 * inset + 4 * cell
  // each floor by itself: what stands in one not cut yet takes nothing off its neighbour
  let sum: AppResult<Region> = Ok({ pieces: [] })
  for (const { region: claim } of deep) {
    const cut = port
      // a cell inside the claim: the cells on its walls hold what stands beside it
      .offset(claim, cell)
      .andThen((inner) =>
        inner.pieces.length === 0
          ? Ok(inner)
          : materialIn(port, truth, inner, () => z, 0)
              .andThen((m) => (m.pieces.length === 0 ? Ok(m) : port.offset(m, -2 * cell)))
              .andThen((m) => (m.pieces.length === 0 ? Ok(claim) : port.difference(claim, m))),
      )
    sum = sum.andThen((u) => cut.andThen((k) => port.union(u, k)))
  }
  const cleared = sum.andThen((c) =>
    c.pieces.length > 0 && opensStock(port, c, stock)
      ? openRegion(port, c, stock, 2 * inset)
      : Ok(c),
  )
  if (cleared.isErr()) return Err(cleared.unwrapErr())
  const c = cleared.unwrap()
  if (c.pieces.length === 0) return Ok(undefined)
  // outlines that only touch: joined by a hair of both
  const joint = port
    .offset(part, -JOINT)
    .andThen((a) => port.offset(c, -JOINT).andThen((b) => port.intersect(a, b)))
  if (joint.isErr()) return Err(joint.unwrapErr())
  if (regionArea(joint.unwrap()) < LEAST_JOINT) return Ok(undefined)
  const area = port.union(c, joint.unwrap()).andThen((air) =>
    port
      .union(air, part)
      .andThen((free) => port.offset(free, WALL_CLEAR))
      .andThen((free) => port.intersect(free, air))
      .andThen((a) => port.offset(part, -reach).andThen((near) => port.intersect(a, near))),
  )
  if (area.isErr()) return Err(area.unwrapErr())
  const whole = port.union(part, area.unwrap())
  if (whole.isErr()) return Err(whole.unwrapErr())
  // only what hangs together with the part
  const pieces: Region['pieces'][number][] = []
  for (const piece of whole.unwrap().pieces) {
    const own = port.intersect({ pieces: [piece] }, part)
    if (own.isErr()) return Err(own.unwrapErr())
    if (regionArea(own.unwrap()) >= LEAST_JOINT) pieces.push(piece)
  }
  const region: Region = { pieces }
  const added = port.difference(region, part)
  if (added.isErr()) return Err(added.unwrapErr())
  if (regionArea(added.unwrap()) < LEAST_ROOM) return Ok(undefined)
  return port.intersect(area.unwrap(), region).map((a) => ({ region, cleared: a }))
}

/**
 * The tool-centre area the slope finish gains over cleared areas beside the pocket's `region`: per
 * depth of the floors beside it, the positions whose tool lies in the region and the area cleared
 * to that depth, less those whose tip (`tip(z)`: the half-plane of positions whose tip lies below
 * `z`) would go below that floor. So the tool never reaches an earlier floor; what it cannot reach
 * without is left. Only floors below `top`, the plane's height at the pocket's shallow end, and
 * no position uphill of it.
 * `room`: the region with every such area.
 */
export function finishBeside(
  port: Region2dPort,
  truth: SlopeTruth,
  floors: readonly FlatFloor[],
  region: Region,
  radius: number,
  stock: StockGeometry,
  up: readonly [number, number],
  tip: (z: number) => Region,
  top: number,
): AppResult<{ readonly centre: Region; readonly room: Region } | undefined> {
  let centre: Region | undefined
  let room = region
  for (const z of [...new Set(floors.map((f) => f.z))].filter((f) => f < top - SAME_Z)) {
    const got = clearedBeside(port, truth, floors, region, z, radius, stock, up).andThen(
      (b): AppResult<{ c: Region; r: Region } | undefined> =>
        b === undefined
          ? Ok(undefined)
          : port
              .offset(b.region, radius)
              .andThen((c) => port.difference(c, tip(z)))
              .andThen((c) => port.intersect(c, tip(top)))
              .andThen((c) => overStock(port, c, stock, up))
              .andThen((c) => port.union(room, b.region).map((r) => ({ c, r }))),
    )
    if (got.isErr()) return Err(got.unwrapErr())
    const g = got.unwrap()
    if (g === undefined) continue
    room = g.r
    const sum: AppResult<Region> = centre === undefined ? Ok(g.c) : port.union(centre, g.c)
    if (sum.isErr()) return Err(sum.unwrapErr())
    centre = sum.unwrap()
  }
  return Ok(centre === undefined ? undefined : { centre, room })
}

/**
 * `centre` without what lies farther up or down the slope than its part over the stock: the rows'
 * lines are spread between the area's ends, and an end past the stock's edge alone would leave the
 * strip along the other end uncut.
 */
function overStock(
  port: Region2dPort,
  centre: Region,
  stock: StockGeometry,
  up: readonly [number, number],
): AppResult<Region> {
  return port.intersect(centre, faceRectangle(stock)).andThen((over) => {
    if (over.pieces.length === 0) return Ok(over)
    const [lo, hi] = regionRange(over, up)
    const far = 1e4
    const at = (d: number, s: number): [number, number] => [
      up[0] * d - up[1] * s,
      up[1] * d + up[0] * s,
    ]
    const p = [at(lo, -far), at(hi, -far), at(hi, far), at(lo, far)]
    const band: Region = {
      pieces: [{ outer: { elements: p.map((a, i) => line(a, p[(i + 1) % 4]!)) }, holes: [] }],
    }
    return port.intersect(centre, band)
  })
}
