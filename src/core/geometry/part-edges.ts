/**
 * The edges a chamfer mill can bevel, read from the part's solid (DF1122, RE1): where a **face**
 * turned to the tool meets a **wall** along the tool's axis and the material turns outward. The
 * labelled mesh says which surfaces meet and where a run ends; its line or arc comes from the wall's
 * exact shape and its height from the face's plane (`surface-shape.ts`), never from the mesh.
 * Doc: docs/architecture/geometry.md#edges-of-the-part, docs/plans/proposal-real-edges.md
 *
 * Pure, headless: runs in the geometry worker inside `evaluatePart`.
 */
import type { Element } from './2d/model'
import { feetBeside, type FootSegment } from './edge-walls'
import { DIRECTION, DIRECTIONS, faceFrame, STOCK_FACE, type Direction } from './face'
import {
  unapplyPlacement,
  type PartGeometryInput,
  type SurfaceId,
  type Vec2,
  type Vec3,
} from './model'
import {
  dot,
  offShape,
  operationAxis,
  surfaceParts,
  surfaceShapes,
  type CylinderShape,
  type PlaneShape,
} from './surface-shape'
import { faceWaste } from './waste'

/** One stretch of an edge along one wall and one face, seen from one direction. */
export interface PartEdge {
  /** The direction it is bevelled from. */
  readonly direction: Direction
  readonly wall: SurfaceId
  readonly face: SurfaceId
  /** The surface that ends it at its start and its end; null where it closes on itself. */
  readonly ends: readonly [SurfaceId, SurfaceId] | null
  /** Whether the material ends at its start and its end (else it goes on or rises there). */
  readonly open: readonly [boolean, boolean]
  /**
   * DF1329: where the material rises at its start and its end, the foot of the walls there on the
   * face, from the end of the edge on: the mesh's points in plan view (face frame), none for an
   * open end. Only when one of the walls bends or meets another.
   */
  readonly foot?: readonly [readonly Vec2[], readonly Vec2[]]
  /**
   * DF1342: the feet of the walls that rise from the height of the face near the edge, as far as the
   * widest bevel of the part goes, in plan view (face frame). Absent = none.
   */
  readonly beside?: readonly FootSegment[]
  /**
   * The edge in the face frame of `direction` (w along the normal, 0 at the stock's face), the air
   * on its left seen from the tool. A line has its two ends, an arc points within the chord
   * tolerance, all exactly on it; a closed run repeats its first point.
   */
  readonly points: readonly Vec3[]
  /** The line or arc in plan view; null when the wall's shape is not known exactly. */
  readonly element: Element | null
  /** Its length (mm, along the slope). */
  readonly length: number
}

/** A labelled mesh, as `PartEvaluation` and `PartAtStep` have it. */
export interface LabelledPart {
  readonly positions: Float32Array
  readonly indices: Uint32Array
  readonly triangleSurface: Uint32Array
  readonly surfaces: readonly SurfaceId[]
}

/** A wall is within 1° of the tool's axis; a face is turned to the tool by more than that. */
const WALL_SIN = Math.sin(Math.PI / 180)
/** An edge turns outward by at least 20°. */
const EDGE_COS = Math.cos((20 * Math.PI) / 180)
/** Runs join over a gap of at most this (mm): slivers where two surfaces coincide. */
export const EDGE_GAP = 0.02
/** A mesh point is this near its surface (mm): the chord tolerance and the float32 rounding. */
const ON_SHAPE = 0.015
/** At most so many points of a wall's foot are kept: an R3 corner has about 12. */
const FOOT_POINTS = 100
/** How far from an edge its free sight to the tool is looked for (mm). */
const SIGHT_STEP = 0.05

/** Surfaces no edge is offered on: waste (offcuts, tabs, a skin) and the bevels themselves. */
function neverEdge(input: PartGeometryInput): (id: SurfaceId) => boolean {
  const broken = new Set(
    input.operations
      .filter((o) => o.kind === 'chamfer' || (o.kind === 'pocket' && o.stockCorner !== undefined))
      .map((o) => o.id),
  )
  return (id) => {
    const { owner, role } = surfaceParts(id)
    return broken.has(owner) || role === 'offcut' || role === 'skin' || /^tab\[\d+\]\./.test(role)
  }
}

/** A piece of an edge between two mesh vertices, the air on its left. */
interface Segment {
  readonly a: number
  readonly b: number
}
interface Chain {
  readonly points: Vec3[]
  readonly from: number
  readonly to: number
}

/** The part's edges, without those that lie in waste. */
export function partEdges(mesh: LabelledPart, input: PartGeometryInput): PartEdge[] {
  return withoutWaste(solidEdges(mesh, input), input)
}

/**
 * Whether the mesh is unusable for reading edges: a flat face of the stock looks two ways, so the
 * solid is inside out somewhere. Its edges are then unknown, not missing (TP2).
 */
export function insideOut(mesh: LabelledPart, input: PartGeometryInput): boolean {
  const shapes = surfaceShapes(input)
  const flat = mesh.surfaces.map((id) => {
    if (surfaceParts(id).owner !== 'stock') return false
    const of = shapes(id)
    return of.length === 1 && of[0]!.kind === 'plane'
  })
  if (!flat.includes(true)) return false
  const normals = triangleNormals(mesh.positions, mesh.indices)
  const planar = planarSurfaces(mesh, normals)
  return mesh.surfaces.some(
    (_, s) =>
      flat[s]! &&
      planar[s] === undefined &&
      mesh.triangleSurface.some(
        (x, t) => x === s && normals.subarray(3 * t, 3 * t + 3).some(Boolean),
      ),
  )
}

/**
 * Every edge of the solid, waste included: it depends only on the operations already cut, while
 * `withoutWaste` reads the outlines of the whole part. `reach`: how far beside an edge walls are
 * looked for (mm).
 */
export function solidEdges(mesh: LabelledPart, input: PartGeometryInput, reach = 0): PartEdge[] {
  const { positions: pos, indices, triangleSurface, surfaces } = mesh
  const never = neverEdge(input)
  const skip = surfaces.map(never)
  const ops = new Map(input.operations.map((o) => [o.id, o]))
  const axes = surfaces.map((id) => {
    const op = ops.get(surfaceParts(id).owner)
    return op === undefined ? undefined : operationAxis(op)
  })
  const shapes = surfaceShapes(input)
  const vertex = mergedVertices(pos)
  const normals = triangleNormals(pos, indices)
  const planar = planarSurfaces(mesh, normals)
  const at = (i: number): Vec3 => [pos[3 * i]!, pos[3 * i + 1]!, pos[3 * i + 2]!]
  const normalOf = (t: number): Vec3 | undefined => {
    const p = planar[triangleSurface[t]!]
    if (p !== undefined) return p.n
    const n: Vec3 = [normals[3 * t]!, normals[3 * t + 1]!, normals[3 * t + 2]!]
    return n[0] === 0 && n[1] === 0 && n[2] === 0 ? undefined : n
  }

  // the segments of each (direction, wall, face), and which surfaces meet at each vertex (each
  // with one of its triangles there)
  const S = surfaces.length
  const groups = new Map<number, Segment[]>()
  const meeting = new Map<number, Map<number, number>>()
  const meets = (v: number, s: number, t: number) => {
    const known = meeting.get(v)
    if (known === undefined) meeting.set(v, new Map([[s, t]]))
    else if (!known.has(s)) known.set(s, t)
  }
  // where another surface rises from a flat one: per surface, which vertices follow each other
  const feet = new Map<number, Map<number, number[]>>()
  const rises = (s: number, a: number, b: number) => {
    const of = feet.get(s) ?? new Map<number, number[]>()
    feet.set(s, of)
    for (const [v, w] of [
      [a, b],
      [b, a],
    ] as const) {
      const known = of.get(v)
      if (known === undefined) of.set(v, [w])
      else known.push(w)
    }
  }
  // the feet of all walls but those of offcuts, whatever they rise from
  const walls: { p: Vec3; q: Vec3; n: Vec3; other: Vec3 }[] = []
  const offcut = surfaces.map((id) => surfaceParts(id).role === 'offcut')
  forEachSeam(indices, vertex, triangleSurface, (h, twin) => {
    const t = Math.floor(h / 3)
    const u = Math.floor(twin / 3)
    const i = indices[h]!
    const j = indices[h - (h % 3) + ((h + 1) % 3)]!
    const [vi, vj] = [vertex[i]!, vertex[j]!]
    const [s1, s2] = [triangleSurface[t]!, triangleSurface[u]!]
    for (const v of [vi, vj]) {
      meets(v, s1, t)
      meets(v, s2, u)
    }
    if (skip[s1]! && skip[s2]!) return
    const n1 = normalOf(t)
    const n2 = normalOf(u)
    if (n1 === undefined || n2 === undefined || dot(n1, n2) > EDGE_COS) return
    const [p, q] = [at(i), at(j)]
    const e: Vec3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]]
    const turn = dot(cross(n1, n2), e)
    if (turn < 0) {
      if (reach > 0 && !offcut[s1]! && !offcut[s2]!)
        walls.push({ p: at(vi), q: at(vj), n: n1, other: n2 })
      if (!skip[s1]! && planar[s1] !== undefined) rises(s1, vi, vj)
      if (!skip[s2]! && planar[s2] !== undefined) rises(s2, vi, vj)
    }
    if (turn <= 0 || skip[s1]! || skip[s2]!) return
    DIRECTIONS.forEach((d, k) => {
      const axis = DIRECTION[d].n
      const [a1, a2] = [dot(n1, axis), dot(n2, axis)]
      const isFace = (s: number, a: number) => a > WALL_SIN && planar[s] !== undefined
      const isWall = (s: number, a: number) =>
        Math.abs(a) <= WALL_SIN &&
        // a round wall runs along the tool; a flat one may come from any side
        (planar[s] !== undefined ||
          (axes[s] !== undefined && Math.abs(dot(axes[s], axis)) > 0.9998))
      const add = (wall: number, face: number, seg: Segment) => {
        const key = (k * S + wall) * S + face
        const list = groups.get(key)
        if (list === undefined) groups.set(key, [seg])
        else list.push(seg)
      }
      // a triangle has its material on the left of its sides: the air is there going back
      if (isFace(s1, a1) && isWall(s2, a2)) add(s2, s1, { a: vj, b: vi })
      else if (isFace(s2, a2) && isWall(s1, a1)) add(s1, s2, { a: vi, b: vj })
    })
  })

  const seen = sight(mesh, normals)
  const out: PartEdge[] = []
  /** The walls that rise from the height of a face, in its face frame; kept per face. */
  const feetAt = new Map<string, FootSegment[]>()
  const feetOn = (face: number, d: Direction, plane: PlaneShape): FootSegment[] => {
    const key = `${face} ${d}`
    const known = feetAt.get(key)
    if (known !== undefined) return known
    const frame = faceFrame(d, input.stock)
    const flat = (p: Vec3): Vec2 => {
      const [x, y] = unapplyPlacement(frame, p)
      return [x, y]
    }
    const made = walls
      .filter(({ p, q }) => [p, q].every((x) => Math.abs(dot(plane.n, x) - plane.c) <= ON_SHAPE))
      // a triangle lies on the left of its sides: the face's gives the foot with the wall on the right
      .map(({ p, q, n, other }): FootSegment => {
        const [a, b] = [flat(p), flat(q)]
        return dot(n, plane.n) > dot(other, plane.n) ? [a, b] : [b, a]
      })
    feetAt.set(key, made)
    return made
  }
  for (const key of [...groups.keys()].sort((a, b) => a - b)) {
    const face = key % S
    const wall = Math.floor(key / S) % S
    const direction = DIRECTIONS[Math.floor(key / S / S)]!
    const facePlane = exactPlane(shapes(surfaces[face]!), planar[face]!)
    if (facePlane === undefined) continue
    const walls = shapes(surfaces[wall]!)
    const frame = faceFrame(direction, input.stock)
    const axis = frame.n
    const known = planar[wall]
    const wallShapes = walls.length > 0 ? walls : known === undefined ? [] : [known]
    const open = clear(surfaces[face]!, direction, axes[face])
    for (const chain of chainsOf(groups.get(key)!, at))
      for (const piece of byShape(chain, wallShapes)) {
        const points = piece.points.map((p) => onEdge(p, piece.shape, facePlane, axis))
        const length = pathLength(points, piece.shape, axis)
        if (length < EDGE_GAP) continue
        if (!open && !anySeen(points, direction, seen, facePlane, axis)) continue
        const local = points.map((p) => unapplyPlacement(frame, p))
        const closed = piece.from === piece.to && points.length > 2
        const end = (v: number): number =>
          endSurface([...(meeting.get(v)?.keys() ?? [])], wall, face, axis, planar)
        const ends = [end(piece.from), end(piece.to)] as const
        // the end surface looks along the run: the material ends there
        const airAt = (v: number, s: number, p: Vec3, q: Vec3): boolean => {
          const t = meeting.get(v)?.get(s)
          const n = s === wall || t === undefined ? undefined : normalOf(t)
          if (n === undefined) return false
          const d: Vec3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]]
          return dot(n, d) > 0.02 * Math.hypot(...d)
        }
        const footAt = (v: number): Vec2[] =>
          footFrom(feet.get(face), v).map((w): Vec2 => {
            const [x, y] = unapplyPlacement(frame, at(w))
            return [x, y]
          })
        const opens = closed
          ? ([false, false] as const)
          : ([
              airAt(piece.from, ends[0], points[1]!, points[0]!),
              airAt(piece.to, ends[1], points.at(-2)!, points.at(-1)!),
            ] as const)
        const foot = closed
          ? undefined
          : ([opens[0] ? [] : footAt(piece.from), opens[1] ? [] : footAt(piece.to)] as const)
        const beside = feetBeside({ points: local }, feetOn(face, direction, facePlane), reach)
        const element = elementOf(local, piece.shape, frame, closed)
        if (closed) local[local.length - 1] = local[0]!
        out.push({
          direction,
          wall: surfaces[wall]!,
          face: surfaces[face]!,
          ends: closed ? null : [surfaces[ends[0]]!, surfaces[ends[1]]!],
          open: opens,
          ...(foot?.some((f) => f.length > 2) === true ? { foot } : {}),
          ...(beside.length > 0 ? { beside } : {}),
          points: element?.kind === 'line' ? [local[0]!, local.at(-1)!] : local,
          element,
          length,
        })
      }
  }
  return out
}

/** The vertices along a wall's foot (`next`) from `v` on, up to a place where it forks. */
function footFrom(next: ReadonlyMap<number, readonly number[]> | undefined, v: number): number[] {
  if (next?.get(v)?.length !== 1) return []
  const out = [v]
  while (out.length < FOOT_POINTS) {
    const on = next.get(out.at(-1)!)!.filter((w) => w !== out.at(-2))
    if (on.length !== 1 || on[0] === v) break
    out.push(on[0]!)
  }
  return out
}

/** The surfaces a drill's point leaves (DF1275): cones, so no wall along the tool. */
function drillPoints(input: PartGeometryInput): ReadonlySet<SurfaceId> {
  return new Set(
    input.operations.flatMap((o) =>
      o.kind === 'drilling' && o.bottom.kind === 'drillPoint' && o.bottom.pointAngle < 180
        ? [`${o.id}.bottom`]
        : [],
    ),
  )
}

/**
 * The outward edges no V-bit's side fits (REQ2): between two flat surfaces both turned to the tool,
 * as where a slope meets a flat face; and between a face and a drill's point, where only the point
 * breaks through it (DF1275). `wall` and `face` are the two, in surface order, a drill's
 * point first; the points are the
 * mesh's, for drawing. Waste included, as `solidEdges`.
 */
export function solidRidges(mesh: LabelledPart, input: PartGeometryInput): PartEdge[] {
  const { positions: pos, indices, triangleSurface, surfaces } = mesh
  const skip = surfaces.map(neverEdge(input))
  const vertex = mergedVertices(pos)
  const normals = triangleNormals(pos, indices)
  const planar = planarSurfaces(mesh, normals)
  const points = drillPoints(input)
  const cone = surfaces.map((id) => points.has(id))
  const normalOf = (t: number): Vec3 | undefined => {
    const s = triangleSurface[t]!
    if (planar[s] !== undefined) return planar[s].n
    if (!cone[s]!) return undefined
    const n: Vec3 = [normals[3 * t]!, normals[3 * t + 1]!, normals[3 * t + 2]!]
    return Math.hypot(...n) === 0 ? undefined : n
  }
  const at = (i: number): Vec3 => [pos[3 * i]!, pos[3 * i + 1]!, pos[3 * i + 2]!]
  const S = surfaces.length
  const groups = new Map<number, Segment[]>()
  forEachSeam(indices, vertex, triangleSurface, (h, twin) => {
    const [t1, t2] = [Math.floor(h / 3), Math.floor(twin / 3)]
    const [s1, s2] = [triangleSurface[t1]!, triangleSurface[t2]!]
    const [n1, n2] = [normalOf(t1), normalOf(t2)]
    if (n1 === undefined || n2 === undefined || skip[s1]! || skip[s2]!) return
    if (cone[s1]! && cone[s2]!) return
    if (dot(n1, n2) > EDGE_COS) return
    const [i, j] = [indices[h]!, indices[h - (h % 3) + ((h + 1) % 3)]!]
    const [p, q] = [at(i), at(j)]
    if (dot(cross(n1, n2), [q[0] - p[0], q[1] - p[1], q[2] - p[2]]) <= 0) return
    // a drill's point is no wall to either side: only the face is turned to the tool
    const turned = (s: number, a: number) => (cone[s]! ? Math.abs(a) : a) > WALL_SIN
    const k = DIRECTIONS.findIndex(
      (d) => turned(s1, dot(n1, DIRECTION[d].n)) && turned(s2, dot(n2, DIRECTION[d].n)),
    )
    if (k < 0) return
    const first = cone[s1]! || (s1 < s2 && !cone[s2]!)
    const key = (k * S + (first ? s1 : s2)) * S + (first ? s2 : s1)
    const seg = first ? { a: vertex[i]!, b: vertex[j]! } : { a: vertex[j]!, b: vertex[i]! }
    const list = groups.get(key)
    if (list === undefined) groups.set(key, [seg])
    else list.push(seg)
  })
  return [...groups.keys()]
    .sort((a, b) => a - b)
    .flatMap((key) => {
      const direction = DIRECTIONS[Math.floor(key / S / S)]!
      const frame = faceFrame(direction, input.stock)
      const [wall, face] = [surfaces[Math.floor(key / S) % S]!, surfaces[key % S]!]
      return chainsOf(groups.get(key)!, at).flatMap(({ points }): PartEdge[] => {
        // two planes meet in a straight line
        const line = !cone[Math.floor(key / S) % S]! && !cone[key % S]!
        const drawn = line ? [points[0]!, points.at(-1)!] : points
        const length = drawn.slice(1).reduce((sum, p, i) => sum + distance(p, drawn[i]!), 0)
        if (length < EDGE_GAP) return []
        return [
          {
            direction,
            wall,
            face,
            ends: null,
            open: [false, false],
            points: drawn.map((p) => unapplyPlacement(frame, p)),
            element: null,
            length,
          },
        ]
      })
    })
}

/** A circle an edge lies on: its centre, radius and the unit normal of its plane. */
export interface EdgeRound {
  readonly centre: Vec3
  readonly radius: number
  readonly normal: Vec3
}

/** One edge of the solid between two surfaces, as it is drawn: any height, inner or outer. */
export interface SolidEdge {
  readonly surfaces: readonly [SurfaceId, SurfaceId]
  /** Part frame; a closed edge repeats its first point. */
  readonly points: readonly Vec3[]
  readonly closed: boolean
  readonly kind: 'line' | 'arc' | 'curve'
  /** An arc's circle. */
  readonly round?: EdgeRound
}

/**
 * Every edge where two surfaces meet at 20° or more, outward or inward, split where a surface
 * changes from one shape to the next (the coordinate tool, DF1188). With `input` its lines and arcs
 * come from the surfaces' exact shapes, as `partEdges`' do; a surface without one (a bevel, a floor
 * fillet) and a mesh without `input` give what fits the mesh.
 * Doc: docs/architecture/geometry.md#edges-of-the-part
 */
export function drawnEdges(mesh: LabelledPart, input?: PartGeometryInput): SolidEdge[] {
  const { positions: pos, indices, triangleSurface, surfaces } = mesh
  const vertex = mergedVertices(pos)
  const normals = triangleNormals(pos, indices)
  const planar = planarSurfaces(mesh, normals)
  const shapes = input === undefined ? () => [] : surfaceShapes(input)
  const at = (i: number): Vec3 => [pos[3 * i]!, pos[3 * i + 1]!, pos[3 * i + 2]!]
  const S = surfaces.length
  const groups = new Map<number, Segment[]>()
  forEachSeam(indices, vertex, triangleSurface, (h, twin) => {
    const t = Math.floor(h / 3)
    const u = Math.floor(twin / 3)
    const n = (k: number): Vec3 =>
      planar[triangleSurface[k]!]?.n ?? [normals[3 * k]!, normals[3 * k + 1]!, normals[3 * k + 2]!]
    const [n1, n2] = [n(t), n(u)]
    // a sliver has no direction of its own: its neighbours along the edge decide
    if (Math.hypot(...n1) === 0 || Math.hypot(...n2) === 0 || dot(n1, n2) > EDGE_COS) return
    const [vi, vj] = [vertex[indices[h]!]!, vertex[indices[h - (h % 3) + ((h + 1) % 3)]!]!]
    const [s1, s2] = [triangleSurface[t]!, triangleSurface[u]!]
    // the lower surface's triangle gives the direction, so one pair's segments run one way
    const key = Math.min(s1, s2) * S + Math.max(s1, s2)
    const seg = s1 < s2 ? { a: vi, b: vj } : { a: vj, b: vi }
    const list = groups.get(key)
    if (list === undefined) groups.set(key, [seg])
    else list.push(seg)
  })
  const out: SolidEdge[] = []
  for (const key of [...groups.keys()].sort((a, b) => a - b)) {
    const pair = [Math.floor(key / S), key % S] as const
    const chains = chainsOf(groups.get(key)!, at)
    // the mesh may be of another moment than `input`: a shape it does not lie on is not its own
    const holds = (shape: PlaneShape | CylinderShape) =>
      chains.every((c) => c.points.every((p) => offShape(p, shape) <= ON_SHAPE))
    const planeOf = (s: number): PlaneShape | undefined => {
      const flat = planar[s]
      const exact = flat && exactPlane(shapes(surfaces[s]!), flat)
      return exact !== undefined && holds(exact) ? exact : flat
    }
    // the flat side holds the edge's plane, the other one shapes it
    const f = planar[pair[1]] !== undefined && planar[pair[0]] === undefined ? 1 : 0
    const plane = planeOf(pair[f]!)
    const side = pair[1 - f]!
    const flat = planeOf(side)
    const round = shapes(surfaces[side]!)
    const wall = flat !== undefined ? [flat] : round.length === 1 ? round.filter(holds) : round
    const names = [surfaces[pair[0]]!, surfaces[pair[1]]!] as const
    for (const chain of chains)
      for (const piece of rounded(byShape(chain, wall)))
        for (const run of piece.shape === undefined ? atCorners(piece.points) : [piece.points]) {
          const e = drawn(run, piece.shape, plane)
          if (e !== undefined) out.push({ surfaces: names, ...e })
        }
  }
  return out
}

/** The pieces of a closed chain, the one its start lies inside of made whole. */
function rounded(pieces: Piece[]): Piece[] {
  const [first, last] = [pieces[0]!, pieces.at(-1)!]
  if (pieces.length < 2 || first.from !== last.to || first.shape !== last.shape) return pieces
  const points = [...last.points, ...first.points.slice(1)]
  return [{ ...first, points, from: last.from }, ...pieces.slice(1, -1)]
}

/** A run as the line, arc or curve it is; undefined for a sliver. */
function drawn(
  points: readonly Vec3[],
  wall: PlaneShape | CylinderShape | undefined,
  plane: PlaneShape | undefined,
): Omit<SolidEdge, 'surfaces'> | undefined {
  const length = points.slice(1).reduce((sum, p, i) => sum + distance(p, points[i]!), 0)
  if (length < EDGE_GAP) return undefined
  const closed = points.length > 3 && distance(points[0]!, points.at(-1)!) === 0
  const ends = (ps: readonly Vec3[]): Vec3[] => [ps[0]!, ps.at(-1)!]
  if (wall?.kind === 'plane' && plane !== undefined) {
    // the mesh's points lie on it but for a flattened arc's chords beside them
    const on = ends(points).map((p) => onEdge(p, wall, plane, plane.n))
    return { points: on, closed: false, kind: 'line' }
  }
  if (wall?.kind === 'cylinder' && plane !== undefined) {
    const lean = Math.abs(dot(plane.n, wall.axis))
    if (lean > Math.sin(Math.PI / 180)) {
      const on = points.map((p) => onEdge(p, wall, plane, wall.axis))
      if (closed) on[on.length - 1] = on[0]!
      if (lean < 0.9998) return { points: on, closed, kind: 'curve' }
      const k = (plane.c - dot(plane.n, wall.at)) / dot(plane.n, wall.axis)
      const round = { centre: along(wall.at, wall.axis, k), radius: wall.radius, normal: plane.n }
      return { points: on, closed, kind: 'arc', round }
    }
  }
  if (!closed && points.every((p) => offLine(p, points[0]!, points.at(-1)!) <= ON_SHAPE))
    return { points: ends(points), closed: false, kind: 'line' }
  const round = points.length > 3 ? roundOf(points) : undefined
  return { points, closed, kind: round === undefined ? 'curve' : 'arc', ...(round && { round }) }
}

/** The circle a run of at least four points lies on, if one does. */
function roundOf(points: readonly Vec3[]): EdgeRound | undefined {
  const [a, b, c] = [
    points[0]!,
    points[Math.floor((points.length - 1) / 3)]!,
    points[Math.floor((2 * (points.length - 1)) / 3)]!,
  ]
  const u: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const v: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]]
  const w = cross(u, v)
  const ww = dot(w, w)
  if (ww < 1e-12) return undefined
  // the circumcentre of three of its points
  const p = cross(w, u)
  const q = cross(v, w)
  const [uu, vv] = [dot(u, u), dot(v, v)]
  const centre = along(along(a, q, uu / (2 * ww)), p, vv / (2 * ww))
  const radius = distance(centre, a)
  const l = Math.sqrt(ww)
  const normal: Vec3 = [w[0] / l, w[1] / l, w[2] / l]
  const on = (x: Vec3) =>
    Math.abs(distance(x, centre) - radius) <= ON_SHAPE &&
    Math.abs(dot(normal, x) - dot(normal, centre)) <= ON_SHAPE
  return points.every(on) ? { centre, radius, normal } : undefined
}

/** A run cut at its corners, where it turns by more than an arc's chords do. */
function atCorners(points: readonly Vec3[]): Vec3[][] {
  const dir = (i: number): Vec3 => {
    const [p, q] = [points[i]!, points[i + 1]!]
    const l = distance(p, q) || 1
    return [(q[0] - p[0]) / l, (q[1] - p[1]) / l, (q[2] - p[2]) / l]
  }
  const out: Vec3[][] = []
  let from = 0
  for (let i = 1; i + 1 < points.length; i++)
    if (dot(dir(i - 1), dir(i)) < Math.SQRT1_2) {
      out.push(points.slice(from, i + 1))
      from = i
    }
  const last = points.slice(from)
  // a closed run that starts inside a stretch: the last one goes on in the first
  const round = out.length > 0 && distance(points[0]!, points.at(-1)!) === 0
  if (round && dot(dir(points.length - 2), dir(0)) >= Math.SQRT1_2)
    out[0] = [...last, ...out[0]!.slice(1)]
  else out.push(last)
  return out
}

const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

/** How far a point is off the straight line through `a` and `b`. */
function offLine(p: Vec3, a: Vec3, b: Vec3): number {
  const e: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const l = Math.hypot(...e)
  if (l === 0) return distance(p, a)
  return Math.hypot(...cross([p[0] - a[0], p[1] - a[1], p[2] - a[2]], e)) / l
}

/** The edges that are not wholly in waste (the frame round an outline, a slug). */
export function withoutWaste(edges: readonly PartEdge[], input: PartGeometryInput): PartEdge[] {
  const wastes = new Map<Direction, ReturnType<typeof faceWaste>>()
  return edges.filter((e) => {
    if (!wastes.has(e.direction))
      wastes.set(e.direction, faceWaste(input.operations, e.direction, input.stock))
    const waste = wastes.get(e.direction)
    if (waste === undefined) return true
    const mids = e.points.slice(1).map((q, i): Vec2 => {
      const p = e.points[i]!
      return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]
    })
    return ![...e.points.map((p): Vec2 => [p[0], p[1]]), ...mids].every((p) => waste.covers(p, 0))
  })
}

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
const along = (p: Vec3, n: Vec3, t: number): Vec3 => [
  p[0] + n[0] * t,
  p[1] + n[1] * t,
  p[2] + n[2] * t,
]

/** Per vertex the first vertex at the same place (`labelMesh` splits them per surface). */
function mergedVertices(pos: Float32Array): Uint32Array {
  const count = pos.length / 3
  // + 0: −0 and 0 are one place
  const clean = Float32Array.from(pos, (x) => x + 0)
  const bits = new Uint32Array(clean.buffer)
  const size = 2 ** Math.ceil(Math.log2(Math.max(4, 2 * count)))
  const slots = new Int32Array(size).fill(-1)
  const out = new Uint32Array(count)
  for (let v = 0; v < count; v++) {
    const [x, y, z] = [bits[3 * v]!, bits[3 * v + 1]!, bits[3 * v + 2]!]
    let k = mix(mix(mix(17, x), y), z) & (size - 1)
    for (;;) {
      const w = slots[k]!
      if (w < 0) {
        slots[k] = v
        out[v] = v
        break
      }
      if (bits[3 * w] === x && bits[3 * w + 1] === y && bits[3 * w + 2] === z) {
        out[v] = w
        break
      }
      k = (k + 1) & (size - 1)
    }
  }
  return out
}

const mix = (h: number, x: number): number => {
  const m = Math.imul(h ^ x, 0x9e3779b1)
  return m ^ (m >>> 15)
}

/**
 * Calls `found` once per mesh edge between two surfaces, with the half-edge of each side (half-edge
 * h: corner h % 3 of triangle h / 3 to its next corner). An edge of more than two triangles (two
 * cuts touching along a line) is left out.
 */
function forEachSeam(
  indices: Uint32Array,
  vertex: Uint32Array,
  surface: Uint32Array,
  found: (h: number, twin: number) => void,
): void {
  const count = indices.length
  const size = 2 ** Math.ceil(Math.log2(Math.max(4, 2 * count)))
  const slots = new Int32Array(size).fill(-1)
  const twice = new Uint8Array(count)
  const from = (h: number) => vertex[indices[h]!]!
  const to = (h: number) => vertex[indices[h - (h % 3) + ((h + 1) % 3)]!]!
  const find = (a: number, b: number): number => {
    let k = mix(mix(17, a), b) & (size - 1)
    while (slots[k]! >= 0 && (from(slots[k]!) !== a || to(slots[k]!) !== b))
      k = (k + 1) & (size - 1)
    return k
  }
  for (let h = 0; h < count; h++) {
    const k = find(from(h), to(h))
    if (slots[k]! < 0) slots[k] = h
    else twice[slots[k]!] = 1
  }
  for (let h = 0; h < count; h++) {
    if (from(h) === to(h) || slots[find(from(h), to(h))] !== h || twice[h] === 1) continue
    const twin = slots[find(to(h), from(h))]!
    if (twin < h || twice[twin] === 1) continue
    if (surface[Math.floor(h / 3)] !== surface[Math.floor(twin / 3)]) found(h, twin)
  }
}

/** Unit normals per triangle; zero for a sliver whose direction float32 does not tell. */
function triangleNormals(pos: Float32Array, indices: Uint32Array): Float64Array {
  const out = new Float64Array(indices.length)
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [3 * indices[t]!, 3 * indices[t + 1]!, 3 * indices[t + 2]!]
    const ux = pos[b]! - pos[a]!
    const uy = pos[b + 1]! - pos[a + 1]!
    const uz = pos[b + 2]! - pos[a + 2]!
    const vx = pos[c]! - pos[a]!
    const vy = pos[c + 1]! - pos[a + 1]!
    const vz = pos[c + 2]! - pos[a + 2]!
    const x = uy * vz - uz * vy
    const y = uz * vx - ux * vz
    const z = ux * vy - uy * vx
    const l = Math.hypot(x, y, z)
    const longest = Math.max(
      Math.hypot(ux, uy, uz),
      Math.hypot(vx, vy, vz),
      Math.hypot(ux - vx, uy - vy, uz - vz),
    )
    // its height over the longest side
    if (l <= 5e-3 * longest) continue
    out[t] = x / l
    out[t + 1] = y / l
    out[t + 2] = z / l
  }
  return out
}

/** The outward plane of each surface whose triangles all lie in one; undefined for a round one. */
function planarSurfaces(mesh: LabelledPart, normals: Float64Array): (PlaneShape | undefined)[] {
  const { positions: pos, indices, triangleSurface, surfaces } = mesh
  const first = new Int32Array(surfaces.length).fill(-1)
  const bent = new Uint8Array(surfaces.length)
  for (let t = 0; t < triangleSurface.length; t++) {
    const s = triangleSurface[t]!
    const [x, y, z] = [normals[3 * t]!, normals[3 * t + 1]!, normals[3 * t + 2]!]
    if (x === 0 && y === 0 && z === 0) continue
    const f = first[s]!
    if (f < 0) {
      first[s] = t
      continue
    }
    const same = x * normals[3 * f]! + y * normals[3 * f + 1]! + z * normals[3 * f + 2]!
    // 0.5°: a sliver's normal is off by float32's rounding, an arc's chords turn by more
    if (same < 0.99996) bent[s] = 1
  }
  return surfaces.map((_, s) => {
    const f = first[s]!
    if (f < 0 || bent[s] === 1) return undefined
    const n: Vec3 = [normals[3 * f]!, normals[3 * f + 1]!, normals[3 * f + 2]!]
    const i = 3 * indices[3 * f]!
    return { kind: 'plane', n, c: dot(n, [pos[i]!, pos[i + 1]!, pos[i + 2]!]) }
  })
}

/** The face's exact plane (outward), the mesh's own when not known; undefined for a round face. */
function exactPlane(
  shapes: readonly (PlaneShape | CylinderShape)[],
  mesh: PlaneShape,
): PlaneShape | undefined {
  if (shapes.length === 0) return mesh
  const p = shapes.find(
    (s): s is PlaneShape => s.kind === 'plane' && Math.abs(dot(s.n, mesh.n)) > 0.999,
  )
  if (p === undefined) return undefined
  return dot(p.n, mesh.n) > 0 ? p : { kind: 'plane', n: [-p.n[0], -p.n[1], -p.n[2]], c: -p.c }
}

/** Chains the segments of one wall and face, start to end, then joins chains over small gaps. */
function chainsOf(segments: readonly Segment[], point: (v: number) => Vec3): Chain[] {
  const next = new Map<number, number[]>()
  const into = new Set<number>()
  segments.forEach((s, i) => {
    const l = next.get(s.a)
    if (l === undefined) next.set(s.a, [i])
    else l.push(i)
    into.add(s.b)
  })
  const used = new Uint8Array(segments.length)
  const chains: Chain[] = []
  const walk = (i: number) => {
    const from = segments[i]!.a
    const points = [point(from)]
    let to = from
    for (let k: number | undefined = i; k !== undefined;) {
      used[k] = 1
      to = segments[k]!.b
      points.push(point(to))
      if (to === from) break
      k = next.get(to)?.find((j) => used[j] === 0)
    }
    chains.push({ points, from, to })
  }
  // open chains from their start, then the closed ones
  segments.forEach((s, i) => used[i] === 0 && !into.has(s.a) && walk(i))
  segments.forEach((_, i) => used[i] === 0 && walk(i))
  return joined(chains)
}

function joined(chains: readonly Chain[]): Chain[] {
  const out: Chain[] = []
  const rest = [...chains]
  while (rest.length > 0) {
    let c = rest.shift()!
    for (let grown = c.from !== c.to; grown;) {
      grown = false
      const end = c.points.at(-1)!
      const start = c.points[0]!
      const after = rest.findIndex((o) => o.from !== o.to && near(end, o.points[0]!))
      const before = rest.findIndex((o) => o.from !== o.to && near(o.points.at(-1)!, start))
      const k = after >= 0 ? after : before
      if (k < 0) continue
      const [o] = rest.splice(k, 1)
      const [a, b] = after >= 0 ? [c, o!] : [o!, c]
      c = { points: [...a.points, ...b.points], from: a.from, to: b.to }
      grown = true
    }
    // a loop broken by one gap closes
    const loop = c.from !== c.to && c.points.length > 3 && near(c.points.at(-1)!, c.points[0]!)
    out.push(loop ? { ...c, points: [...c.points, c.points[0]!], to: c.from } : c)
  }
  return out
}

const near = (a: Vec3, b: Vec3): boolean =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= EDGE_GAP

type Piece = Chain & { readonly shape: PlaneShape | CylinderShape | undefined }

/** Cuts a chain where it leaves one shape of its wall for another (a groove's side and its end). */
function byShape(chain: Chain, shapes: readonly (PlaneShape | CylinderShape)[]): Piece[] {
  if (shapes.length === 1) return [{ ...chain, shape: shapes[0]! }]
  if (shapes.length === 0) return [{ ...chain, shape: undefined }]
  const { points } = chain
  const out: Piece[] = []
  let i = 0
  while (i + 1 < points.length) {
    // the shape that holds the most of what follows
    let best: { shape: PlaneShape | CylinderShape | undefined; to: number } = {
      shape: undefined,
      to: i + 1,
    }
    for (const shape of shapes) {
      let to = i
      while (to < points.length && offShape(points[to]!, shape) <= ON_SHAPE) to++
      if (to - 1 >= best.to && (best.shape === undefined || to - 1 > best.to))
        best = { shape, to: to - 1 }
    }
    const whole = i === 0 && best.to === points.length - 1
    out.push({
      shape: best.shape,
      points: points.slice(i, best.to + 1),
      from: i === 0 ? chain.from : -1,
      to: whole || best.to === points.length - 1 ? chain.to : -2,
    })
    i = best.to
  }
  return out
}

/** A mesh point moved onto the wall's shape and the face's plane. */
function onEdge(
  p: Vec3,
  wall: PlaneShape | CylinderShape | undefined,
  face: PlaneShape,
  axis: Vec3,
): Vec3 {
  if (wall?.kind === 'plane') {
    // the nearest point of the line where the two planes meet
    const c = dot(wall.n, face.n)
    const a = wall.c - dot(wall.n, p)
    const b = face.c - dot(face.n, p)
    const k = 1 - c * c
    return along(along(p, wall.n, (a - c * b) / k), face.n, (b - c * a) / k)
  }
  let q = p
  if (wall !== undefined) {
    const d: Vec3 = [p[0] - wall.at[0], p[1] - wall.at[1], p[2] - wall.at[2]]
    const w = dot(d, wall.axis)
    const out = along(d, wall.axis, -w)
    const r = Math.hypot(...out)
    if (r > 0) q = along(p, out, wall.radius / r - 1)
  }
  return along(q, axis, (face.c - dot(face.n, q)) / dot(face.n, axis))
}

function pathLength(
  points: readonly Vec3[],
  wall: PlaneShape | CylinderShape | undefined,
  axis: Vec3,
): number {
  let sum = 0
  for (let i = 1; i < points.length; i++) {
    const [p, q] = [points[i - 1]!, points[i]!]
    const d: Vec3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]]
    const rise = dot(d, axis)
    const chord = Math.sqrt(Math.max(0, dot(d, d) - rise * rise))
    const flat =
      wall?.kind === 'cylinder'
        ? 2 * wall.radius * Math.asin(Math.min(1, chord / 2 / wall.radius))
        : chord
    sum += Math.hypot(flat, rise)
  }
  return sum
}

/** The run in plan view: the wall's line or arc between its ends. */
function elementOf(
  points: readonly Vec3[],
  wall: PlaneShape | CylinderShape | undefined,
  frame: ReturnType<typeof faceFrame>,
  closed: boolean,
): Element | null {
  if (wall === undefined) return null
  const uv = (p: Vec3): Vec2 => [p[0], p[1]]
  const a = uv(points[0]!)
  const b = closed ? a : uv(points.at(-1)!)
  if (wall.kind === 'plane') return { kind: 'line', a, b }
  const centre = uv(unapplyPlacement(frame, wall.at))
  const m = uv(points[1]!)
  const turn = (a[0] - centre[0]) * (m[1] - centre[1]) - (a[1] - centre[1]) * (m[0] - centre[0])
  return { kind: 'arc', a, b, centre, ccw: turn > 0 }
}

/** Which surface ends a run at a vertex: a wall before a face, then by surface order. */
function endSurface(
  met: readonly number[],
  wall: number,
  face: number,
  axis: Vec3,
  planar: readonly (PlaneShape | undefined)[],
): number {
  const others = met.filter((s) => s !== wall && s !== face).sort((a, b) => a - b)
  const upright = others.find((s) => {
    const n = planar[s]?.n
    return n === undefined || Math.abs(dot(n, axis)) <= WALL_SIN
  })
  return upright ?? others[0] ?? wall
}

/** A stock face and a floor cut from this direction are always open to the tool. */
const clear = (face: SurfaceId, direction: Direction, axis: Vec3 | undefined): boolean =>
  face === STOCK_FACE[direction] ||
  (axis !== undefined && dot(axis, DIRECTION[direction].n) > 0.9998 && /\.floor$/.test(face))

/** Whether some place of the run, just over the face, is open to the tool. */
function anySeen(
  points: readonly Vec3[],
  direction: Direction,
  seen: (p: Vec3, d: Direction) => boolean,
  face: PlaneShape,
  axis: Vec3,
): boolean {
  const n = points.length - 1
  for (const [k, f] of [
    [0, 0.5],
    [0, 0.1],
    [n - 1, 0.9],
    [Math.floor(n / 2), 0.5],
  ] as const) {
    const [p, q] = [points[k]!, points[k + 1]!]
    const e: Vec3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]]
    const l = Math.hypot(...e)
    if (l === 0) continue
    // the face lies on the run's right, seen from the tool
    const right = cross(e, axis)
    const over = along(along(p, e, f), right, SIGHT_STEP / Math.hypot(...right))
    if (seen(along(over, face.n, SIGHT_STEP), direction)) return true
  }
  return false
}

/** Free sight from a point along a direction: no triangle of the part is above it. */
function sight(
  { positions: pos, indices }: LabelledPart,
  normals: Float64Array,
): (p: Vec3, d: Direction) => boolean {
  const CELLS = 64
  const made = new Map<Direction, (p: Vec3) => boolean>()
  const build = (d: Direction): ((p: Vec3) => boolean) => {
    const { u, v, n } = DIRECTION[d]
    const pick = (a: Vec3) => ({ i: a.findIndex((x) => x !== 0), s: a[0] + a[1] + a[2] })
    const [au, av, an] = [pick(u), pick(v), pick(n)]
    // only what looks away from the tool can lie above a point in the air
    const facing: number[] = []
    const box = [Infinity, Infinity, -Infinity, -Infinity]
    for (let t = 0; t < indices.length; t += 3) {
      if (normals[t + an.i]! * an.s >= -1e-6) continue
      facing.push(t)
      for (let k = 0; k < 3; k++) {
        const i = 3 * indices[t + k]!
        box[0] = Math.min(box[0]!, pos[i + au.i]!)
        box[1] = Math.min(box[1]!, pos[i + av.i]!)
        box[2] = Math.max(box[2]!, pos[i + au.i]!)
        box[3] = Math.max(box[3]!, pos[i + av.i]!)
      }
    }
    const size = Math.max(box[2]! - box[0]!, box[3]! - box[1]!, 1) / CELLS
    const cell = (x: number, lo: number) => Math.floor((x - lo) / size)
    const cells = new Map<number, number[]>()
    for (const t of facing) {
      const [a, b, c] = [3 * indices[t]!, 3 * indices[t + 1]!, 3 * indices[t + 2]!]
      const span = (i: number, lo: number): [number, number] => [
        cell(Math.min(pos[a + i]!, pos[b + i]!, pos[c + i]!), lo),
        cell(Math.max(pos[a + i]!, pos[b + i]!, pos[c + i]!), lo),
      ]
      const [i0, i1] = span(au.i, box[0]!)
      const [j0, j1] = span(av.i, box[1]!)
      for (let i = i0; i <= i1; i++)
        for (let j = j0; j <= j1; j++) {
          const key = i * 4096 + j
          const list = cells.get(key)
          if (list === undefined) cells.set(key, [t])
          else list.push(t)
        }
    }
    return (p) => {
      const [x, y, z] = [p[au.i]!, p[av.i]!, p[an.i]! * an.s]
      if (x < box[0]! || y < box[1]!) return true
      for (const t of cells.get(cell(x, box[0]!) * 4096 + cell(y, box[1]!)) ?? []) {
        const [a, b, c] = [3 * indices[t]!, 3 * indices[t + 1]!, 3 * indices[t + 2]!]
        const ax = pos[a + au.i]! - x
        const ay = pos[a + av.i]! - y
        const bx = pos[b + au.i]! - x
        const by = pos[b + av.i]! - y
        const cx = pos[c + au.i]! - x
        const cy = pos[c + av.i]! - y
        const w0 = bx * cy - cx * by
        const w1 = cx * ay - ax * cy
        const w2 = ax * by - bx * ay
        if (!((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0))) continue
        const s = w0 + w1 + w2
        if (s === 0) continue
        const at = ((w0 * pos[a + an.i]! + w1 * pos[b + an.i]! + w2 * pos[c + an.i]!) / s) * an.s
        if (at > z) return false
      }
      return true
    }
  }
  return (p, d) => {
    let f = made.get(d)
    if (f === undefined) made.set(d, (f = build(d)))
    return f(p)
  }
}
