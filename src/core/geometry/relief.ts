/**
 * Corner reliefs: the circle (dogbone, T-bone) cut past a sharp inside corner so a square mate
 * goes in. `relieveShape` adds them to a pocket's or inside profile's outline, or takes them from
 * an outside profile's part; everything that reads the operation's shape (solids, checks,
 * toolpaths) then sees them, with no code of its own.
 * Doc: docs/modes/corner-reliefs.md#geometry. Pure; the 2D port only where reliefs meet each
 * other or another wall.
 */
import { Ok, type AppResult } from '../../shared/result'
import { BoxGrid, growBox } from './2d/box-grid'
import { quarterPoints, tBoneCentre } from './2d/circle'
import { intersect } from './2d/crossings'
import { closestOnChains, elementPointAt } from './2d/measure'
import {
  arc,
  arcRadius,
  arcSweep,
  chainBounds,
  elementLength,
  line,
  regionLoops,
  signedArea,
  type ArcElement,
  type Element,
  type Loop,
  type Region,
} from './2d/model'
import type { Region2dPort } from './2d/port'
import type { OperationGeometry, Shape, Vec2 } from './model'
import { profileChain, shapeOutline } from './outline'
import { CORNER_MIN_TURN } from './shape-measure'
import { pushAll } from '../../shared/long-arrays'

/** The kinds of corner relief. */
export const RELIEF_KINDS = ['dogbone', 'tbone'] as const
export type ReliefKind = (typeof RELIEF_KINDS)[number]

/**
 * The wall a T-bone's notch runs along: the longer or shorter of the corner's two, or `a`, the
 * one that arrives at the corner along the outline, or `b`, the one that leaves it.
 */
export const RELIEF_WALLS = ['longer', 'shorter', 'a', 'b'] as const
export type ReliefWall = (typeof RELIEF_WALLS)[number]

/**
 * Corners narrower than this (rad, 30°) get no relief: the cutter only reaches the relief through
 * a slot along the bisector, which grows without limit as the corner closes.
 */
export const RELIEF_MIN_ANGLE = Math.PI / 6

/**
 * The relief is at least this much larger than the cutter (mm): with none at all the cutter's
 * centre has only a point to go to, which offsets lose.
 */
export const RELIEF_MIN_CLEARANCE = 0.01

/** How far a relief is grown where it meets another and the 2D library joins them (mm). */
const JOIN_GROWTH = 1e-3

/** A sharp inside corner of the cut, in the shape's frame. */
export interface SharpCorner {
  /** The index, over the outline's loops, of the wall that starts at the corner. */
  readonly index: number
  readonly at: Vec2
  /** The air's angle between the two walls (rad). */
  readonly angle: number
  /** The length of the wall that arrives (`a`) and of the one that leaves (`b`). */
  readonly walls: readonly [number, number]
  /** The walls' unit directions at the corner: arriving along `a`, leaving along `b`. */
  readonly along: readonly [Vec2, Vec2]
}

/** One corner's relief: the cutter's path from the corner's rounding into it. */
export interface CornerRelief {
  readonly index: number
  /** The corner. */
  readonly at: Vec2
  /** The relief circle's centre. */
  readonly centre: Vec2
  /**
   * Only where the circle alone is out of the cutter's reach (a corner under 90°, a curved wall):
   * the cutter's place in the corner, from where it cuts a slot to `centre`.
   */
  readonly from?: Vec2
  /** T-bone: the wall its notch runs along. */
  readonly wall?: 'a' | 'b'
}

/** What a relieved pocket or profile keeps beside its relieved `shape`. */
export interface ReliefGeometry {
  readonly kind: ReliefKind
  /** The outline without reliefs (fit, corner checks, tabs, chamfers). */
  readonly bare: Shape
  /** The radius of the operation's cutter; absent without a tool (then nothing is relieved). */
  readonly toolRadius?: number
  /** The reliefs' radius. */
  readonly radius?: number
  readonly corners: readonly CornerRelief[]
  /** Reliefs left out: together they would cut an outside profile's part in two. */
  readonly unjoined?: readonly CornerRelief[]
  /** The picked corners; absent: every one. */
  readonly picked?: readonly number[]
  /** Picked corners the outline no longer has as a sharp inside corner. */
  readonly missing?: readonly number[]
}

/** How an operation's corners are relieved (mm). */
export interface ReliefOptions {
  readonly kind: ReliefKind
  /** Corner indices; absent: every sharp inside corner. */
  readonly corners?: readonly number[]
  /** The T-bones' wall, and single corners' own. */
  readonly wall: ReliefWall
  readonly walls?: ReadonlyMap<number, ReliefWall>
  readonly clearance: number
  readonly toolRadius?: number
}

/** +1: the air lies in the loops (a pocket, an inside profile); −1: outside (an outside profile). */
export type ReliefSense = 1 | -1

export const reliefSense = (
  op: { readonly kind: 'pocket' } | { readonly kind: 'profile'; readonly side: string },
): ReliefSense | undefined =>
  op.kind === 'pocket' || op.side === 'inside' ? 1 : op.side === 'outside' ? -1 : undefined

const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]]
const add = (a: Vec2, b: Vec2, k = 1): Vec2 => [a[0] + b[0] * k, a[1] + b[1] * k]
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1])

interface CornerAt extends SharpCorner {
  readonly loop: number
  /** The leaving wall's index in its loop. */
  readonly element: number
  /** The bisector into the air (unit). */
  readonly bisector: Vec2
}

function cornersOf(loops: readonly Loop[], sense: ReliefSense): CornerAt[] {
  const out: CornerAt[] = []
  let index = 0
  loops.forEach((l, loop) => {
    const n = l.elements.length
    // an island's corners are never relieved: the relief would cut the island
    const island = signedArea(l) < 0
    l.elements.forEach((b, element) => {
      const at = index++
      if (n < 2 || island) return
      const a = l.elements[(element - 1 + n) % n]!
      const tin = elementPointAt(a, 1).tangent
      const tout = elementPointAt(b, 0).tangent
      const turn = Math.atan2(
        tin[0] * tout[1] - tin[1] * tout[0],
        tin[0] * tout[0] + tin[1] * tout[1],
      )
      const angle = Math.PI - Math.abs(turn)
      if (sense * turn <= CORNER_MIN_TURN || angle < RELIEF_MIN_ANGLE) return
      const d = sub(tout, tin)
      const len = Math.hypot(d[0], d[1])
      out.push({
        index: at,
        at: b.a,
        angle,
        walls: [elementLength(a), elementLength(b)],
        loop,
        element,
        along: [tin, tout],
        bisector: [d[0] / len, d[1] / len],
      })
    })
  })
  return out
}

/** The loops of `shape` in its own frame (about its centre), as corner indices count them. */
export function reliefLoops(shape: Shape, kind: 'pocket' | 'profile'): readonly Loop[] {
  const o = shapeOutline({ ...shape, center: [0, 0] })
  if (o.kind === 'path') return []
  const loops = regionLoops(o.region)
  return kind === 'profile' ? loops.slice(0, 1) : loops
}

/** The sharp inside corners of a cut's outline that a relief can take, about the shape's centre. */
export const sharpCorners = (loops: readonly Loop[], sense: ReliefSense): SharpCorner[] =>
  cornersOf(loops, sense)

/** Walls whose lengths differ by less (mm) are equally long: `a` is then both. */
export const LENGTH_TIE = 1e-4

/** The wall a T-bone's notch at `c` runs along. */
export function wallOf(c: SharpCorner, wall: ReliefWall): 'a' | 'b' {
  if (wall === 'a' || wall === 'b') return wall
  const longer = c.walls[1] > c.walls[0] + LENGTH_TIE ? 'b' : 'a'
  if (wall === 'longer') return longer
  return longer === 'a' ? (Math.abs(c.walls[0] - c.walls[1]) <= LENGTH_TIE ? 'a' : 'b') : 'a'
}

/** The point of wall `e` at straight distance `r` from its corner end (its start, or its end). */
function alongWall(e: Element, atStart: boolean, corner: Vec2, t: Vec2, r: number): Vec2 {
  if (e.kind === 'line') return tBoneCentre(corner, t, r)
  const rho = arcRadius(e)
  const turn = 2 * Math.asin(Math.min(1, r / (2 * rho))) * (e.ccw === atStart ? 1 : -1)
  const [x, y] = sub(corner, e.centre)
  const [c, s] = [Math.cos(turn), Math.sin(turn)]
  return [e.centre[0] + x * c - y * s, e.centre[1] + x * s + y * c]
}

const FAR = 1e4

/** Wall `e`'s carrier moved `r` into the air. */
function offsetCarrier(e: Element, sense: ReliefSense, r: number): Element | undefined {
  if (e.kind === 'line') {
    const len = elementLength(e)
    const t: Vec2 = [(e.b[0] - e.a[0]) / len, (e.b[1] - e.a[1]) / len]
    const p = add(e.a, [-t[1] * sense, t[0] * sense], r)
    return line(add(p, t, -FAR), add(p, t, FAR))
  }
  const rho = arcRadius(e) + (e.ccw === (sense === 1) ? -r : r)
  if (!(rho > 0)) return undefined
  const a: Vec2 = [e.centre[0] + rho, e.centre[1]]
  return arc(a, a, e.centre, true)
}

/** Where a cutter of radius `r` stands in the corner, touching both walls. */
function cornerPosition(
  c: CornerAt,
  a: Element,
  b: Element,
  sense: ReliefSense,
  r: number,
): Vec2 | undefined {
  const [x, y] = [offsetCarrier(a, sense, r), offsetCarrier(b, sense, r)]
  if (x === undefined || y === undefined) return undefined
  const hits = intersect(x, y)
  if (hits === 'overlap') return undefined
  return hits
    .map((h) => h.p)
    .reduce<Vec2 | undefined>(
      (m, p) => (m === undefined || dist(p, c.at) < dist(m, c.at) ? p : m),
      undefined,
    )
}

const RIGHT_ANGLE = Math.PI / 2 - 1e-9

function reliefOf(
  c: CornerAt,
  loops: readonly Loop[],
  sense: ReliefSense,
  r: number,
  opts: ReliefOptions,
): CornerRelief {
  const els = loops[c.loop]!.elements
  const a = els[(c.element - 1 + els.length) % els.length]!
  const b = els[c.element]!
  const wall = opts.kind === 'tbone' ? wallOf(c, opts.walls?.get(c.index) ?? opts.wall) : undefined
  const centre =
    wall === undefined
      ? add(c.at, c.bisector, r)
      : wall === 'a'
        ? alongWall(a, false, c.at, [-c.along[0][0], -c.along[0][1]], r)
        : alongWall(b, true, c.at, c.along[1], r)
  const straight = a.kind === 'line' && b.kind === 'line'
  const from = straight && c.angle >= RIGHT_ANGLE ? undefined : cornerPosition(c, a, b, sense, r)
  return {
    index: c.index,
    at: c.at,
    centre,
    ...(from === undefined || dist(from, centre) < 1e-6 ? {} : { from }),
    ...(wall === undefined ? {} : { wall }),
  }
}

/** The area a relief's cutter sweeps, as a counter-clockwise loop: a circle, or a slot's outline. */
export function reliefLoop(c: CornerRelief, r: number): Loop {
  if (c.from === undefined) {
    const p = quarterPoints(c.centre, r)
    return { elements: p.map((q, k) => arc(q, p[(k + 1) % 4]!, c.centre, true)) }
  }
  const len = dist(c.from, c.centre)
  const t: Vec2 = [(c.from[0] - c.centre[0]) / len, (c.from[1] - c.centre[1]) / len]
  const n: Vec2 = [-t[1], t[0]]
  const half = (at: Vec2, dir: Vec2, side: Vec2): Element[] => {
    const [p, q, s] = [add(at, side, r), add(at, dir, r), add(at, side, -r)]
    return [arc(p, q, at, true), arc(q, s, at, true)]
  }
  const back: Vec2 = [-t[0], -t[1]]
  const far: Vec2 = [-n[0], -n[1]]
  return {
    elements: [
      ...half(c.centre, back, n),
      line(add(c.centre, n, -r), add(c.from, n, -r)),
      ...half(c.from, t, far),
      line(add(c.from, n, r), add(c.centre, n, r)),
    ],
  }
}

/** How far `p` lies outside the relief (negative: inside it). */
export function outsideRelief(c: CornerRelief, r: number, p: Vec2): number {
  if (c.from === undefined) return dist(p, c.centre) - r
  const d = sub(c.from, c.centre)
  const q = sub(p, c.centre)
  const t = Math.min(1, Math.max(0, (q[0] * d[0] + q[1] * d[1]) / (d[0] * d[0] + d[1] * d[1])))
  return dist(p, add(c.centre, d, t)) - r
}

/** How far along arc `e` (0–1) its point `p` lies. */
const onArc = (e: ArcElement, p: Vec2): number =>
  dist(e.a, p) < 1e-9 ? 0 : Math.abs(arcSweep({ ...e, b: p })) / Math.abs(arcSweep(e))

const EPS = 1e-6
/** Pieces shorter than this (mm) are left out of a relieved outline. */
const MIN_PIECE = 1e-3

/**
 * Where wall `e` leaves the relief, as its parameter from the corner's end (0 at the corner);
 * undefined when the wall ends inside the relief or meets it twice (the 2D library joins them).
 */
function leaves(e: Element, atStart: boolean, c: CornerRelief, r: number): number | undefined {
  const at = (t: number) => elementPointAt(e, atStart ? t : 1 - t).point
  if (outsideRelief(c, r, at(1)) < EPS) return undefined
  const ts = new Set<number>([0, 1])
  for (const k of reliefLoop(c, r).elements) {
    const hits = intersect(e, k)
    if (hits === 'overlap') return undefined
    for (const h of hits) ts.add(atStart ? h.s : 1 - h.s)
  }
  const sorted = [...ts].sort((x, y) => x - y)
  let end = 0
  for (let i = 1; i < sorted.length; i++) {
    if (outsideRelief(c, r, at((sorted[i - 1]! + sorted[i]!) / 2)) > -EPS * 0.01) continue
    if (end !== sorted[i - 1]! && sorted[i - 1]! - end > EPS) return undefined
    end = sorted[i]!
  }
  return end
}

/** `e` from parameter `s` to `t`. */
function trimmed(e: Element, s: number, t: number): Element {
  const a = s <= 0 ? e.a : elementPointAt(e, s).point
  const b = t >= 1 ? e.b : elementPointAt(e, t).point
  return e.kind === 'line' ? line(a, b) : arc(a, b, e.centre, e.ccw)
}

/** The relief's boundary in the material, from where the outline enters it to where it leaves. */
function detour(c: CornerRelief, r: number, from: Vec2, to: Vec2, sense: ReliefSense): Element[] {
  const angleAt = (p: Vec2) => Math.atan2(p[1] - c.centre[1], p[0] - c.centre[0])
  if (c.from === undefined) {
    // equal arcs of at most a quarter turn or so
    const TAU = 2 * Math.PI
    const a0 = angleAt(from)
    const sweep = ((((angleAt(to) - a0) * sense) % TAU) + TAU) % TAU
    const n = Math.max(1, Math.ceil(sweep / (Math.PI / 2 + 1e-3)))
    const pts = Array.from({ length: n + 1 }, (_, k): Vec2 => {
      if (k === 0) return from
      if (k === n) return to
      const t = a0 + (sense * sweep * k) / n
      return [c.centre[0] + r * Math.cos(t), c.centre[1] + r * Math.sin(t)]
    })
    return pts.slice(1).map((p, k) => arc(pts[k]!, p, c.centre, sense === 1))
  }
  const ccw = reliefLoop(c, r).elements
  const els =
    sense === 1
      ? ccw
      : [...ccw]
          .reverse()
          .map((e) => (e.kind === 'line' ? line(e.b, e.a) : arc(e.b, e.a, e.centre, !e.ccw)))
  const place = (p: Vec2): { k: number; t: number } => {
    const near = closestOnChains([{ elements: els }], p)!
    const e = els[near.element]!
    const t = e.kind === 'line' ? dist(e.a, p) / elementLength(e) : onArc(e, p)
    return { k: near.element, t: Math.min(1, Math.max(0, t)) }
  }
  const [s, e] = [place(from), place(to)]
  const out: Element[] = []
  for (let k = s.k, i = 0; i <= els.length; i++, k = (k + 1) % els.length) {
    const last = k === e.k && (i > 0 || e.t >= s.t)
    out.push(trimmed(els[k]!, i === 0 ? s.t : 0, last ? e.t : 1))
    if (last) break
  }
  // the ends exactly where the walls are cut
  const first = out[0]!
  out[0] = first.kind === 'line' ? line(from, first.b) : { ...first, a: from }
  const end = out[out.length - 1]!
  out[out.length - 1] = end.kind === 'line' ? line(end.a, to) : { ...end, b: to }
  return out
}

/** `elements` without pieces too short to cut, their neighbours joined. */
function withoutSlivers(elements: readonly Element[]): Element[] {
  const out: Element[] = []
  for (const e of elements) {
    if (dist(e.a, e.b) < MIN_PIECE && elementLength(e) < MIN_PIECE) continue
    const prev = out[out.length - 1]
    out.push(prev !== undefined && dist(prev.b, e.a) > 0 ? { ...e, a: prev.b } : e)
  }
  const [first, last] = [out[0], out[out.length - 1]]
  if (first !== undefined && last !== undefined && dist(last.b, first.a) > 0)
    out[out.length - 1] = { ...last, b: first.a }
  return out
}

/**
 * The loops with every relief's boundary in place of its corner, each still starting on its first
 * wall; undefined when a relief reaches another or a wall that is not its corner's.
 */
function spliced(
  loops: readonly Loop[],
  corners: readonly CornerAt[],
  reliefs: readonly CornerRelief[],
  r: number,
  sense: ReliefSense,
): Loop[] | undefined {
  const cut = new Map<string, { relief: CornerRelief; enters: number; leaves: number }>()
  for (const [i, c] of corners.entries()) {
    const els = loops[c.loop]!.elements
    const relief = reliefs[i]!
    const a = leaves(els[(c.element - 1 + els.length) % els.length]!, false, relief, r)
    const b = leaves(els[c.element]!, true, relief, r)
    if (a === undefined || b === undefined) return undefined
    cut.set(`${c.loop}.${c.element}`, { relief, enters: a, leaves: b })
  }
  const added: { of: ReadonlySet<Element>; e: Element }[] = []
  const kept: Element[] = []
  const out: Loop[] = []
  for (const [li, l] of loops.entries()) {
    const n = l.elements.length
    const walls: Element[] = []
    const detours: Element[][] = []
    for (let k = 0; k < n; k++) {
      const e = l.elements[k]!
      const s = cut.get(`${li}.${k}`)?.leaves ?? 0
      const t = 1 - (cut.get(`${li}.${(k + 1) % n}`)?.enters ?? 0)
      if ((t - s) * elementLength(e) < MIN_PIECE) return undefined
      walls.push(s === 0 && t === 1 ? e : trimmed(e, s, t))
    }
    for (let k = 0; k < n; k++) {
      const c = cut.get(`${li}.${(k + 1) % n}`)
      detours.push(
        c === undefined ? [] : detour(c.relief, r, walls[k]!.b, walls[(k + 1) % n]!.a, sense),
      )
    }
    for (let k = 0; k < n; k++) {
      const of = new Set([walls[k]!, walls[(k + 1) % n]!, ...detours[k]!])
      for (const e of detours[k]!) added.push({ of, e })
    }
    out.push({ elements: withoutSlivers(walls.flatMap((w, k) => [w, ...detours[k]!])) })
    pushAll(kept, walls)
  }
  // a relief that reaches anything but its own two walls
  const all = new BoxGrid<Element>(4 * r)
  for (const e of [...kept, ...added.map((x) => x.e)]) all.add(chainBounds([e])!, e)
  for (const x of added) {
    for (const y of all.near(growBox(chainBounds([x.e])!, EPS))) {
      if (x.of.has(y)) continue
      const hits = intersect(x.e, y)
      if (hits === 'overlap' || hits.length > 0) return undefined
    }
  }
  return out
}

/**
 * `bare` with its corners relieved, and what was relieved. The outline comes back as a region
 * (its walls still in order) unless nothing is relieved. Where reliefs meet each other or another
 * wall the 2D library joins them; an outside profile whose part that would cut in two, or a
 * profile left without one loop, keeps its corners (`dfm.reliefBreaks` says why).
 */
export function relieveShape(
  bare: Shape,
  op: 'pocket' | 'profile',
  sense: ReliefSense,
  opts: ReliefOptions,
  port: () => AppResult<Region2dPort>,
): AppResult<{ readonly shape: Shape; readonly relief: ReliefGeometry }> {
  const loops = reliefLoops(bare, op)
  const sharp = cornersOf(loops, sense)
  const known = new Set(sharp.map((c) => c.index))
  const missing = (opts.corners ?? []).filter((i) => !known.has(i))
  const base = {
    kind: opts.kind,
    bare,
    ...(opts.corners === undefined ? {} : { picked: opts.corners }),
    ...(missing.length === 0 ? {} : { missing }),
  }
  if (opts.toolRadius === undefined) return Ok({ shape: bare, relief: { ...base, corners: [] } })
  const r = opts.toolRadius + Math.max(opts.clearance, RELIEF_MIN_CLEARANCE)
  const chosen = sharp.filter((c) => opts.corners?.includes(c.index) ?? true)
  const corners = chosen.map((c) => reliefOf(c, loops, sense, r, opts))
  const relief: ReliefGeometry = { ...base, toolRadius: opts.toolRadius, radius: r, corners }
  if (corners.length === 0) return Ok({ shape: bare, relief })
  const shaped = (region: Region) => ({
    shape: { center: bare.center, contour: { kind: 'region' as const, region } },
    relief,
  })
  const direct = spliced(loops, chosen, corners, r, sense)
  if (direct !== undefined) return Ok(shaped(likePieces(loops, direct, bare, op)))
  const p = port()
  if (p.isErr()) return p
  const lib = p.unwrap()
  const grown = r + JOIN_GROWTH
  return lib.normalise(corners.map((c) => reliefLoop(c, grown))).andThen((cuts) => {
    const region = likePieces(loops, loops, bare, op)
    return (sense === 1 ? lib.union(region, cuts) : lib.difference(region, cuts)).map((joined) =>
      op === 'profile' && (joined.pieces.length !== 1 || joined.pieces[0]!.holes.length > 0)
        ? { shape: bare, relief: { ...relief, corners: [], unjoined: corners } }
        : shaped(joined),
    )
  })
}

/** `to`, loop by loop, as the region `from` was (its pieces and holes). */
function likePieces(
  from: readonly Loop[],
  to: readonly Loop[],
  bare: Shape,
  op: 'pocket' | 'profile',
): Region {
  if (op === 'profile') return { pieces: [{ outer: to[0]!, holes: [] }] }
  const o = shapeOutline({ ...bare, center: [0, 0] })
  const region = o.kind === 'region' ? o.region : { pieces: [] }
  let k = 0
  const next = () => to[k++]!
  return from.length === 0
    ? { pieces: [] }
    : { pieces: region.pieces.map((p) => ({ outer: next(), holes: p.holes.map(next) })) }
}

/** An operation's sharp inside corners in its face frame, relieved or not. */
export function insideCorners(op: Relieved): SharpCorner[] {
  const sense = reliefSense(op)
  if (sense === undefined) return []
  const { shape } = withoutReliefs(op)
  return sharpCorners(reliefLoops(shape, op.kind), sense).map((c) => ({
    ...c,
    at: add(c.at, shape.center),
  }))
}

/**
 * The relief corner `index` of a relieved operation has, or would have (a T-bone on `wall`), in its
 * face frame: for the markers shown while picking. `toolRadius`: while no cutter gives the radius.
 */
export function reliefAt(
  op: Relieved,
  index: number,
  wall: 'a' | 'b' | undefined,
  toolRadius: number,
): { readonly relief: CornerRelief; readonly radius: number } | undefined {
  const sense = reliefSense(op)
  if (op.relief === undefined || sense === undefined) return undefined
  const { bare, kind } = op.relief
  const loops = reliefLoops(bare, op.kind)
  const corner = cornersOf(loops, sense).find((c) => c.index === index)
  if (corner === undefined) return undefined
  const radius = op.relief.radius ?? toolRadius
  const r = reliefOf(corner, loops, sense, radius, { kind, wall: wall ?? 'longer', clearance: 0 })
  const relief: CornerRelief = {
    ...r,
    at: add(r.at, bare.center),
    centre: add(r.centre, bare.center),
    ...(r.from === undefined ? {} : { from: add(r.from, bare.center) }),
  }
  return { relief, radius }
}

/** The corners (about the shape's centre) that take a relief whatever the cutter. */
export function reliefTakes(op: Relieved): Vec2[] {
  const sense = reliefSense(op)
  if (op.relief === undefined || sense === undefined) return []
  const { bare, picked } = op.relief
  return sharpCorners(reliefLoops(bare, op.kind), sense)
    .filter((c) => picked?.includes(c.index) ?? true)
    .map((c) => c.at)
}

type Relieved = Extract<OperationGeometry, { kind: 'pocket' | 'profile' }>

/** `op` as it is without its corner reliefs (itself when it has none). */
export function withoutReliefs<O extends Relieved>(op: O): O {
  if (op.relief === undefined) return op
  const known = bares.get(op)
  if (known !== undefined) return known as O
  const { relief, ...rest } = op
  const bare = { ...rest, shape: relief.bare } as unknown as O
  bares.set(op, bare)
  return bare
}

const bares = new WeakMap<Relieved, Relieved>()

/** How far (mm) a profile's reliefs reach into the part from its outline without them. */
export function reliefDepth(op: Extract<OperationGeometry, { kind: 'profile' }>): number {
  if (op.relief === undefined || op.relief.corners.length === 0) return 0
  const bare = profileChain(withoutReliefs(op)).chain
  const steps = 16
  let depth = 0
  for (const e of profileChain(op).chain.elements)
    for (let i = 0; i < steps; i++)
      depth = Math.max(
        depth,
        closestOnChains([bare], elementPointAt(e, i / steps).point)?.distance ?? 0,
      )
  // between two samples an arc goes on by less than a sixteenth of itself
  return depth === 0 ? 0 : depth * 1.05
}

/**
 * Distances along a profile's outline without its reliefs as distances along the relieved one
 * (tabs are placed on the first, cut on the second): a point of a wall keeps its place, one in a
 * relieved corner goes to the nearest point of the relief.
 */
export function ontoRelieved(
  op: Extract<OperationGeometry, { kind: 'profile' }>,
  distances: readonly number[],
): number[] {
  const from = profileChain(withoutReliefs(op)).chain
  const to = profileChain(op).chain
  const starts: number[] = []
  let s = 0
  for (const e of to.elements) {
    starts.push(s)
    s += elementLength(e)
  }
  const total = from.elements.reduce((n, e) => n + elementLength(e), 0)
  return distances.map((d) => {
    let left = ((d % total) + total) % total
    const e = from.elements.find((x, i) => {
      const len = elementLength(x)
      if (left <= len || i === from.elements.length - 1) return true
      left -= len
      return false
    })!
    const near = closestOnChains([to], elementPointAt(e, left / elementLength(e)).point)!
    const on = to.elements[near.element]!
    const part =
      on.kind === 'line' ? dist(on.a, near.point) : onArc(on, near.point) * elementLength(on)
    return starts[near.element]! + Math.min(part, elementLength(on))
  })
}
