/**
 * Which edges of the part a chamfer or fillet breaks (DF1122, RE3), and what became of them: the
 * runs along its walls in its direction (`part-edges.ts`), narrowed by its loops, sides, On
 * (`level`) and one picked run (`at`). A chamfer without a run is `dfm.edgeBreakStale`; one whose
 * edge a later operation takes away or lowers is `dfm.edgeBreakCutAway`. Both are findings: they
 * stop nothing.
 * Doc: docs/architecture/geometry.md#edges-before-an-edge-break,
 * docs/plans/proposal-real-edges.md#storing-an-edge
 *
 * Pure, headless.
 */
import { closestOnChains, elementClosest } from './2d/measure'
import { chainBounds, type Bounds2, type Element, type Loop } from './2d/model'
import { boxesOverlap, boxHolds, type Box, type ComposedOperation } from './checks'
import { adjacentStockFaces, DIRECTION, faceFrame, localStock } from './face'
import {
  applyPlacement,
  isLoopChamfer,
  isWallChamfer,
  type ChamferGeometry,
  type DfmWarning,
  type EdgeBreakEdge,
  type PartGeometryInput,
  type SurfaceId,
  type Vec2,
  type Vec3,
} from './model'
import type { EdgeBreakResult, UncutReason } from './edge-break-bevels'
import type { PlacedMesh } from './operations'
import { loopChamferEdgeLoops, nearChosenLoop } from './outline'
import { runKey, wallsBeside, type BesideWalls } from './edge-walls'
import type { PartEdge } from './part-edges'
import { bevelOf } from './run-bevels'
import { stockEdgeLeft } from './stock-edge'
import { dot, offShape, surfaceParts, surfaceShapes } from './surface-shape'
import { keptWall } from './wall-chamfer'

/** A run lies on a surface or along a groove's side within this (mm). */
const ON_RUN = 0.02
/** How far inside the material an edge is looked for in later cuts (mm). */
const INSIDE = 0.02
/** Places looked at along each run. */
const PLACES = 9

/** Why a chamfer has no run: no such edge, none on the On surface, the picked one is gone. */
export type StaleReason = 'gone' | 'level' | 'at'

type Chosen =
  | { readonly runs: readonly PartEdge[]; readonly why?: undefined }
  | { readonly runs: readonly []; readonly why: StaleReason }

/** The place halfway along a run, in the face frame. */
function middle(e: PartEdge): Vec2 {
  const a = e.points[Math.floor((e.points.length - 1) / 2)]!
  const b = e.points[Math.ceil((e.points.length - 1) / 2)]!
  if (e.points.length === 2) {
    const [p, q] = [e.points[0]!, e.points[1]!]
    return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]
  }
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
}

/** Beside a round mouth a run of a shared wall is at the chamfer's height within this (mm). */
const AT_MOUTH = 0.05
/** An edge lies this far above the floor of the cut it belongs to (mm). */
const OVER_FLOOR = 1e-3

/** The way `e` runs at its point `p` (not normalized). */
function heading(e: Element, p: Vec2): Vec2 {
  if (e.kind === 'line') return [e.b[0] - e.a[0], e.b[1] - e.a[1]]
  const r: Vec2 = [p[0] - e.centre[0], p[1] - e.centre[1]]
  return e.ccw ? [-r[1], r[0]] : [r[1], -r[0]]
}

/**
 * DF1671: the chamfer's own edge where it carries another operation's name. Where operations share
 * a wall (a roughing and a finishing pocket on one outline, a slot drawn into it), the solid names
 * each piece of it after one of them. Such a run, or the stretch of it that does, lies on the
 * chamfer's outline with the air on the same side, above the floor of the cut the edge belongs to.
 */
function sharedRuns(
  op: ChamferGeometry,
  runs: readonly PartEdge[],
  owner: string,
  direction: string,
): PartEdge[] {
  if (isWallChamfer(op)) return []
  const loops: readonly Loop[] = isLoopChamfer(op)
    ? loopChamferEdgeLoops(op).map((l) => l.loop)
    : [mouth(op.center, op.edgeDiameter / 2)]
  const boxes = loops.flatMap((l) => chainBounds(l.elements) ?? [])
  const corners = loops.flatMap((l) => l.elements.map((e) => e.a))
  const floor =
    isLoopChamfer(op) && op.edge.depth !== undefined
      ? op.onZ - op.edge.depth + OVER_FLOOR
      : -Infinity
  const atHeight = (z: number) => (isLoopChamfer(op) ? z > floor : Math.abs(z - op.onZ) <= AT_MOUTH)
  /** The place of a loop at `p`; undefined when `p` lies on none. */
  const on = (p: Vec2) => {
    if (!boxes.some((b) => inBounds(b, p))) return undefined
    const c = closestOnChains(loops, p)
    return c === undefined || Math.hypot(c.point[0] - p[0], c.point[1] - p[1]) > ON_RUN
      ? undefined
      : c
  }
  /** Whether the outline goes from `p` straight on to `q`. */
  const along = (p: Vec3, q: Vec3): boolean => {
    if (!atHeight(p[2]) || !atHeight(q[2])) return false
    // a line across the opening has both its ends on the outline; at a corner the nearest element
    // may be the other one: the way is read between the points
    const between = on([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2])
    if (between === undefined || on([p[0], p[1]]) === undefined || on([q[0], q[1]]) === undefined)
      return false
    const way = heading(loops[between.chain]!.elements[between.element]!, between.point)
    return way[0] * (q[0] - p[0]) + way[1] * (q[1] - p[1]) > 0
  }
  return runs.flatMap((r) => {
    if (r.direction !== direction || surfaceParts(r.wall).owner === owner) return []
    if (!r.points.some((p, i) => i > 0 && crossesBox(boxes, r.points[i - 1]!, p))) return []
    const points = withCorners(r.points, corners)
    const out: PartEdge[] = []
    let from: number | undefined
    points.forEach((p, i) => {
      const next = points[i + 1]
      const goesOn = next !== undefined && along(p, next)
      if (goesOn) from ??= i
      else if (from !== undefined) {
        out.push(stretchOf(r, points, from, i))
        from = undefined
      }
    })
    return out
  })
}

const crossesBox = (boxes: readonly Bounds2[], p: Vec3, q: Vec3): boolean =>
  boxes.some((b) =>
    ([0, 1] as const).every(
      (k) => Math.max(p[k], q[k]) >= b.min[k] - ON_RUN && Math.min(p[k], q[k]) <= b.max[k] + ON_RUN,
    ),
  )

/** A run's points with the corners of the outline that lie on it: there it may leave the outline. */
function withCorners(points: readonly Vec3[], corners: readonly Vec2[]): readonly Vec3[] {
  const out: Vec3[] = [points[0]!]
  for (let i = 1; i < points.length; i++) {
    const [p, q] = [points[i - 1]!, points[i]!]
    const [dx, dy] = [q[0] - p[0], q[1] - p[1]]
    const l = Math.hypot(dx, dy)
    const at = corners.flatMap((c) => {
      const s = ((c[0] - p[0]) * dx + (c[1] - p[1]) * dy) / l
      const off = Math.abs((c[0] - p[0]) * dy - (c[1] - p[1]) * dx) / l
      return off <= ON_RUN && s > ON_RUN && s < l - ON_RUN ? [s / l] : []
    })
    for (const f of at.sort((x, y) => x - y))
      out.push([p[0] + f * dx, p[1] + f * dy, p[2] + f * (q[2] - p[2])])
    out.push(q)
  }
  return out
}

/** The stretch of a run between two of its points; the run itself when that is all of it. */
function stretchOf(r: PartEdge, points: readonly Vec3[], from: number, to: number): PartEdge {
  const last = points.length - 1
  if (from === 0 && to === last) return r
  const own = points.slice(from, to + 1)
  const [a, b] = [own[0]!, own.at(-1)!]
  const { foot, ...rest } = r
  // cut off, the wall goes on there: it ends at itself
  return {
    ...rest,
    points: own,
    ends: [
      from === 0 ? (r.ends?.[0] ?? r.wall) : r.wall,
      to === last ? (r.ends?.[1] ?? r.wall) : r.wall,
    ],
    open: [from === 0 && r.open[0], to === last && r.open[1]],
    ...(foot === undefined
      ? {}
      : { foot: [from === 0 ? foot[0] : [], to === last ? foot[1] : []] as const }),
    element:
      r.element === null
        ? null
        : { ...r.element, a: [a[0], a[1]] as Vec2, b: [b[0], b[1]] as Vec2 },
    length: own
      .slice(1)
      .reduce(
        (n, q, i) => n + Math.hypot(...([0, 1, 2] as const).map((k) => q[k] - own[i]![k])),
        0,
      ),
  }
}

const inBounds = (b: Bounds2, p: Vec2): boolean =>
  p[0] >= b.min[0] - ON_RUN &&
  p[0] <= b.max[0] + ON_RUN &&
  p[1] >= b.min[1] - ON_RUN &&
  p[1] <= b.max[1] + ON_RUN

/** A round mouth as a loop, the air inside on its left. */
const mouth = (centre: Vec2, r: number): Loop => {
  const a: Vec2 = [centre[0] + r, centre[1]]
  const b: Vec2 = [centre[0] - r, centre[1]]
  return {
    elements: [
      { kind: 'arc', a, b, centre, ccw: true },
      { kind: 'arc', a: b, b: a, centre, ccw: true },
    ],
  }
}

/** The runs along the walls the chamfer names or shares, whatever the height of its own. */
export function onWalls(op: ChamferGeometry, runs: readonly PartEdge[]): PartEdge[] {
  const direction = op.direction ?? '+z'
  const stock = isLoopChamfer(op) ? op.edge.stock : undefined
  const owner = stock === undefined ? op.edgeOf : 'stock'
  const named = runs.filter(
    (r) => r.direction === direction && surfaceParts(r.wall).owner === owner,
  )
  const shared = stock === undefined ? sharedRuns(op, runs, owner, direction) : []
  const own = shared.length === 0 ? named : [...named, ...shared]
  if (stock !== undefined) {
    const faces = adjacentStockFaces(direction)
    const { sides } = stock
    return sides === undefined
      ? own
      : own.filter((r) => sides.some((k) => (faces[k] as SurfaceId | undefined) === r.wall))
  }
  if (isLoopChamfer(op)) {
    if (op.edge.loops === undefined && op.edge.sides === undefined) return own
    const loops = loopChamferEdgeLoops(op)
    if (!loops.some((l) => l.chosen)) return []
    return own.filter((r) => nearChosenLoop(loops, middle(r)))
  }
  if (isWallChamfer(op)) {
    const kept = keptWall(op.wall)
    if (kept === undefined) return own
    return own.filter((r) => {
      const m = middle(r)
      return kept.some((e) => {
        const c = elementClosest(e, m)
        return Math.hypot(c[0] - m[0], c[1] - m[1]) <= ON_RUN
      })
    })
  }
  return own
}

/** The runs that lie on the surface under On. */
export function onLevel(
  runs: readonly PartEdge[],
  level: SurfaceId,
  op: ChamferGeometry,
  input: PartGeometryInput,
): PartEdge[] {
  const direction = op.direction ?? '+z'
  const axis = DIRECTION[direction].n
  const planes = surfaceShapes(input)(level).flatMap((s) =>
    s.kind === 'plane' && Math.abs(dot(s.n, axis)) > 0.02 ? [s] : [],
  )
  if (planes.length === 0) return runs.filter((r) => r.face === level)
  const frame = faceFrame(direction, input.stock)
  // by place, not by name: two floors at one height are one face
  return runs.filter((r) =>
    planes.some((s) => r.points.every((p) => offShape(applyPlacement(frame, p), s) <= ON_RUN)),
  )
}

/** The chamfer's runs among the part's edges before it. */
export function chosenRuns(
  op: ChamferGeometry,
  edge: Pick<EdgeBreakEdge, 'level' | 'at'>,
  runs: readonly PartEdge[],
  input: PartGeometryInput,
): Chosen {
  let left = onWalls(op, runs)
  if (left.length === 0) return { runs: [], why: 'gone' }
  if (edge.level !== undefined) {
    left = onLevel(left, edge.level, op, input)
    if (left.length === 0) return { runs: [], why: 'level' }
  }
  if (edge.at !== undefined) {
    const { face, ends } = edge.at
    const onFace = left.filter((r) => r.face === face)
    const same =
      ends === undefined
        ? onFace
        : onFace.filter(
            ({ ends: e }) =>
              e !== null &&
              // a mirrored copy runs the other way
              ((e[0] === ends[0] && e[1] === ends[1]) || (e[0] === ends[1] && e[1] === ends[0])),
          )
    left = same.length > 0 ? same : onFace.length === 1 ? onFace : []
    if (left.length === 0) return { runs: [], why: 'at' }
  }
  return { runs: left }
}

/** How near a cut must come to an edge to change it (mm). */
const NEAR = 0.1

/**
 * Where a chamfer's edge can lie, whatever its height: a box per element of its loops, through the
 * whole stock. Undefined when it is not known (a user plane, a groove).
 */
function edgeColumns(op: ChamferGeometry, input: PartGeometryInput): Box[] | undefined {
  if (op.plane !== undefined || isWallChamfer(op)) return undefined
  const direction = op.direction ?? '+z'
  const frame = faceFrame(direction, input.stock)
  const { thickness } = localStock(direction, input.stock)
  const column = (b: Bounds2): Box => {
    const p = applyPlacement(frame, [b.min[0] - NEAR, b.min[1] - NEAR, -thickness - NEAR])
    const q = applyPlacement(frame, [b.max[0] + NEAR, b.max[1] + NEAR, NEAR])
    const of = (f: (a: number, b: number) => number): Vec3 => [
      f(p[0], q[0]),
      f(p[1], q[1]),
      f(p[2], q[2]),
    ]
    return { min: of(Math.min), max: of(Math.max) }
  }
  if (!isLoopChamfer(op)) {
    const [r, [u, v]] = [op.edgeDiameter / 2, op.center]
    return [column({ min: [u - r, v - r], max: [u + r, v + r] })]
  }
  return loopChamferEdgeLoops(op).flatMap((l) =>
    l.loop.elements.flatMap((e) => {
      const b = chainBounds([e])
      return b === undefined ? [] : [column(b)]
    }),
  )
}

/**
 * The groups of edge breaks that can share a stop: a group joins the next one when no cut between
 * them comes near its edges, so they are the same there. Each stop costs a mesh of the whole part.
 */
export function sharedStops(
  input: PartGeometryInput,
  tools: readonly { readonly op: { readonly id: string }; readonly box: Box }[],
): readonly (readonly EdgeBreakEdge[])[] {
  const groups = input.edgeBreaks ?? []
  if (groups.length < 2) return groups
  const breaks = new Set(groups.flatMap((g) => g.map((e) => e.operation)))
  const chamfers = new Map(
    input.operations.flatMap((o) => (o.kind === 'chamfer' ? [[o.id, o] as const] : [])),
  )
  const order = new Map(tools.map((t, i) => [t.op.id, i]))
  const lastOf = (g: readonly EdgeBreakEdge[]) =>
    Math.max(-1, ...g.map((e) => order.get(e.operation) ?? -1))
  const columnsOf = (g: readonly EdgeBreakEdge[]): Box[] | undefined => {
    const out: Box[] = []
    for (const e of g) {
      const op = chamfers.get(e.operation)
      const boxes = op === undefined ? undefined : edgeColumns(op, input)
      // a corner pocket (EB3c) has no edge of its own to look for
      if (op !== undefined && boxes === undefined) return undefined
      out.push(...(boxes ?? []))
    }
    return out
  }
  const out: (readonly EdgeBreakEdge[])[] = []
  let open: readonly EdgeBreakEdge[] = groups[0]!
  for (const next of groups.slice(1)) {
    const columns = columnsOf(open)
    const between = tools
      .slice(lastOf(open) + 1, Math.max(0, lastOf(next)))
      .filter((t) => !breaks.has(t.op.id))
    if (columns !== undefined && !between.some((t) => columns.some((c) => boxesOverlap(t.box, c))))
      open = [...open, ...next]
    else {
      out.push(open)
      open = next
    }
  }
  return [...out, open]
}

/** Points just inside the material along a run, in the part frame. */
function places(e: PartEdge, input: PartGeometryInput): Vec3[] {
  const frame = faceFrame(e.direction, input.stock)
  const total = e.points.length - 1
  return Array.from({ length: PLACES }, (_, i) => {
    const s = ((i + 0.5) / PLACES) * total
    const k = Math.min(total - 1, Math.floor(s))
    const [p, q] = [e.points[k]!, e.points[k + 1]!]
    const [du, dv] = [q[0] - p[0], q[1] - p[1]]
    const l = Math.hypot(du, dv) || 1
    const f = s - k
    // the air is on the left, the material on the right
    return applyPlacement(frame, [
      p[0] + f * du + (dv / l) * INSIDE,
      p[1] + f * dv - (du / l) * INSIDE,
      p[2] + f * (q[2] - p[2]) - 2 * INSIDE,
    ])
  })
}

/** A direction no face or edge of a part lies along. */
const RAY: Vec3 = [0.5130716, 0.3217389, 0.7957681]

/** Whether a closed mesh holds a point: the ray from it leaves through an odd number of faces. */
function holds({ mesh }: PlacedMesh, p: Vec3): boolean {
  const { positions: pos, triangles: indices } = mesh
  let odd = false
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [3 * indices[t]!, 3 * indices[t + 1]!, 3 * indices[t + 2]!]
    const e1: Vec3 = [pos[b]! - pos[a]!, pos[b + 1]! - pos[a + 1]!, pos[b + 2]! - pos[a + 2]!]
    const e2: Vec3 = [pos[c]! - pos[a]!, pos[c + 1]! - pos[a + 1]!, pos[c + 2]! - pos[a + 2]!]
    const h: Vec3 = [
      RAY[1] * e2[2] - RAY[2] * e2[1],
      RAY[2] * e2[0] - RAY[0] * e2[2],
      RAY[0] * e2[1] - RAY[1] * e2[0],
    ]
    const det = dot(e1, h)
    if (det === 0) continue
    const s: Vec3 = [p[0] - pos[a]!, p[1] - pos[a + 1]!, p[2] - pos[a + 2]!]
    const u = dot(s, h) / det
    if (u < 0 || u > 1) continue
    const q: Vec3 = [
      s[1] * e1[2] - s[2] * e1[1],
      s[2] * e1[0] - s[0] * e1[2],
      s[0] * e1[1] - s[1] * e1[0],
    ]
    const v = dot(RAY, q) / det
    if (v < 0 || u + v > 1) continue
    if (dot(e2, q) / det > 0) odd = !odd
  }
  return odd
}

/** Whether an operation takes the material at a point (part frame). */
const takes = ({ op, box }: ComposedOperation, p: Vec3): boolean =>
  boxHolds(box, p) &&
  op.removal.some((m) => holds(m, p)) &&
  !op.cut.some((m) => holds(m, p)) &&
  !op.retained.some((m) => holds(m, p))

export interface EdgeBreakFindings {
  readonly input: PartGeometryInput
  /** The edges before each group, index by index with `input.edgeBreaks`. */
  readonly before: readonly { readonly runs: readonly PartEdge[] | null }[]
  /** What became of each chamfer, in design order. */
  readonly results: readonly EdgeBreakResult[]
  /** The operations cut, in design order. */
  readonly operations: readonly ComposedOperation[]
  /** The edges of the finished part; asked for only when a later cut took part of an edge. */
  readonly after: () => readonly PartEdge[]
}

/** The findings on every edge break's edges, in design order. */
export function edgeBreakFindings(f: EdgeBreakFindings): DfmWarning[] {
  const { input, operations } = f
  const out: DfmWarning[] = []
  const chamfers = new Map(
    input.operations.flatMap((o) => (o.kind === 'chamfer' ? [[o.id, o] as const] : [])),
  )
  const order = new Map(operations.map((o, i) => [o.op.id, i]))
  const results = new Map(f.results.map((r) => [r.operation, r]))
  const groups = input.edgeBreaks ?? []
  const breaks = new Set(groups.flatMap((g) => g.map((e) => e.operation)))
  let after: readonly PartEdge[] | undefined
  groups.forEach((group, i) => {
    const runs = f.before[i]?.runs
    const last = Math.max(...group.map((e) => order.get(e.operation) ?? -1))
    const later = operations.slice(last + 1).filter((o) => !breaks.has(o.op.id))
    for (const edge of group) {
      const op = chamfers.get(edge.operation)
      const result = results.get(edge.operation)
      if (op === undefined || result === undefined) continue
      if (result.none === 'failed') {
        out.push(stale(op, 'failed', edge))
        continue
      }
      // edges are read in the six directions
      if (op.plane !== undefined || runs === undefined || runs === null) continue
      // loops, sides or an outline that are gone: the design's own `dfm.edgeBreakStale`
      if (isLoopChamfer(op)) {
        const named =
          op.edge.stock === undefined
            ? loopChamferEdgeLoops(op).some((l) => l.chosen)
            : stockEdgeLeft(op).length > 0
        if (!named) continue
      }
      const named = chosenRuns(op, edge, runs, input)
      if (result.none !== undefined) out.push(stale(op, result.none, edge))
      if (result.bevel === 'none' || named.why !== undefined) continue
      // without those whose bevel cannot be made
      const chosen = { runs: result.runs ?? named.runs }
      if (result.failed !== undefined)
        out.push(sharpStretch(op, result.failed, named.runs, chosen.runs))
      const walls =
        result.beside === undefined ? undefined : wallsBeside(chosen.runs, bevelOf(op).width)
      if (walls !== undefined) out.push(besideWall(op, walls, chosen.runs))
      if (result.uncut !== undefined) out.push(notCut(op, result.uncut))
      else if (result.missed !== undefined) {
        const of = chosen.runs.reduce((n, r) => n + r.length, 0)
        out.push(notCut(op, 'partly', { sharp: tenth(result.missed), of: tenth(of) }))
      }
      const cut = chosen.runs.flatMap((r) =>
        places(r, input).map((p) => later.find((o) => takes(o, p))?.op.id),
      )
      const cutters = new Set(cut.filter((id) => id !== undefined))
      if (cutters.size === 0) continue
      const all = cut.every((id) => id !== undefined)
      after ??= f.after()
      const cutLater = new Set(later.map((o) => o.op.id))
      const chosenOnly = edge.level !== undefined || edge.at !== undefined
      const lowered = onWalls(op, after).find((r) => cutLater.has(surfaceParts(r.face).owner))
      if (lowered !== undefined && (all || !chosenOnly))
        out.push(cutAway(op, surfaceParts(lowered.face).owner, true))
      else if (all) out.push(cutAway(op, [...cutters][0]!, false))
    }
  })
  return out
}

const tenth = (x: number): number => Math.round(x * 10) / 10

const STALE: Readonly<Record<NonNullable<EdgeBreakResult['none']>, string>> = {
  gone: 'the part has no such edge before it',
  level: 'no edge of it lies on the surface under On',
  at: 'the picked stretch of its edge is gone',
  steep: 'its edge is too steep for a V-bit of this angle',
  failed: 'its bevel cannot be made on this edge',
}

function stale(
  op: ChamferGeometry,
  reason: NonNullable<EdgeBreakResult['none']>,
  { level }: Pick<EdgeBreakEdge, 'level'>,
): DfmWarning {
  return {
    code: 'dfm.edgeBreakStale',
    severity: 'warning',
    message: `${op.id}: ${STALE[reason]}, so nothing is cut`,
    operation: op.id,
    parameter: reason === 'level' ? 'levelFrom' : 'edgeOf',
    params: {
      edgeOf: op.edgeOf,
      reason,
      ...(reason === 'level' && level !== undefined ? { level } : {}),
    },
  }
}

/** DF1336: the bevel of some runs cannot be made: they stay sharp in the design and in a plan. */
function sharpStretch(
  op: ChamferGeometry,
  failed: number,
  all: readonly PartEdge[],
  kept: readonly PartEdge[],
): DfmWarning {
  const bevelled = new Set(kept.map(runKey))
  const longest = all
    .filter((r) => !bevelled.has(runKey(r)))
    .reduce((a, b) => (b.length > a.length ? b : a))
  const [sharp, of] = [tenth(failed), tenth(all.reduce((n, r) => n + r.length, 0))]
  return {
    code: 'dfm.edgeBreakPartly',
    severity: 'warning',
    message: `${op.id}: ${sharp} of ${of} mm of its edge stay sharp: the bevel cannot be made there`,
    operation: op.id,
    parameter: 'edgeOf',
    params: { edgeOf: op.edgeOf, sharp, of, at: middle(longest).map(tenth) },
  }
}

/** DF1342: walls nearer to the edge than the bevel's width: it ends at them, as it is drawn. */
function besideWall(op: ChamferGeometry, walls: BesideWalls, all: readonly PartEdge[]): DfmWarning {
  const [length, of] = [tenth(walls.length), tenth(all.reduce((n, r) => n + r.length, 0))]
  const { width } = walls
  const at = walls.at.map(tenth)
  return {
    code: 'dfm.edgeBreakBeside',
    severity: 'info',
    message:
      `${op.id}: along ${length} of ${of} mm of its edge, near (${at.join(', ')}), its bevel ends at ` +
      `a wall nearer than it is wide${width === undefined ? '' : `; ${width} mm fits whole`}`,
    operation: op.id,
    parameter: 'edgeOf',
    params: { edgeOf: op.edgeOf, length, of, at, ...(width === undefined ? {} : { width }) },
    ...(width === undefined ? {} : { suggestion: { relation: 'atMost', value: width } }),
  }
}

function cutAway(op: ChamferGeometry, by: string, lowered: boolean): DfmWarning {
  return {
    code: 'dfm.edgeBreakCutAway',
    severity: 'warning',
    message: lowered
      ? `${op.id}: ${by} cuts its edge lower later and leaves it sharp there; move the chamfer after ${by}`
      : `${op.id}: ${by} cuts its edge away later`,
    operation: op.id,
    parameter: 'edgeOf',
    params: { edgeOf: op.edgeOf, by, lowered },
  }
}

const NOT_CUT: Readonly<Record<UncutReason, string>> = {
  height: 'its edge lies at another height than its toolpath',
  slope: 'its toolpath cannot follow the slope of its edge yet',
  step: 'its toolpath cannot get past a step in its edge yet',
  more: 'its toolpath would also cut the part of the edge that is left out',
}

/** The design shows the bevel; the plan leaves it out, or a part of it (`partly`) stays sharp. */
function notCut(
  op: ChamferGeometry,
  reason: UncutReason | 'partly',
  lengths: { readonly sharp?: number; readonly of?: number } = {},
): DfmWarning {
  return {
    code: 'dfm.edgeBreakNotCut',
    severity: 'warning',
    message:
      reason === 'partly'
        ? `${op.id}: ${lengths.sharp} of ${lengths.of} mm of its edge lie lower than its toolpath and stay sharp in a plan`
        : `${op.id}: ${NOT_CUT[reason]}, so a plan does not cut it`,
    operation: op.id,
    parameter: 'edgeOf',
    params: { edgeOf: op.edgeOf, reason, ...lengths },
  }
}
