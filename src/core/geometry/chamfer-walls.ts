/**
 * The walls that stand around a chamfer (hardening DF679): what the operations before it left above
 * its face, whichever of them made it. Band by band from the chamfer's face up to the stock's top,
 * the air is every earlier pocket, hole and facing that goes down to the band; its boundary is the
 * wall, less the stretches another of them cut away and those off the stock. Exact on lines and
 * arcs (no sampled edges), so a round recess gives its radius difference. An edge whose height
 * changes is read height by height, and an open run (single sides, a groove) at its ends too: what
 * lies ahead of them, past a convex corner and beside a ramp (DF709).
 * Doc: docs/modes/hole-slots-and-round-corners.md#the-walls-around-a-chamfer-df679
 *
 * Pure, headless.
 */
import type { AheadWall, ChamferRecess, RampPlace, RecessWall } from './chamfer-recess'
import { intersect } from './2d/crossings'
import { elementClosest, elementPointAt, regionContains } from './2d/measure'
import {
  arc,
  arcRadius,
  chainBounds,
  elementLength,
  line,
  regionLoops,
  type Bounds2,
  type Element,
  type Region,
} from './2d/model'
import { EdgeTopIndex, edgeTopRange } from './edge-top'
import { localStock, type StockSize } from './face'
import { elementTangent, loopSideEnds } from './loop-sides'
import {
  applyPlacement,
  isLoopChamfer,
  isWallChamfer,
  tabHeight,
  type OperationGeometry,
  type LoopChamferGeometry,
  type Placement,
  type Shape,
  type Vec2,
  type WallChamferGeometry,
} from './model'
import {
  loopChamferEdgeLoops,
  loopChamferLiftCorners,
  loopChamferRegion,
  shapeOutline,
  type ProfileGeometry,
} from './outline'
import { slopeZ, type SlopeFloor } from './slope'
import { stockChains } from './stock-edge'
import { grooveRegion, keptWall } from './wall-chamfer'
import { pushAll } from '../../shared/long-arrays'

/** Walls farther than this from the edge (mm) are left out: no chamfer tool is that wide. */
const FAR = 60
/** How far beyond a boundary it is asked whether another cut took the wall (mm). */
const PROBE = 1e-3
/** Heights and clearances compare within this (mm). */
const SAME = 1e-6
/** Material no higher than this above the edge is no wall (mm), as every fit rule. */
const FLAT = 0.01
/** An edge whose height changes is read in at most this many steps of height. */
const HEIGHT_STEPS = 32
/** A wall this far ahead of a tool that stops or ramps is met by none: a radius of Ø60 (mm). */
const AHEAD_FAR = 30
/**
 * A wall ahead that runs neither along nor across the run is read in pieces this long, or this
 * share of how far it is (mm).
 */
const AHEAD_STEP = 1
const AHEAD_SHARE = 0.25
/**
 * A ramp is read in steps this long, or this share of how far up it is, as far as this along the
 * edge (mm).
 */
const RAMP_STEP = 0.5
const RAMP_SHARE = 0.2
const RAMP_FAR = 40
/** No tool's axis runs further than this from the edge (mm). */
const AXIS_FAR = 50

export type ChamferGeometry = Extract<OperationGeometry, { kind: 'chamfer' }>

/** An earlier cut: the air it leaves down to `floor` (the chamfer's frame; −∞: through). */
export interface Air {
  readonly id: string
  readonly region: Region
  readonly elements: readonly Boxed[]
  readonly box: Bounds2 | undefined
  readonly floor: number
  /** Its floor fillet's radius (0: none). */
  readonly fillet: number
  /** A sloped floor: `floor` is its shallowest. */
  readonly slope?: SlopeFloor
}

/** A place where an open run ends: the edge's last point, the way on and the way into the air. */
export interface RunEnd {
  readonly v: Vec2
  readonly out: Vec2
  readonly air: Vec2
  readonly runOut?: true
  readonly ramp?: RampPlace
  readonly corner?: AheadWall['corner']
}

/** A piece of the edge, `ramp` along a ramp past a rounded corner (absent: the edge itself). */
export interface EdgePart {
  readonly e: Element
  readonly ramp?: RampPlace
  /** `e` runs against its loop's own direction (a ramp back along it). */
  readonly back?: true
}

/** What of the edge lies at one height. */
interface Stretch {
  readonly z: number
  readonly parts: readonly EdgePart[]
  readonly ends: readonly RunEnd[]
}

/** An element with its bounds (the far ones are skipped by them). */
interface Boxed {
  readonly e: Element
  readonly box: Bounds2
}
const boxed = (e: Element): Boxed => ({ e, box: chainBounds([e])! })

/** The walls around a chamfer: from its edge, and from the ends of a corner lift's mitres. */
export interface ChamferWalls {
  /** Nearest first. */
  readonly edge: readonly RecessWall[]
  readonly mitre: readonly RecessWall[]
}

/**
 * The walls around `op`, from its face up, left by the operations `built` before it (geometry
 * inputs, design order) in a stock of `stock` size. Only cuts of the chamfer's own face or plane
 * count, and only those sure to leave air: pockets, holes and facings (a sloped floor at its
 * shallowest, unless the edge lies on it) and the slots of profiles (DF1128, by `slots`); a wall
 * taken by a Line or from another side still counts as standing. None for an edge in no earlier
 * cut. `cut` (a plan's order): which of them are made before the chamfer; the material the others
 * leave over the edge is a wall at 0. The edge's own operation counts as made whatever `cut` says,
 * except a profile: its slot is air only where the order says that it is cut.
 */
export function chamferWalls(
  op: ChamferGeometry,
  built: readonly OperationGeometry[],
  stock: StockSize,
  cut: (id: string) => boolean = () => true,
  slots?: SlotOf,
): ChamferWalls {
  // no wall stands on or off the stock's edge, nor a split piece's
  const boxes: (readonly [Vec2, Vec2])[] = []
  let face: Shape | undefined
  if (op.plane === undefined) {
    const { length, width } = localStock(op.direction ?? '+z', stock)
    boxes.push([
      [0, 0],
      [length, width],
    ])
    face = {
      center: [length / 2, width / 2],
      contour: { kind: 'rectangle', length: length + 2, width: width + 2, cornerRadius: 0 },
    }
  }
  const designed = airsOf(op, built, face)
  const made = built.filter((o) => o.id === op.edgeOf || cut(o.id))
  // DF1128: the slots only ever take walls away, so they are no part of what the design opens
  const slotted = slots !== undefined && made.some((o) => o.kind === 'profile' && cut(o.id))
  const { top, airs } =
    made.length === built.length && !slotted
      ? designed
      : airsOf(
          op,
          made,
          face,
          slotted ? (o) => (cut(o.id) ? slots(o) : undefined) : undefined,
          op.plane === undefined ? localStock(op.direction ?? '+z', stock).thickness : undefined,
        )
  const loop = isLoopChamfer(op) ? op : undefined
  const mitres: Element[] =
    loop !== undefined && loop.cornerLift === true
      ? loopChamferLiftCorners(loop).map((c) => {
          const end: Vec2 = [
            c.v[0] + (c.bisector[0] * loop.width) / c.sinHalf,
            c.v[1] + (c.bisector[1] * loop.width) / c.sinHalf,
          ]
          return line(end, end)
        })
      : []
  const cell = loop?.edge.within
  if (cell !== undefined) boxes.push([cell.min, cell.max])
  const around: Around = { op, designed, top, airs, boxes, stock, across: acrossOf(op) }
  const { parts, ends } = edgeOfRun(op)
  const edge: RecessWall[] = []
  const mitre: RecessWall[] = []
  for (const s of stretchesOf(op, parts, ends)) {
    edge.push(...wallsAt(s, around))
    if (mitres.length > 0)
      mitre.push(
        ...wallsAt({ z: s.z, parts: mitres.map((e) => ({ e })), ends: [] }, around, s.parts),
      )
  }
  if (loop !== undefined) pushAll(edge, ownRim(loop, around, ends))
  return { edge: nearestWalls(edge), mitre: nearestWalls(mitre) }
}

/** What stands around a chamfer, and which side of its edge a wall lies on. */
interface Around {
  readonly op: ChamferGeometry
  /** The cuts as designed, whatever the plan's order. */
  readonly designed: Cuts
  /** The top of the material around, and the cuts made before the chamfer. */
  readonly top: number
  readonly airs: readonly Air[]
  readonly boxes: readonly (readonly [Vec2, Vec2])[]
  readonly stock: StockSize
  /** Whether the point of a wall lies across the air beside the edge; undefined: none does. */
  readonly across: ((p: Vec2) => boolean) | undefined
}

/**
 * The walls around the stretch `s` of the edge, band by band from its height up; `under`: the
 * edge it is asked of whether a cut is open above it (default: `s` itself).
 */
function wallsAt(s: Stretch, around: Around, under: readonly EdgePart[] = s.parts): RecessWall[] {
  const { op, designed, top, airs, boxes, stock, across } = around
  const { z: foot, parts, ends } = s
  if (foot >= -SAME || top - foot <= FLAT || parts.length === 0) return []
  const frame = op.plane?.frame
  // the floor the edge itself lies on rises beside it as the edge does: no wall
  const raised = new Set([...designed.airs, ...airs].filter((a) => liesOn(a, under, op)))
  const isOpen = (a: Air, z: number) => a.floor <= z + SAME || raised.has(a)
  const over = (cuts: Cuts, e: Element, at: number, z: number) =>
    z >= cuts.top - SAME ||
    cuts.airs.some((a) => a.id !== op.edgeOf && isOpen(a, z) && holds(a, e, at))
  const out: RecessWall[] = []
  const floors = [
    ...new Set(airs.map((a) => a.floor).filter((z) => z > foot + SAME && z < top - SAME)),
  ].sort((a, b) => a - b)
  let z = foot
  for (const next of [...floors, top]) {
    const floor = z
    z = next
    const asked = under.flatMap(({ e }) => EDGE_AT.map((at) => ({ e, at })))
    const free = asked.filter(({ e, at }) => over({ top, airs }, e, at, floor))
    const height = Number.isFinite(next) ? { height: next - foot } : {}
    // material right on the edge: a cut that the plan makes later or not at all was to open it, or
    // a groove runs in the open with its kept side within a wall
    const closed = asked.filter((x) => !free.includes(x))
    if (
      closed.some(({ e, at }) => over(designed, e, at, floor)) ||
      closed.some(({ e, at }) => grooveOpen(op, elementPointAt(e, at).point, airs, floor))
    )
      out.push({ clearance: 0, ...height })
    // the edge in no other cut: nothing is known of what is open above it
    if (free.length === 0) continue
    for (const a of airs.filter((x) => isOpen(x, floor))) {
      const standing = a.elements.flatMap((e) =>
        standingPieces(e, a, { airs, raised, boxes, floor, next }).filter(
          (x) => frame === undefined || inStock(x, floor, frame, stock),
        ),
      )
      const fillet =
        a.fillet > 0 && a.floor + a.fillet > floor + SAME
          ? { fillet: { radius: a.fillet, from: a.floor - foot } }
          : {}
      for (const ramp of new Set(parts.map((x) => x.ramp))) {
        const from = parts.filter((x) => x.ramp === ramp).map((x) => boxed(x.e))
        const add = (walls: readonly Element[], far?: true) => {
          const clearance = nearest(from, walls)
          if (clearance < FAR)
            out.push({
              clearance,
              ...height,
              ...fillet,
              ...(far ? { across: far } : {}),
              ...(ramp === undefined ? {} : { ramp }),
            })
        }
        if (across === undefined) add(standing)
        else {
          // walls on the edge's own side (a boss on the part) and across the air
          add(standing.filter((x) => WALL_AT.some((at) => !across(elementPointAt(x, at).point))))
          add(
            standing.filter((x) => WALL_AT.some((at) => across(elementPointAt(x, at).point))),
            true,
          )
        }
      }
      for (const end of ends)
        for (const ahead of standing.flatMap((x) => aheadOf(x, end)))
          out.push({
            ...aheadWall(ahead, end),
            ...height,
            ...fillet,
            ...(end.ramp === undefined ? {} : { ramp: end.ramp }),
          })
    }
  }
  return out
}

/** Where along a wall's piece it is asked which side of the edge it lies on. */
const WALL_AT = [0.001, 0.5, 0.999]

/** Whether a cut open at `z` holds the middle of `op`'s groove beside the point `p` of its edge. */
function grooveOpen(op: ChamferGeometry, p: Vec2, airs: readonly Air[], z: number): boolean {
  if (!isWallChamfer(op)) return false
  const near = op.wall.elements
    .map((e) => elementClosest(e, p))
    .map((q) => ({ q, d: Math.hypot(q[0] - p[0], q[1] - p[1]) }))
    .reduce((a, b) => (b.d < a.d ? b : a))
  return airs.some(
    (a) => a.id !== op.edgeOf && a.floor <= z + SAME && regionContains(a.region, near.q),
  )
}

/** Whether `a`'s sloped floor is the surface the edge `parts` of `op` lie on. */
function liesOn(a: Air, parts: readonly EdgePart[], op: ChamferGeometry): boolean {
  const { slope } = a
  if (slope === undefined) return false
  const top = isLoopChamfer(op) ? op.edge.top : undefined
  const height = top === undefined ? undefined : new EdgeTopIndex(top)
  return parts.some(({ e }) => {
    const { point } = elementPointAt(e, 0.5)
    const z = height?.at(point) ?? op.onZ
    return regionContains(a.region, point) && Math.abs(slopeZ(slope, point) - z) <= 5 * FLAT
  })
}

/**
 * Which points lie across the air beside the edge: of an outside edge, those off the part; of a
 * groove's kept wall, those on its other side. Undefined for an inside edge: its walls are beyond.
 */
function acrossOf(op: ChamferGeometry): ((p: Vec2) => boolean) | undefined {
  if (isWallChamfer(op)) {
    const { elements, side } = op.wall
    return (p) => {
      let best: { d: number; left: boolean } | undefined
      for (const e of elements) {
        const q = elementClosest(e, p)
        const d = Math.hypot(p[0] - q[0], p[1] - q[1])
        if (best !== undefined && d >= best.d) continue
        const { tangent: t } = elementPointAt(e, paramOf(e, p))
        best = { d, left: t[0] * (p[1] - q[1]) - t[1] * (p[0] - q[0]) > 0 }
      }
      return best !== undefined && best.left !== (side === 'left')
    }
  }
  if (!isLoopChamfer(op) || op.edge.side !== 'outside') return undefined
  const part = loopChamferRegion(op)
  return (p) => !regionContains(part, p)
}

/**
 * DF709: what a run-out past a convex corner meets in the edge's own cut: the rims it would cross
 * from the air into the material, at the face; not the sides that meet at the corner.
 */
function ownRim(op: LoopChamferGeometry, around: Around, ends: readonly RunEnd[]): RecessWall[] {
  const { airs, boxes } = around
  const outs = ends.filter((x) => x.runOut === true)
  if (outs.length === 0) return []
  const top = op.edge.top === undefined ? undefined : new EdgeTopIndex(op.edge.top)
  const loops = loopChamferEdgeLoops(op).map((l) => l.loop)
  const elements = loops.flatMap((l) => l.elements).map(boxed)
  const own: Air = {
    id: op.edgeOf,
    region: loopChamferRegion(op),
    elements,
    box: chainBounds(elements.map((x) => x.e)),
    floor: -Infinity,
    fillet: 0,
  }
  return outs.flatMap((end) => {
    const face = top?.at(end.v) ?? op.onZ
    // a cut below the face takes the rim along
    const deeper = airs.filter((a) => a.id !== op.edgeOf && a.floor < face - FLAT)
    const scene = { airs: [own, ...deeper], raised: new Set<Air>(), boxes, floor: face, next: face }
    return elements
      .filter(({ e }) => !meets(e, end.v))
      .flatMap((e) => standingPieces(e, own, scene))
      .filter((x) =>
        WALL_AT.some((at) => {
          const { tangent: t } = elementPointAt(x, at)
          return -t[1] * end.out[0] + t[0] * end.out[1] < -1e-6
        }),
      )
      .flatMap((x) => aheadOf(x, end))
      .map((ahead): RecessWall => ({ ...aheadWall(ahead, end), height: 0 }))
  })
}

const meets = (e: Element, v: Vec2): boolean =>
  [e.a, e.b].some((p) => Math.hypot(p[0] - v[0], p[1] - v[1]) <= SAME)

/** A wall ahead of `end`; its clearance is its distance from the edge's last point. */
const aheadWall = (w: AheadWall, end: RunEnd): RecessWall => ({
  clearance: Math.hypot(w.along, Math.max(0, w.from, -w.to)),
  ahead: {
    ...w,
    ...(end.runOut === true ? { runOut: true } : {}),
    ...(end.corner === undefined ? {} : { corner: end.corner }),
  },
})

/** The parts of the wall `x` ahead of `end`, each as the box around it in the run's own axes. */
function aheadOf(x: Element, end: RunEnd): AheadWall[] {
  const { v, out, air } = end
  const at = (p: Vec2): Vec2 => {
    const d: Vec2 = [p[0] - v[0], p[1] - v[1]]
    return [d[0] * out[0] + d[1] * out[1], -(d[0] * air[0] + d[1] * air[1])]
  }
  const side = (k: number): Vec2 => [v[0] + air[0] * k * 4 * FAR, v[1] + air[1] * k * 4 * FAR]
  return pieces(boxed(x), [boxed(line(side(-1), side(1)))]).flatMap((e) => {
    if (at(elementPointAt(e, 0.5).point)[0] <= PROBE) return []
    const [a, b] = [at(e.a), at(e.b)]
    const square =
      e.kind === 'line' && (Math.abs(a[0] - b[0]) < SAME || Math.abs(a[1] - b[1]) < SAME)
    const near = elementClosest(e, v)
    const far = Math.hypot(near[0] - v[0], near[1] - v[1])
    const long = Math.max(AHEAD_STEP, far * AHEAD_SHARE)
    const n = square ? 1 : Math.max(1, Math.ceil(elementLength(e) / long))
    // how far an arc bows out of the chord between two of its points
    const bow =
      e.kind === 'arc' ? arcRadius(e) * (1 - Math.cos(elementLength(e) / n / arcRadius(e) / 2)) : 0
    return Array.from({ length: n }, (_, i): AheadWall => {
      const p = at(elementPointAt(e, i / n).point)
      const q = at(elementPointAt(e, (i + 1) / n).point)
      return {
        along: Math.max(0, Math.min(p[0], q[0]) - bow),
        from: Math.min(p[1], q[1]) - bow,
        to: Math.max(p[1], q[1]) + bow,
      }
    }).filter(
      (w) =>
        Math.hypot(w.along, Math.max(0, w.from, -w.to)) < (end.runOut === true ? FAR : AHEAD_FAR),
    )
  })
}

/** Where along an edge's element it is asked whether a cut is open above it. */
const EDGE_AT = [0.25, 0.5, 0.75]
const holds = (a: Air, e: Element, s: number): boolean =>
  regionContains(a.region, elementPointAt(e, s).point)

/** Points a wall on a user plane is looked for in the stock at. */
const PLANE_STEPS = 16

/** Whether stock stands over the stretch `e` of a wall on a user plane, from `z` up. */
function inStock(e: Element, z: number, frame: Placement, stock: StockSize): boolean {
  for (let i = 0; i <= PLANE_STEPS; i++) {
    const { point } = elementPointAt(e, i / PLANE_STEPS)
    const p = applyPlacement(frame, [point[0], point[1], z])
    let [lo, hi] = [0, Infinity]
    const size = [stock.length, stock.width, stock.thickness]
    for (let k = 0; k < 3; k++) {
      // the stock's top is at 0 in the part frame
      const [min, max] = k === 2 ? [-size[2]!, 0] : [0, size[k]!]
      const d = frame.n[k]!
      if (Math.abs(d) < 1e-12) {
        if (p[k]! <= min || p[k]! >= max) hi = -1
        continue
      }
      const [a, b] = [(min - p[k]!) / d, (max - p[k]!) / d]
      lo = Math.max(lo, Math.min(a, b))
      hi = Math.min(hi, Math.max(a, b))
    }
    if (hi - lo > PROBE) return true
  }
  return false
}

/** The top of the material around and the earlier cuts of the chamfer's own face or plane. */
export interface Cuts {
  readonly top: number
  readonly airs: readonly Air[]
}

/**
 * DF1128: the slot a profile cuts, as a region of its face frame; undefined where it is not known
 * (no 2D layer, a failed offset): the profile then takes no wall.
 */
export type SlotOf = (op: ProfileGeometry) => Region | undefined

/**
 * How deep a profile's slot is air all along (z in its face frame): a blind one's floor, a skinned
 * one's skin, a through one's highest tab; undefined where that is not known.
 */
function slotFloor(o: ProfileGeometry, thickness: number | undefined): number | undefined {
  if (o.depth !== undefined) return -o.depth
  const tabs = o.tabs.positions === undefined ? o.tabs.count : o.tabs.positions.length
  if (tabs === 0) return -Infinity
  return thickness === undefined ? undefined : -(o.throughDepth ?? thickness) + tabHeight(o)
}

/**
 * `face`: the whole face, on a stock side. `slots`: the profiles whose slots count (default none).
 * The slot of an inside profile that is the edge's own operation never does: what it leaves
 * standing lies across the air, not beyond the edge.
 */
export function airsOf(
  op: ChamferGeometry,
  built: readonly OperationGeometry[],
  face?: Shape,
  slots?: SlotOf,
  thickness?: number,
): Cuts {
  const airs: Air[] = []
  // on a plane that is not faced the stock above it has no known top
  let top = op.plane === undefined ? 0 : Infinity
  const add = (
    id: string,
    shape: Parameters<typeof shapeOutline>[0],
    floor: number,
    fillet: number,
    slope?: SlopeFloor,
  ) => {
    const outline = shapeOutline(shape)
    if (outline.kind === 'region') addRegion(id, outline.region, floor, fillet, slope)
  }
  const addRegion = (
    id: string,
    region: Region,
    floor: number,
    fillet: number,
    slope?: SlopeFloor,
  ) => {
    const elements = regionLoops(region).flatMap((l) => l.elements)
    airs.push({
      id,
      region,
      elements: elements.map(boxed),
      box: chainBounds(elements),
      floor,
      fillet,
      ...(slope === undefined ? {} : { slope }),
    })
  }
  // a groove's own cut: what its Line took beside the edge and up from there
  const groove = isWallChamfer(op) ? grooveRegion(op.wall) : undefined
  if (groove !== undefined) addRegion(op.edgeOf, groove, -Infinity, 0)
  for (const o of built) {
    // on the chamfer's own face or plane
    if (o.plane?.id !== op.plane?.id || (o.direction ?? '+z') !== (op.direction ?? '+z')) continue
    if (o.kind === 'facing') {
      if (o.region !== undefined) add(o.id, o.region, -o.depth, 0, o.slope)
      else {
        top = Math.min(top, -o.depth)
        if (o.slope !== undefined && face !== undefined) add(o.id, face, -o.depth, 0, o.slope)
      }
    } else if (o.kind === 'pocket' && o.roughing !== true) {
      if (o.through === true) add(o.id, o.shape, -Infinity, 0)
      else add(o.id, o.shape, o.onZ - o.depth, o.floorRadius, o.slope)
    } else if (o.kind === 'drilling')
      add(
        o.id,
        { center: o.center, contour: { kind: 'circle', radius: o.diameter / 2 } },
        o.bottom.kind === 'through' ? -Infinity : o.onZ - o.bottom.depth,
        0,
      )
    else if (o.kind === 'profile' && o.roughing !== true && slots !== undefined) {
      if (o.id === op.edgeOf && o.side !== 'outside') continue
      const floor = slotFloor(o, thickness)
      const region = floor === undefined ? undefined : slots(o)
      if (floor !== undefined && region !== undefined) addRegion(o.id, region, floor, 0)
    }
  }
  return { top, airs }
}

/** The chamfer's edge: the circle, or the chosen loops and sides of a general edge. */
function edgeElements(op: Exclude<ChamferGeometry, WallChamferGeometry>): Element[] {
  if (!isLoopChamfer(op)) {
    const [x, y] = op.center
    const start: Vec2 = [x + op.edgeDiameter / 2, y]
    return [arc(start, start, op.center, true)]
  }
  // a stock face's outline: the chosen sides where it survives, round its clipped corners
  if (op.edge.stock !== undefined)
    return stockChains(op, 0, 0)
      .flatMap((c) => c.segs)
      .map((x) => {
        if (x.kind === 'line') return line(x.from, x.to)
        const at = (a: number): Vec2 => [
          x.center[0] + x.radius * Math.cos(a),
          x.center[1] + x.radius * Math.sin(a),
        ]
        return arc(at(x.start), at(x.start + x.sweep), x.center, x.sweep > 0)
      })
  const chosen = loopChamferEdgeLoops(op)
    .filter((l) => l.chosen)
    .flatMap((l) => l.loop.elements.filter((_, i) => l.elements?.[i] !== false))
  const box = op.edge.within
  // on a split piece: the source's edge within the piece's cell
  return box === undefined
    ? chosen
    : chosen
        .flatMap((e) => pieces(boxed(e), sidesOf(box.min, box.max)))
        .filter(inside(box.min, box.max))
}

/**
 * The edge as the tool runs along it and where an open run ends: a groove's kept wall and its ends;
 * single sides, the ramps past their rounded corners and their ends (`loopSideEnds`). A stock
 * side's run ends off the stock, where nothing stands.
 */
export function edgeOfRun(op: ChamferGeometry): {
  readonly parts: readonly EdgePart[]
  readonly ends: readonly RunEnd[]
} {
  if (isWallChamfer(op)) {
    const kept = keptWall(op.wall) ?? []
    const [first, last] = [kept[0], kept.at(-1)]
    const parts = kept.map((e) => ({ e }))
    if (op.wall.closed === true || first === undefined || last === undefined)
      return { parts, ends: [] }
    // the groove's air lies right of a wall kept on its left
    const air = (t: Vec2): Vec2 => (op.wall.side === 'left' ? [t[1], -t[0]] : [-t[1], t[0]])
    const [a, b] = [elementTangent(first, 'a'), elementTangent(last, 'b')]
    return {
      parts,
      ends: [
        { v: first.a, out: [-a[0], -a[1]], air: air(a) },
        { v: last.b, out: b, air: air(b) },
      ],
    }
  }
  const parts: EdgePart[] = edgeElements(op).map((e) => ({ e }))
  const ends: RunEnd[] = []
  if (isLoopChamfer(op) && op.edge.sides !== undefined)
    for (const { v, kind, turn, out, air, next } of loopSideEnds(op)) {
      const { loop, elements: flags } = loopChamferEdgeLoops(op)[next.loop]!
      const e = loop.elements[next.element]!
      // an inside corner, sharp or round: a tool wider than it stops short of it
      const round = kind === 'tangent' && e.kind === 'arc' && e.ccw ? arcRadius(e) : undefined
      const corner =
        kind === 'concave'
          ? { room: 0, short: Math.tan(turn / 2) }
          : round === undefined
            ? undefined
            : { room: round, short: Math.tan(Math.min(Math.PI, elementLength(e) / round) / 2) }
      ends.push({
        v,
        out,
        air,
        ...(kind === 'convex' ? { runOut: true as const } : {}),
        ...(corner === undefined ? {} : { corner }),
      })
      if (kind !== 'tangent') continue
      const ramp = rampAlong(loop.elements, flags!, next)
      pushAll(parts, ramp.parts)
      pushAll(ends, ramp.ends)
    }
  return { parts, ends }
}

/**
 * The ramp out of the chosen sides along the unchosen ones from `next` on, over half of them at
 * most (`sideRuns`), in pieces of `RAMP_STEP`, each with how far up the ramp it starts and the end
 * a ramp stopping on it would have.
 */
function rampAlong(
  elements: readonly Element[],
  chosen: readonly boolean[],
  next: { readonly element: number; readonly step: 1 | -1 },
): { readonly parts: readonly EdgePart[]; readonly ends: readonly RunEnd[] } {
  const n = elements.length
  const sides: Element[] = []
  for (let i = next.element; !chosen[i] && sides.length < n; i = (i + next.step + n) % n)
    sides.push(elements[i]!)
  let left = Math.min(RAMP_FAR, sides.reduce((sum, e) => sum + elementLength(e), 0) / 2)
  let gone = { along: 0, turn: 0 }
  const parts: EdgePart[] = []
  const ends: RunEnd[] = []
  for (const e of sides) {
    const whole = elementLength(e)
    // the air is on a loop's left: an arc about a centre there turns towards it
    const bend = e.kind === 'arc' ? (e.ccw ? 1 : -1) / arcRadius(e) : 0
    for (let s = 0; s < whole - PROBE && left > PROBE;) {
      const up: RampPlace = bend > 0 ? { ...gone, room: 1 / bend } : gone
      const d = Math.min(Math.max(RAMP_STEP, gone.along * RAMP_SHARE), whole - s, left)
      const at = (x: number) => elementPointAt(e, next.step > 0 ? x / whole : 1 - x / whole)
      const { point, tangent: t } = at(s + d)
      const from = at(s).point
      parts.push({
        e:
          e.kind === 'line'
            ? line(from, point)
            : arc(from, point, e.centre, e.ccw === next.step > 0),
        ramp: up,
        ...(next.step < 0 ? { back: true as const } : {}),
      })
      ends.push({
        v: point,
        out: [t[0] * next.step, t[1] * next.step],
        air: [-t[1], t[0]],
        ramp: up,
      })
      gone = { along: gone.along + d, turn: gone.turn + d * bend }
      left -= d
      s += d
    }
    if (left <= PROBE) break
  }
  return { parts, ends }
}

/**
 * The edge by height: whole when it is level, else cut where its height (`edge.top`) passes from
 * one of `HEIGHT_STEPS` steps to another, each stretch at its lowest. The step between two samples
 * belongs to the lower one: there the tool still stands low.
 */
function stretchesOf(
  op: ChamferGeometry,
  parts: readonly EdgePart[],
  ends: readonly RunEnd[],
): Stretch[] {
  const top = isLoopChamfer(op) ? op.edge.top : undefined
  if (top === undefined) return [{ z: op.onZ, parts, ends }]
  const [lo, hi] = edgeTopRange(top)
  const stepOf = (z: number) =>
    Math.min(HEIGHT_STEPS - 1, Math.floor(((z - lo) / (hi - lo)) * HEIGHT_STEPS + 1e-9))
  const cuts: Vec2[] = []
  for (const c of top.chains)
    c.forEach((p, i) => {
      const [a, b] = [c[i - 1], c[i + 1]]
      if (
        a === undefined ||
        b === undefined ||
        stepOf(Math.min(a[2], p[2])) !== stepOf(Math.min(p[2], b[2]))
      )
        cuts.push([p[0], p[1]])
    })
  const index = new EdgeTopIndex(top)
  const height = (p: Vec2) => index.at(p) ?? op.onZ
  const out = new Map<number, { z: number; parts: EdgePart[]; ends: RunEnd[] }>()
  const at = (z: number) => {
    const k = stepOf(z)
    let s = out.get(k)
    if (s === undefined) out.set(k, (s = { z, parts: [], ends: [] }))
    s.z = Math.min(s.z, z)
    return s
  }
  for (const { e, ramp } of parts) {
    const on = cuts.filter((p) => {
      const q = elementClosest(e, p)
      return Math.hypot(q[0] - p[0], q[1] - p[1]) <= PROBE
    })
    for (const x of piecesAt(
      e,
      on.map((p) => paramOf(e, p)),
    ))
      at(Math.min(...[0, 0.5, 1].map((u) => height(elementPointAt(x, u).point)))).parts.push({
        e: x,
        ...(ramp === undefined ? {} : { ramp }),
      })
  }
  for (const end of ends) at(height(end.v)).ends.push(end)
  return [...out.values()]
}

/** What stands beside a cut in one band: the cuts made, the floors that are no wall, the bounds. */
interface Scene {
  readonly airs: readonly Air[]
  readonly raised: ReadonlySet<Air>
  readonly boxes: readonly (readonly [Vec2, Vec2])[]
  /** The band's foot and top. */
  readonly floor: number
  readonly next: number
}

/**
 * The stretches of the element `e` of `a`'s boundary where material stands in the band: not where
 * another cut goes on beyond it down to the band's foot, nor on or off an edge of the boxes, nor
 * where `a`'s own sloped floor comes up to the band's top.
 */
function standingPieces(e: Boxed, a: Air, scene: Scene): Element[] {
  const { airs, raised, boxes, floor, next } = scene
  const others = airs.filter(
    (o) =>
      o !== a &&
      (o.floor <= floor + SAME || o.slope !== undefined) &&
      o.box !== undefined &&
      apart(o.box, e.box) <= PROBE,
  )
  const cuts = [
    ...others.flatMap((o) => o.elements),
    ...boxes.flatMap(([min, max]) => sidesOf(min, max)),
  ]
  // a slope is straight along a line: what holds at both ends of a piece holds between them
  const slopeAt = (o: Air, x: Element, low: boolean) =>
    (low ? Math.min : Math.max)(
      ...[0, 0.5, 1].map((u) => slopeZ(o.slope!, elementPointAt(x, u).point)),
    )
  return pieces(e, cuts).filter((x) => {
    const { point, tangent } = elementPointAt(x, 0.5)
    // the air is on a region loop's left: just beyond the wall is on its right
    const p: Vec2 = [point[0] + tangent[1] * PROBE, point[1] - tangent[0] * PROBE]
    return (
      (a.slope === undefined || slopeAt(a, x, true) < next - FLAT) &&
      boxes.every(
        ([min, max]) => p[0] > min[0] && p[0] < max[0] && p[1] > min[1] && p[1] < max[1],
      ) &&
      !others.some(
        (o) =>
          regionContains(o.region, p) &&
          (o.floor <= floor + SAME || raised.has(o) || slopeAt(o, x, false) <= floor + FLAT),
      )
    )
  })
}

/** The least distance from `from` to `walls`; `FAR` when none is nearer. */
function nearest(from: readonly Boxed[], walls: readonly Element[]): number {
  let best = FAR
  const near = walls
    .map(boxed)
    .map((w) => ({ w, d: from.reduce((m, f) => Math.min(m, apart(f.box, w.box)), Infinity) }))
    .sort((a, b) => a.d - b.d)
  for (const { w, d } of near) {
    if (d >= best) break
    for (const f of from) if (apart(f.box, w.box) < best) best = Math.min(best, distance(f.e, w.e))
  }
  return best
}

/** The four sides of a box. */
function sidesOf(min: Vec2, max: Vec2): Boxed[] {
  const b: Vec2 = [max[0], min[1]]
  const d: Vec2 = [min[0], max[1]]
  return [line(min, b), line(b, max), line(max, d), line(d, min)].map(boxed)
}

const inside =
  (min: Vec2, max: Vec2) =>
  (e: Element): boolean => {
    const { point: p } = elementPointAt(e, 0.5)
    return p[0] > min[0] && p[0] < max[0] && p[1] > min[1] && p[1] < max[1]
  }

const apart = (a: Bounds2, b: Bounds2): number =>
  Math.hypot(
    Math.max(a.min[0] - b.max[0], 0, b.min[0] - a.max[0]),
    Math.max(a.min[1] - b.max[1], 0, b.min[1] - a.max[1]),
  )

/** `e` cut where the elements `by` meet it. */
function pieces({ e, box }: Boxed, by: readonly Boxed[]): Element[] {
  const at = new Set<number>()
  for (const { e: f, box: other } of by) {
    if (apart(box, other) > PROBE) continue
    const hits = intersect(e, f)
    if (hits !== 'overlap') for (const h of hits) at.add(h.s)
    // a shared stretch ends at an end of either
    else for (const p of [f.a, f.b]) at.add(paramOf(e, p))
  }
  return piecesAt(e, [...at])
}

/** `e` cut at the parameters `at` (0–1). */
function piecesAt(e: Element, at: readonly number[]): Element[] {
  const cuts = [0, ...[...at].sort((a, b) => a - b), 1].filter(
    (s, i, all) => i === 0 || (s - all[i - 1]!) * elementLength(e) > PROBE,
  )
  if (cuts.length <= 2) return [e]
  const points = cuts.map((s) => (s <= 0 ? e.a : s >= 1 ? e.b : elementPointAt(e, s).point))
  return points
    .slice(1)
    .map((b, i) => (e.kind === 'line' ? line(points[i]!, b) : arc(points[i]!, b, e.centre, e.ccw)))
}

/** The parameter (0–1) of the point of `e` closest to `p`. */
function paramOf(e: Element, p: Vec2): number {
  const q = elementClosest(e, p)
  const whole = elementLength(e)
  if (e.kind === 'line') return Math.hypot(q[0] - e.a[0], q[1] - e.a[1]) / whole
  const angle = (v: Vec2) => Math.atan2(v[1] - e.centre[1], v[0] - e.centre[0])
  const turn = e.ccw ? angle(q) - angle(e.a) : angle(e.a) - angle(q)
  return (((turn % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) * (arcRadius(e) / whole)
}

/** The least distance between two elements. */
function distance(e: Element, f: Element): number {
  const met = intersect(e, f)
  return met === 'overlap' || met.length > 0 ? 0 : Math.min(gap(e, f), gap(f, e))
}

/**
 * The least distance from `e`'s candidates to `f`: its ends and, on an arc, the points towards and
 * away from where `f` can be nearest. The nearest pair of two elements that do not meet has such a
 * point on one of them.
 */
function gap(e: Element, f: Element): number {
  const from: Vec2[] = [e.a, e.b]
  if (e.kind === 'arc') {
    const r = arcRadius(e)
    const to =
      f.kind === 'arc'
        ? f.centre
        : // the foot of the centre on the line
          footOn(f.a, f.b, e.centre)
    const d: Vec2 = [to[0] - e.centre[0], to[1] - e.centre[1]]
    const l = Math.hypot(d[0], d[1])
    // concentric arcs, a line through the centre: every point or an end does
    const u: Vec2 = l < 1e-12 ? [1, 0] : [d[0] / l, d[1] / l]
    for (const s of [1, -1])
      from.push(elementClosest(e, [e.centre[0] + s * r * u[0], e.centre[1] + s * r * u[1]]))
  }
  return Math.min(
    ...from.map((p) => {
      const q = elementClosest(f, p)
      return Math.hypot(q[0] - p[0], q[1] - p[1])
    }),
  )
}

function footOn(a: Vec2, b: Vec2, p: Vec2): Vec2 {
  const d: Vec2 = [b[0] - a[0], b[1] - a[1]]
  const t = ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / (d[0] * d[0] + d[1] * d[1])
  return [a[0] + t * d[0], a[1] + t * d[1]]
}

/** How far along the ramp `r` an axis `d` into the air has come. */
const upAt = (r: RampPlace, d: number): number => r.along - d * r.turn

/**
 * The walls that decide, nearest first (of equals the highest): one is left out when another is as
 * near and as high, is met by every tool that meets it, and has the same floor fillet or it has none.
 */
function nearestWalls(walls: readonly RecessWall[]): RecessWall[] {
  const top = (w: RecessWall) => w.height ?? Infinity
  const sorted = [...walls].sort((a, b) => a.clearance - b.clearance || top(b) - top(a))
  const out: RecessWall[] = []
  for (const w of sorted) {
    const covered = out.some(
      (o) =>
        o.across === w.across &&
        (o.ramp === undefined ||
          (w.ramp !== undefined &&
            (o.ramp.room ?? Infinity) >= (w.ramp.room ?? Infinity) &&
            [0, AXIS_FAR].every((d) => upAt(o.ramp!, d) <= upAt(w.ramp!, d) + SAME))) &&
        (o.ahead === undefined || w.ahead === undefined
          ? o.ahead === w.ahead && o.clearance <= w.clearance + SAME
          : o.ahead.along <= w.ahead.along + SAME &&
            o.ahead.from <= w.ahead.from + SAME &&
            o.ahead.to >= w.ahead.to - SAME &&
            (o.ahead.runOut === true || w.ahead.runOut !== true) &&
            (o.ahead.corner === undefined ||
              (w.ahead.corner !== undefined &&
                o.ahead.corner.room >= w.ahead.corner.room &&
                o.ahead.corner.short <= w.ahead.corner.short))) &&
        top(o) >= top(w) - SAME &&
        (w.fillet === undefined ||
          (o.fillet !== undefined &&
            o.fillet.radius === w.fillet.radius &&
            o.fillet.from === w.fillet.from)),
    )
    if (!covered) out.push(w)
  }
  return out
}

/**
 * The walls as a chamfer's `recess`, with its edge's `room` and `bore`, and DF714 the sloped face the
 * edge lies on; undefined without any of them.
 */
export function recessOf(
  walls: ChamferWalls,
  hole: Pick<ChamferRecess, 'room' | 'bore'>,
  slope?: ChamferRecess['slope'],
): ChamferRecess | undefined {
  // a corner lift's mitres lie nearer the walls than the edge does
  const [first, ...more] = walls.edge
  // a slope without a wall: one no tool reaches
  const nearest = first ?? (slope === undefined ? undefined : { clearance: FAR, height: 0 })
  if (nearest === undefined) return undefined
  return {
    ...nearest,
    ...(more.length === 0 ? {} : { more }),
    ...(walls.mitre.length === 0 ? {} : { mitre: walls.mitre }),
    ...hole,
    ...(slope === undefined ? {} : { slope }),
  }
}
