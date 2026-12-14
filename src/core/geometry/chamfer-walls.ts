/**
 * The walls that stand around a chamfer (hardening DF679): what the operations before it left above
 * its face, whichever of them made it. Band by band from the chamfer's face up to the stock's top,
 * the air is every earlier pocket, hole and facing that goes down to the band; its boundary is the
 * wall, less the stretches another of them cut away and those off the stock. Exact on lines and
 * arcs (no sampled edges), so a round recess gives its radius difference.
 * Doc: docs/modes/hole-slots-and-round-corners.md#the-walls-around-a-chamfer-df679
 *
 * Pure, headless.
 */
import type { ChamferRecess, RecessWall } from './chamfer-recess'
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
import { localStock, type StockSize } from './face'
import {
  applyPlacement,
  isLoopChamfer,
  isWallChamfer,
  type OperationGeometry,
  type Placement,
  type Vec2,
} from './model'
import {
  loopChamferEdgeLoops,
  loopChamferLiftCorners,
  loopChamferRegion,
  shapeOutline,
} from './outline'

/** Walls farther than this from the edge (mm) are left out: no chamfer tool is that wide. */
const FAR = 60
/** How far beyond a boundary it is asked whether another cut took the wall (mm). */
const PROBE = 1e-3
/** Heights and clearances compare within this (mm). */
const SAME = 1e-6

type ChamferGeometry = Extract<OperationGeometry, { kind: 'chamfer' }>

/** An earlier cut: the air it leaves down to `floor` (the chamfer's frame; −∞: through). */
interface Air {
  readonly id: string
  readonly region: Region
  readonly elements: readonly Boxed[]
  readonly box: Bounds2 | undefined
  readonly floor: number
  /** Its floor fillet's radius (0: none). */
  readonly fillet: number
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
 * shallowest); a wall taken by a profile, a Line or from another side still counts as standing.
 * None for a groove's wall, an edge that is not level (`edge.top`), or one in no earlier cut.
 */
export function chamferWalls(
  op: ChamferGeometry,
  built: readonly OperationGeometry[],
  stock: StockSize,
): ChamferWalls {
  const none: ChamferWalls = { edge: [], mitre: [] }
  if (isWallChamfer(op) || (isLoopChamfer(op) && op.edge.top !== undefined)) return none
  const { top, airs } = airsOf(op, built)
  if (op.onZ >= -SAME || top - op.onZ <= SAME) return none
  const edges = edgeElements(op)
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
  const edgeBoxes = edges.map(boxed)
  const mitreBoxes = mitres.map(boxed)
  // no wall stands on or off the stock's edge, nor a split piece's
  const boxes: (readonly [Vec2, Vec2])[] = []
  if (op.plane === undefined) {
    const face = localStock(op.direction ?? '+z', stock)
    boxes.push([
      [0, 0],
      [face.length, face.width],
    ])
  }
  const frame = op.plane?.frame
  const cell = loop?.edge.within
  if (cell !== undefined) boxes.push([cell.min, cell.max])
  const part = loop?.edge.side === 'outside' ? loopChamferRegion(loop) : undefined
  const edge: RecessWall[] = []
  const mitre: RecessWall[] = []
  const floors = [
    ...new Set(airs.map((a) => a.floor).filter((z) => z > op.onZ + SAME && z < top - SAME)),
  ].sort((a, b) => a - b)
  let z = op.onZ
  for (const next of [...floors, top]) {
    const open = airs.filter((a) => a.floor <= z + SAME)
    // the edge in no other cut: nothing is known of what is open above it
    const others = open.filter((a) => a.id !== op.edgeOf)
    if (!edges.some((e) => others.some((a) => EDGE_AT.some((s) => holds(a, e, s))))) return none
    const floor = z
    const height = Number.isFinite(next) ? { height: next - op.onZ } : {}
    for (const a of open) {
      const standing = (e: Boxed) =>
        standingPieces(e, a, open, boxes).filter(
          (x) => frame === undefined || inStock(x, floor, frame, stock),
        )
      const fillet =
        a.fillet > 0 && a.floor + a.fillet > z + SAME
          ? { fillet: { radius: a.fillet, from: a.floor - op.onZ } }
          : {}
      const add = (
        walls: RecessWall[],
        from: readonly Boxed[],
        of: (x: Element) => boolean,
        across?: true,
      ) => {
        const clearance = nearest(from, a.elements, (e) => standing(e).filter(of))
        if (clearance < FAR)
          walls.push({ clearance, ...height, ...fillet, ...(across ? { across } : {}) })
      }
      if (part === undefined) add(edge, edgeBoxes, () => true)
      else {
        // an outside edge has walls on its own side (a boss on the part) and across the air
        add(edge, edgeBoxes, (x) => regionContains(part, elementPointAt(x, 0.5).point))
        add(edge, edgeBoxes, (x) => !regionContains(part, elementPointAt(x, 0.5).point), true)
      }
      if (mitres.length > 0) add(mitre, mitreBoxes, () => true)
    }
    z = next
  }
  return { edge: nearestWalls(edge), mitre: nearestWalls(mitre) }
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
function airsOf(
  op: ChamferGeometry,
  built: readonly OperationGeometry[],
): { readonly top: number; readonly airs: readonly Air[] } {
  const airs: Air[] = []
  // on a plane that is not faced the stock above it has no known top
  let top = op.plane === undefined ? 0 : Infinity
  const add = (
    id: string,
    shape: Parameters<typeof shapeOutline>[0],
    floor: number,
    fillet: number,
  ) => {
    const outline = shapeOutline(shape)
    if (outline.kind !== 'region') return
    const elements = regionLoops(outline.region).flatMap((l) => l.elements)
    airs.push({
      id,
      region: outline.region,
      elements: elements.map(boxed),
      box: chainBounds(elements),
      floor,
      fillet,
    })
  }
  for (const o of built) {
    // on the chamfer's own face or plane
    if (o.plane?.id !== op.plane?.id || (o.direction ?? '+z') !== (op.direction ?? '+z')) continue
    if (o.kind === 'facing') {
      if (o.region === undefined) top = Math.min(top, -o.depth)
      else add(o.id, o.region, -o.depth, 0)
    } else if (o.kind === 'pocket' && o.roughing !== true) {
      if (o.through === true) add(o.id, o.shape, -Infinity, 0)
      else add(o.id, o.shape, o.onZ - o.depth, o.floorRadius)
    } else if (o.kind === 'drilling')
      add(
        o.id,
        { center: o.center, contour: { kind: 'circle', radius: o.diameter / 2 } },
        o.bottom.kind === 'through' ? -Infinity : o.onZ - o.bottom.depth,
        0,
      )
  }
  return { top, airs }
}

/** The chamfer's edge: the circle, or the chosen loops and sides of a general edge. */
function edgeElements(op: ChamferGeometry): Element[] {
  if (isWallChamfer(op)) return []
  if (!isLoopChamfer(op)) {
    const [x, y] = op.center
    const start: Vec2 = [x + op.edgeDiameter / 2, y]
    return [arc(start, start, op.center, true)]
  }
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
 * The stretches of the element `e` of `a`'s boundary where material stands: not where another
 * `open` cut goes on beyond it, nor on or off an edge of `boxes`.
 */
function standingPieces(
  e: Boxed,
  a: Air,
  open: readonly Air[],
  boxes: readonly (readonly [Vec2, Vec2])[],
): Element[] {
  const others = open.filter((o) => o !== a && o.box !== undefined && apart(o.box, e.box) <= PROBE)
  const cuts = [
    ...others.flatMap((o) => o.elements),
    ...boxes.flatMap(([min, max]) => sidesOf(min, max)),
  ]
  return pieces(e, cuts).filter((x) => {
    const { point, tangent } = elementPointAt(x, 0.5)
    // the air is on a region loop's left: just beyond the wall is on its right
    const p: Vec2 = [point[0] + tangent[1] * PROBE, point[1] - tangent[0] * PROBE]
    return (
      boxes.every(
        ([min, max]) => p[0] > min[0] && p[0] < max[0] && p[1] > min[1] && p[1] < max[1],
      ) && !others.some((o) => regionContains(o.region, p))
    )
  })
}

/** The least distance from `from` to what `standing` leaves of `walls`; `FAR` when none is nearer. */
function nearest(
  from: readonly Boxed[],
  walls: readonly Boxed[],
  standing: (e: Boxed) => Element[],
): number {
  let best = FAR
  // what stands first: the edge's own loops, all air beside them, can be thousands
  const near = walls
    .flatMap(standing)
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

/**
 * The walls that decide, nearest first (of equals the highest): one is left out when another is as
 * near and as high, and has the same floor fillet or it has none.
 */
function nearestWalls(walls: readonly RecessWall[]): RecessWall[] {
  const top = (w: RecessWall) => w.height ?? Infinity
  const sorted = [...walls].sort((a, b) => a.clearance - b.clearance || top(b) - top(a))
  const out: RecessWall[] = []
  for (const w of sorted) {
    const covered = out.some(
      (o) =>
        o.across === w.across &&
        o.clearance <= w.clearance + SAME &&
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

/** The walls as a chamfer's `recess`, with its edge's `room` and `bore`; undefined without any. */
export function recessOf(
  walls: ChamferWalls,
  hole: Pick<ChamferRecess, 'room' | 'bore'>,
): ChamferRecess | undefined {
  // a corner lift's mitres lie nearer the walls than the edge does
  const [nearest, ...more] = walls.edge
  if (nearest === undefined) return undefined
  return {
    ...nearest,
    ...(more.length === 0 ? {} : { more }),
    ...(walls.mitre.length === 0 ? {} : { mitre: walls.mitre }),
    ...hole,
  }
}
