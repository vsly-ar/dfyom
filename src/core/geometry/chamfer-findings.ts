/**
 * The findings of an edge chamfer (E3) from 2D offsets of its edge, through the 2D port:
 * - `chamferMeets`: material beside the chamfered loops narrower than 2 × width (a tooth, an island,
 *   a wall between two loops): the bevels from both sides meet in a ridge and the top face goes.
 *   The material within 2w + 1 of the chosen loops (clipped only by the air of chosen loops), rest
 *   material of a disc of radius w (corners left out, they are mitres); the wall's width by
 *   bisecting that radius. E4a: a wall to an unchosen loop is found only once the one bevel
 *   crosses it (`oneSided`: its band of width w reaches that loop's air).
 * - `chamferMeetsBetween` (DF183): the wall between two chamfers on the same face: their bevel
 *   bands (the material within each one's width of its chosen loops) overlap, so the wall between
 *   them is narrower than the two widths together; the wall by bisecting both widths' share.
 * - `chamferIncomplete`: air beside the edge narrower than the tool's tip (a neck, a narrow notch
 *   round an outline): the tip's axis region (the air shrunk by dt/2) stays farther than dt/2 from
 *   part of the edge, so that part is chamfered narrower than asked or not at all. Gated by the
 *   air's rest material for the tip radius, then measured by sampling the edge every 0.5 mm.
 * Both are in the face frame, sharp inside corners left out (`cornerZones`: `dfm.cornerSharp`
 * covers them), on a split piece only within its cell. A port failure gives no finding (the
 * harmless side; the evaluation reports the port fault). Pure.
 * Doc: docs/modes/edge-chamfers.md#dfm-findings, docs/modes/edge-chamfers.md#implementation-e3
 */
import { Ok, type AppResult } from '../../shared/result'
import { chainSampler, closestOnChains } from './2d/measure'
import {
  elementLength,
  regionArea,
  regionLoops,
  reverseLoop,
  signedArea,
  type Loop,
  type Region,
  type RegionPiece,
} from './2d/model'
import type { Region2dPort } from './2d/port'
import { keepable, trapCount } from './2d/traps'
import { cornerZones, findRestMaterial, type RestPiece } from './2d/rest-material'
import type { LoopChamferGeometry, Vec2 } from './model'
import { choosesEveryLoop, loopChamferEdgeLoops, loopChamferRegion } from './outline'

/** Widths and tips are checked this much below their size (`FIT_SLACK`): equal is no finding. */
const SLACK = 0.005
/** The edge is sampled this often (mm) for the part a tip does not reach. */
const SAMPLE_STEP = 0.5
/** An edge point farther than the tip radius plus this (mm) from the tip's axis is not reached. */
const REACH_TOLERANCE = 0.01
/** The wall width is bisected to this (mm). */
const WALL_PRECISION = 0.01
/** Markers listed at most. */
const POINTS_MAX = 10
const CACHE_SIZE = 32

/** An overlap of bevel bands smaller than this (mm²) is a touch, not a meeting. */
const OVERLAP_MIN = 1e-6
/** Two chamfers are on the same face when their `onZ` differ by less than this (mm). */
const SAME_FACE = 1e-3

/** The material between chamfered loops is narrower than the bevels on both sides. */
export interface ChamferMeet {
  /** The largest piece's marker, face frame. */
  readonly at: Vec2
  /** Every piece's marker (flat u, v pairs), largest first. */
  readonly points: readonly number[]
  /** The narrowest material width there (mm, within 0.01). */
  readonly wall: number
  /**
   * The widest width of this chamfer that keeps the wall's top (mm): half the wall within one
   * chamfer, its share of the wall by the two widths against another chamfer (DF183), the whole
   * wall when the other side is a loop it leaves sharp (`oneSided`).
   */
  readonly max: number
  /** DF183: the other chamfer whose bevel meets this one's; absent = within this chamfer. */
  readonly with?: string
  /** E4a: the one bevel crosses the wall to a loop of its edge that is not chosen. */
  readonly oneSided?: true
}

/** Part of the edge the tip does not reach. */
export interface ChamferMiss {
  /** Edge length not reached (mm, to the 0.5 mm sampling). */
  readonly length: number
  /** The middle of the longest stretch, face frame. */
  readonly at: Vec2
  /** Each stretch's middle (flat u, v pairs), longest first. */
  readonly points: readonly number[]
}

type Op = Pick<LoopChamferGeometry, 'edge' | 'width'>
/** A chamfer as the meeting check between chamfers sees it. */
export type MeetOp = Pick<
  LoopChamferGeometry,
  'id' | 'edge' | 'width' | 'onZ' | 'direction' | 'plane'
>

const caches = new WeakMap<Region2dPort, Map<string, unknown>>()

function cached<T>(port: Region2dPort, key: string, make: () => T): T {
  let cache = caches.get(port)
  if (cache === undefined) caches.set(port, (cache = new Map()))
  if (cache.has(key)) {
    const hit = cache.get(key) as T
    cache.delete(key)
    cache.set(key, hit)
    return hit
  }
  const before = trapCount(port)
  const v = make()
  // DF630: never a value made through a trap (shapes.md#traps-of-the-library)
  if (!keepable(port, before)) return v
  cache.set(key, v)
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!)
  return v
}

/** In the split piece's cell (no `within`: everywhere). */
const inCell = (op: Op, p: Vec2): boolean => {
  const w = op.edge.within
  return (
    w === undefined ||
    (p[0] >= w.min[0] - 1e-6 &&
      p[0] <= w.max[0] + 1e-6 &&
      p[1] >= w.min[1] - 1e-6 &&
      p[1] <= w.max[1] + 1e-6)
  )
}

/** The air beside the edge, at least `t` wide round an outside edge (a band round the part). */
function airAround(op: Op, port: Region2dPort, t: number): AppResult<Region> {
  const r = loopChamferRegion(op)
  if (op.edge.side === 'inside') return Ok(r)
  return port.offset(r, -t).andThen((g) => port.difference(g, r))
}

/** The material within `t` of the edge. */
function materialAround(op: Op, port: Region2dPort, t: number): AppResult<Region> {
  const r = loopChamferRegion(op)
  if (op.edge.side === 'inside') return port.offset(r, -t).andThen((g) => port.difference(g, r))
  return port.offset(r, t).andThen((s) => port.difference(r, s))
}

/**
 * `chamferMeets`: undefined when every bit of material beside the chosen loops is at least
 * 2 × width wide and no bevel crosses a wall to an unchosen loop (or the port fails); the
 * narrower (smaller `max`) when both.
 */
export function chamferMeets(op: Op, port: Region2dPort): ChamferMeet | undefined {
  const w = op.width
  if (!(w > SLACK)) return undefined
  const key = JSON.stringify(['meets', op.edge, w])
  return cached(port, key, () => {
    const self = meetsItself(op, port)
    const cross = choosesEveryLoop(op) ? undefined : crossesToUnchosen(op, port)
    return narrowestMeet([self, cross])
  })
}

/** The bevels of the chosen loops meeting within the chamfer (a tooth, an island, a wall). */
function meetsItself(op: Op, port: Region2dPort): ChamferMeet | undefined {
  const w = op.width
  const band = choosesEveryLoop(op)
    ? materialAround(op, port, 2 * w + 1)
    : chosenBand(op, port, 2 * w + 1)
  if (band.isErr()) return undefined
  const rest = (r: number): RestPiece[] =>
    findRestMaterial(port, band.unwrap(), r)
      .unwrapOr([])
      .filter((p) => inCell(op, p.at))
  const pieces = rest(w - SLACK)
  if (pieces.length === 0) return undefined
  // the widest disc that still fits everywhere: half the narrowest wall
  let lo = 0
  let hi = w - SLACK
  while (hi - lo > WALL_PRECISION / 2) {
    const mid = (lo + hi) / 2
    if (rest(mid).length === 0) lo = mid
    else hi = mid
  }
  return {
    at: pieces[0]!.at,
    points: pieces.slice(0, POINTS_MAX).flatMap((p) => [p.at[0], p.at[1]]),
    wall: 2 * lo,
    max: lo,
  }
}

/**
 * E4a: the chosen loops' bevel band (width w) reaching the air of a piece of the edge with no
 * chosen loop: the one bevel takes the wall's whole top. The wall by bisecting the band's width.
 */
function crossesToUnchosen(op: Op, port: Region2dPort): ChamferMeet | undefined {
  const { unchosenAir } = splitAir(op)
  if (unchosenAir.pieces.length === 0) return undefined
  const hit = (t: number): RegionPiece[] => {
    if (!(t > 0)) return []
    const r = chosenBand(op, port, t).andThen((b) => port.intersect(b, unchosenAir))
    return r.isErr() ? [] : overlapPieces(r.unwrap(), (p) => inCell(op, p))
  }
  const pieces = hit(op.width - SLACK)
  if (pieces.length === 0) return undefined
  let lo = 0
  let hi = op.width - SLACK
  while (hi - lo > WALL_PRECISION / 2) {
    const mid = (lo + hi) / 2
    if (hit(mid).length === 0) lo = mid
    else hi = mid
  }
  return { ...markers(pieces), wall: lo, max: lo, oneSided: true }
}

/**
 * DF183: the bevels of two chamfers on the same face meeting on the wall between them: their
 * bands (the material within each width of its chosen loops) overlap. Undefined when they keep a
 * top, are on different faces, share a loop (the same edge twice is not a wall), either is a
 * pattern's (its own web finding) or the port fails. `max` is `op`'s share of the wall.
 */
export function chamferMeetsBetween(
  op: MeetOp,
  other: MeetOp,
  port: Region2dPort,
): ChamferMeet | undefined {
  if (op.id === other.id || !sameFace(op, other)) return undefined
  if (op.edge.pattern === true || other.edge.pattern === true) return undefined
  if (!(op.width > SLACK) || !(other.width > SLACK) || sharesLoop(op, other)) return undefined
  // one measure per pair, whichever chamfer asks first
  const [a, b] = op.id < other.id ? [op, other] : [other, op]
  const key = JSON.stringify(['between', a.edge, a.width, b.edge, b.width])
  const met = cached(port, key, () => meetBetween(a, b, port))
  if (met === undefined) return undefined
  return {
    at: met.at,
    points: met.points,
    wall: met.s * (a.width + b.width),
    max: met.s * op.width,
    with: other.id,
  }
}

/** The pair's overlap at full widths, and the largest share `s` of both widths that keeps a top. */
function meetBetween(
  a: MeetOp,
  b: MeetOp,
  port: Region2dPort,
): { at: Vec2; points: readonly number[]; s: number } | undefined {
  const inBoth = (p: Vec2): boolean => inCell(a, p) && inCell(b, p)
  const hit = (ta: number, tb: number): RegionPiece[] => {
    if (!(ta > 0) || !(tb > 0)) return []
    const r = bevelBand(a, port, ta).andThen((fa) =>
      bevelBand(b, port, tb).andThen((fb) => port.intersect(fa, fb)),
    )
    return r.isErr() ? [] : overlapPieces(r.unwrap(), inBoth)
  }
  const pieces = hit(a.width - SLACK, b.width - SLACK)
  if (pieces.length === 0) return undefined
  const sum = a.width + b.width
  let lo = 0
  let hi = 1
  while ((hi - lo) * sum > WALL_PRECISION / 2) {
    const mid = (lo + hi) / 2
    if (hit(mid * a.width, mid * b.width).length === 0) lo = mid
    else hi = mid
  }
  return { ...markers(pieces), s: lo }
}

/** The finding with the smallest suggested width; its markers first, then the others'. */
export function narrowestMeet(
  meets: readonly (ChamferMeet | undefined)[],
): ChamferMeet | undefined {
  const all = meets.filter((m): m is ChamferMeet => m !== undefined)
  if (all.length === 0) return undefined
  const best = all.reduce((x, y) => (y.max < x.max ? y : x))
  const points = [best, ...all.filter((m) => m !== best)].flatMap((m) => m.points)
  return { ...best, points: points.slice(0, 2 * POINTS_MAX) }
}

/** Same direction and face height: bevels from both can meet on a wall's top. */
const sameFace = (a: MeetOp, b: MeetOp): boolean =>
  (a.direction ?? '+z') === (b.direction ?? '+z') &&
  a.plane?.id === b.plane?.id &&
  Math.abs(a.onZ - b.onZ) < SAME_FACE

/** Two chamfers along the same edge with a chosen loop in common (the same bevel twice). */
function sharesLoop(a: MeetOp, b: MeetOp): boolean {
  if (a.edge.side !== b.edge.side) return false
  if (JSON.stringify(a.edge.shape) !== JSON.stringify(b.edge.shape)) return false
  const lb = loopChamferEdgeLoops(b)
  // EB3d: single sides of one loop count as sharing it (they meet only in a corner's mitre)
  return loopChamferEdgeLoops(a).some((l, i) => l.chosen && lb[i]?.chosen === true)
}

/** A chamfer's bevel band at the face: the material within `t` of its chosen loops. */
function bevelBand(op: Op, port: Region2dPort, t: number): AppResult<Region> {
  if (choosesEveryLoop(op)) return materialAround(op, port, t)
  return chosenBand(op, port, t).andThen((b) => port.difference(b, loopChamferRegion(op)))
}

/**
 * The material within `t` of the chosen loops of an inside edge (E4a), clipped by the air of the
 * pieces with a chosen loop only: the air of a piece left sharp counts as material, so a wall to
 * it is not narrower than the band.
 */
function chosenBand(op: Op, port: Region2dPort, t: number): AppResult<Region> {
  const { chosenAir, chosenLoops } = splitAir(op)
  let acc: AppResult<Region> = Ok({ pieces: [] })
  for (const l of chosenLoops)
    acc = acc.andThen((u) => loopBand(l, port, t).andThen((b) => port.union(u, b)))
  return acc.andThen((u) => port.difference(u, chosenAir))
}

interface EdgeLoop {
  readonly loop: Loop
  /** A hole of its piece: the material (an island) is inside it. */
  readonly island: boolean
}

/**
 * The edge region's pieces split by whether a loop of theirs is chosen, and the chosen loops. The
 * indices run as `loopChamferEdgeLoops`: per piece its outer loop, then its holes.
 */
function splitAir(op: Op): { chosenAir: Region; unchosenAir: Region; chosenLoops: EdgeLoop[] } {
  const chosen = op.edge.loops
  const chosenAir: RegionPiece[] = []
  const unchosenAir: RegionPiece[] = []
  const chosenLoops: EdgeLoop[] = []
  let i = 0
  for (const piece of loopChamferRegion(op).pieces) {
    let any = false
    const loops: EdgeLoop[] = [
      { loop: piece.outer, island: false },
      ...piece.holes.map((loop) => ({ loop, island: true })),
    ]
    for (const l of loops) {
      if (chosen === undefined || chosen.includes(i)) {
        any = true
        chosenLoops.push(l)
      }
      i++
    }
    if (any) chosenAir.push(piece)
    else unchosenAir.push(piece)
  }
  return { chosenAir: { pieces: chosenAir }, unchosenAir: { pieces: unchosenAir }, chosenLoops }
}

/** The material within `t` of one loop on its material side (outside an outer, inside an island). */
function loopBand({ loop, island }: EdgeLoop, port: Region2dPort, t: number): AppResult<Region> {
  const ccw = signedArea(loop) >= 0 ? loop : reverseLoop(loop)
  return port
    .normalise([ccw])
    .andThen((r) =>
      island
        ? port.offset(r, t).andThen((s) => port.difference(r, s))
        : port.offset(r, -t).andThen((g) => port.difference(g, r)),
    )
}

/** The pieces of an overlap above a touch, with a marker in the cell, largest first. */
function overlapPieces(r: Region, keep: (p: Vec2) => boolean): RegionPiece[] {
  const area = (p: RegionPiece): number => regionArea({ pieces: [p] })
  return r.pieces
    .filter((p) => area(p) > OVERLAP_MIN && keep(pieceMarker(p)))
    .sort((x, y) => area(y) - area(x))
}

/**
 * A point on the piece's boundary, on the wall the overlap marks: the middle of its longest
 * element (a line's midpoint, an arc's start).
 */
function pieceMarker(p: RegionPiece): Vec2 {
  let best = p.outer.elements[0]
  if (best === undefined) return [0, 0]
  for (const e of p.outer.elements) if (elementLength(e) > elementLength(best)) best = e
  return best.kind === 'line' ? [(best.a[0] + best.b[0]) / 2, (best.a[1] + best.b[1]) / 2] : best.a
}

function markers(pieces: readonly RegionPiece[]): { at: Vec2; points: readonly number[] } {
  return {
    at: pieceMarker(pieces[0]!),
    points: pieces.slice(0, POINTS_MAX).flatMap((p) => [...pieceMarker(p)]),
  }
}

/**
 * `chamferIncomplete` for a tip of Ø `tip`: undefined when the tip's axis comes within its radius
 * of the whole edge (sharp inside corners aside), for a pointed tool, or when the port fails.
 */
export function chamferIncomplete(
  op: Op,
  port: Region2dPort,
  tip: number,
): ChamferMiss | undefined {
  const r = tip / 2
  if (!(r > SLACK)) return undefined
  const key = JSON.stringify(['incomplete', op.edge, op.width, tip])
  return cached(port, key, () => {
    const air = airAround(op, port, tip + 2 * op.width + 1)
    if (air.isErr()) return undefined
    // the cheap gate: nothing of the air beyond the tip's reach but its corners
    const rest = findRestMaterial(port, air.unwrap(), r - SLACK).unwrapOr([])
    if (!rest.some((p) => inCell(op, p.at))) return undefined
    const axis = port.offset(air.unwrap(), r)
    if (axis.isErr()) return undefined
    const axisLoops = regionLoops(axis.unwrap())
    const zones = cornerZones(air.unwrap(), r)
      .map((z) => z.elements[0])
      .flatMap((e) =>
        e?.kind === 'arc'
          ? [{ c: e.centre, r: Math.hypot(e.a[0] - e.centre[0], e.a[1] - e.centre[1]) }]
          : [],
      )
    const reached = (p: Vec2): boolean => {
      if (!inCell(op, p)) return true
      if (zones.some((z) => Math.hypot(p[0] - z.c[0], p[1] - z.c[1]) <= z.r)) return true
      const d = closestOnChains(axisLoops, p)
      return d !== undefined && d.distance <= r + REACH_TOLERANCE
    }
    const stretches: { length: number; at: Vec2 }[] = []
    for (const loop of edgeLoops(op)) stretches.push(...missing(loop, port, reached))
    if (stretches.length === 0) return undefined
    stretches.sort((a, b) => b.length - a.length)
    return {
      length: stretches.reduce((s, x) => s + x.length, 0),
      at: stretches[0]!.at,
      points: stretches.slice(0, POINTS_MAX).flatMap((s) => [s.at[0], s.at[1]]),
    }
  })
}

/** The chamfered loops (an outside edge: the part's outline only; E4a: the chosen ones). */
const edgeLoops = (op: Op): Loop[] =>
  choosesEveryLoop(op)
    ? regionLoops(loopChamferRegion(op))
    : loopChamferEdgeLoops(op).flatMap((l) => (l.chosen ? [l.loop] : []))

/** The stretches of a closed loop whose samples are not reached: length and middle. */
function missing(
  loop: Loop,
  port: Region2dPort,
  reached: (p: Vec2) => boolean,
): { length: number; at: Vec2 }[] {
  const total = port.length(loop)
  if (!(total > 0)) return []
  const n = Math.max(4, Math.ceil(total / SAMPLE_STEP))
  const step = total / n
  const at = chainSampler(loop, true)
  const points: Vec2[] = []
  const miss: boolean[] = []
  for (let i = 0; i < n; i++) {
    const p = at((i + 0.5) * step)
    if (p.isErr()) return []
    points.push(p.unwrap().point)
    miss.push(!reached(p.unwrap().point))
  }
  if (miss.every((m) => m)) return [{ length: total, at: points[Math.floor(n / 2)]! }]
  // start after a reached sample, so no stretch wraps round the loop's start
  const first = miss.findIndex((m) => !m)
  const out: { length: number; at: Vec2 }[] = []
  let run: number[] = []
  for (let k = 1; k <= n; k++) {
    const i = (first + k) % n
    if (miss[i]) run.push(i)
    else {
      // one sample alone is the tolerance at a zone's rim, not a stretch
      if (run.length > 1)
        out.push({ length: run.length * step, at: points[run[Math.floor(run.length / 2)]!]! })
      run = []
    }
  }
  return out
}
