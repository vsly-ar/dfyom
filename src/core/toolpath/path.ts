/**
 * Planar path pieces (lines, exact arcs) and the move builder shared by the generators.
 * Doc: docs/modes/plan-v0.1.md#toolpath-generators-task-210
 *
 * Rings come from `offsetContour` + `contourElements` (exact arcs, no flattening).
 */
import { contourElements, offsetContour, type ContourElement } from '../geometry/contour'
import { insideArcFeed } from '../feeds-speeds/formulas'
import { EPSILON, type AnalyticContour as Contour, type Vec2, type Vec3 } from '../geometry/model'
import type { FeedRole, Move, Pass, PassEngagement, PassKind, RapidRole } from './model'
import { unslowShallowTurns } from './shallow-turns'

/** A planar path piece; an arc runs from `start` by `sweep` (counter-clockwise > 0). */
export type Seg =
  | { readonly kind: 'line'; readonly from: Vec2; readonly to: Vec2 }
  | {
      readonly kind: 'arc'
      readonly center: Vec2
      readonly radius: number
      readonly start: number
      readonly sweep: number
    }

/** A piece with Z running linearly from `z0` to `z1` along it. */
export interface Seg3 {
  readonly seg: Seg
  readonly z0: number
  readonly z1: number
}

export function segLength(s: Seg): number {
  return s.kind === 'line'
    ? Math.hypot(s.to[0] - s.from[0], s.to[1] - s.from[1])
    : s.radius * Math.abs(s.sweep)
}

/** Point at fraction `u` (0..1). */
export function segPoint(s: Seg, u: number): Vec2 {
  if (s.kind === 'line')
    return [s.from[0] + (s.to[0] - s.from[0]) * u, s.from[1] + (s.to[1] - s.from[1]) * u]
  const a = s.start + s.sweep * u
  return [s.center[0] + s.radius * Math.cos(a), s.center[1] + s.radius * Math.sin(a)]
}

/** The part of `s` between fractions `u0` and `u1`. */
export function segSlice(s: Seg, u0: number, u1: number): Seg {
  if (s.kind === 'line') return { kind: 'line', from: segPoint(s, u0), to: segPoint(s, u1) }
  return { ...s, start: s.start + s.sweep * u0, sweep: s.sweep * (u1 - u0) }
}

export function segReverse(s: Seg): Seg {
  return s.kind === 'line'
    ? { kind: 'line', from: s.to, to: s.from }
    : { ...s, start: s.start + s.sweep, sweep: -s.sweep }
}

function elementSeg(e: ContourElement, at: Vec2): Seg {
  return e.kind === 'line'
    ? {
        kind: 'line',
        from: [e.from[0] + at[0], e.from[1] + at[1]],
        to: [e.to[0] + at[0], e.to[1] + at[1]],
      }
    : {
        kind: 'arc',
        center: [e.center[0] + at[0], e.center[1] + at[1]],
        radius: e.radius,
        start: e.start,
        sweep: e.sweep,
      }
}

function elementLength(e: ContourElement): number {
  return e.kind === 'line'
    ? Math.hypot(e.to[0] - e.from[0], e.to[1] - e.from[1])
    : e.radius * e.sweep
}

/**
 * Element index and fraction of arc length `s` on `c` (wraps). Lands on the start of the next
 * element of non-zero length when `s` is exactly at an element end.
 */
export function contourLocate(c: Contour, s: number): { element: number; fraction: number } {
  const els = contourElements(c)
  const lengths = els.map(elementLength)
  const total = lengths.reduce((a, b) => a + b, 0)
  if (total <= EPSILON) return { element: 0, fraction: 0 }
  const u = ((s % total) + total) % total
  let acc = 0
  for (let i = 0; i < els.length; i++) {
    const len = lengths[i]!
    if (len > 0 && u < acc + len - 1e-12) return { element: i, fraction: (u - acc) / len }
    acc += len
  }
  return { element: 0, fraction: 0 }
}

/**
 * The closed ring of `ring` (an offset of the shape `shape`, with the same elements), placed at
 * `at`, starting at the point that corresponds to arc length `s` on the shape: the same element
 * at the same fraction. Counter-clockwise unless `cw`. Zero-length pieces are dropped; a ring
 * collapsed to a point is empty.
 */
export function ringSegs(shape: Contour, ring: Contour, at: Vec2, s: number, cw: boolean): Seg[] {
  const { element, fraction } = contourLocate(shape, s)
  const els = contourElements(ring)
  const out: Seg[] = []
  const push = (seg: Seg) => {
    if (segLength(seg) > EPSILON) out.push(seg)
  }
  const first = elementSeg(els[element]!, at)
  push(segSlice(first, fraction, 1))
  for (let k = 1; k < els.length; k++) push(elementSeg(els[(element + k) % els.length]!, at))
  push(segSlice(first, 0, fraction))
  return cw ? out.reverse().map(segReverse) : out
}

/** `ringSegs` of the shape offset by `offset` (> 0 inward); empty if the offset passes the axis. */
export function offsetRing(
  shape: Contour,
  offset: number,
  at: Vec2,
  s: number,
  cw: boolean,
): Seg[] {
  return offsetContour(shape, offset)
    .map((ring) => ringSegs(shape, ring, at, s, cw))
    .unwrapOr([])
}

/**
 * The first `length` mm along the closed `ring` from its start, going round as often as
 * needed (`walked`), and one full lap from where that ends back to the same point (`lap`).
 */
export function walkRing(ring: readonly Seg[], length: number): { walked: Seg[]; lap: Seg[] } {
  const walked: Seg[] = []
  if (ring.length === 0) return { walked, lap: [] }
  let left = length
  for (;;) {
    for (let i = 0; i < ring.length; i++) {
      const s = ring[i]!
      const len = segLength(s)
      if (left <= len + 1e-9) {
        const u = Math.min(1, left / len)
        const head = u > 1e-12 ? [segSlice(s, 0, u)] : []
        const tail = u < 1 - 1e-12 ? [segSlice(s, u, 1)] : []
        walked.push(...head)
        return { walked, lap: [...tail, ...ring.slice(i + 1), ...ring.slice(0, i), ...head] }
      }
      walked.push(s)
      left -= len
    }
  }
}

export function segsLength(segs: readonly Seg[]): number {
  return segs.reduce((a, s) => a + segLength(s), 0)
}

/** Pieces with Z falling linearly over their total length from `z0` to `z1`. */
export function slope(segs: readonly Seg[], z0: number, z1: number): Seg3[] {
  const total = segsLength(segs)
  let acc = 0
  return segs.map((seg) => {
    const a = acc
    acc += segLength(seg)
    return {
      seg,
      z0: z0 + ((z1 - z0) * a) / total,
      z1: z0 + ((z1 - z0) * acc) / total,
    }
  })
}

export const flat = (segs: readonly Seg[], z: number): Seg3[] =>
  segs.map((seg) => ({ seg, z0: z, z1: z }))

/**
 * DF241 stay-down between levels (docs/modes/plan-v0.3.md#stay-down-between-levels-df241): a
 * ramp from `from` at `top` down to `to` at z along the straight move between them, in one leg
 * at most `tan` steep (no turn on the way down). Undefined when the move is shorter than that
 * leg (Δz / tan) or than `minLength` (a slot too short to ramp in).
 */
export function stayDownRamp(
  from: Vec2,
  to: Vec2,
  top: number,
  z: number,
  tan: number,
  minLength: number,
): Seg3[] | undefined {
  const d = Math.hypot(to[0] - from[0], to[1] - from[1])
  if (!(tan > 0) || !(d > 1e-9)) return undefined
  if (!(d >= Math.max(minLength, (top - z) / tan) - 1e-9)) return undefined
  return [{ seg: { kind: 'line', from, to }, z0: top, z1: z }]
}

/**
 * DF220 A3 (AQ4): the tool and floor of the concave-arc feed rule, for `MoveBuilder`. The plunge
 * rate is the floor (F13, as DF166's helices).
 */
export interface ConcaveArcs {
  /** The tool's cutting diameter D (mm). */
  readonly diameter: number
  /** The lowest feed an arc is slowed to (mm/min): the plunge rate. */
  readonly floor: number
}

/**
 * DF220 A3 (AQ4, F13): the tool-centre feed on `s` when the material lies on the left of the
 * travel (`materialLeft`) or on its right. An arc turning away from the material (its centre on
 * the other side: the material lies outside it, as in a pocket's corner) with a tool-centre
 * radius r < 2R = D runs at `feed · r/(r + R)` (`insideArcFeed` on the wall Ø 2r + D), at least
 * the floor and never above `feed`, so the edge at the wall makes the planned chip. Lines, arcs
 * with the material inside them (convex part corners: the edge runs slower than the centre) and
 * arcs of r ≥ D keep `feed`. Doc: docs/architecture/feeds-speeds.md#concave-arcs-hardening-df220-a3
 */
export function concaveArcFeed(
  s: Seg,
  materialLeft: boolean,
  feed: number,
  arcs: ConcaveArcs,
): number {
  if (s.kind !== 'arc') return feed
  // a counter-clockwise arc turns about a centre on the left of the travel
  const centreLeft = s.sweep > 0
  if (centreLeft === materialLeft || !(s.radius < arcs.diameter)) return feed
  return insideArcFeed(feed, arcs.floor, 2 * s.radius + arcs.diameter, arcs.diameter)
}

const same = (a: Vec3, b: Vec3) =>
  Math.abs(a[0] - b[0]) <= EPSILON &&
  Math.abs(a[1] - b[1]) <= EPSILON &&
  Math.abs(a[2] - b[2]) <= EPSILON

/** GRBL takes an arc that turns less than 5e-7 rad for a full circle (`ARC_ANGULAR_TRAVEL_EPSILON`). */
const LEAST_SWEEP = 1e-6

/**
 * Collects passes of moves and tracks the position, so every move starts where the previous
 * one ended. Arcs are split into pieces of at most 180° (unambiguous for G2/G3 and previews).
 */
export class MoveBuilder {
  private readonly passes: { kind: PassKind; moves: Move[]; limit?: number }[] = []
  private current: Vec3 | undefined
  /** DF700: the feed of each arc of a roughing pass the concave-arc rule slowed, unslowed. */
  private readonly slowed = new Map<Move, number>()

  /** `arcs`: the concave-arc feed rule (DF220 A3) for `seg` calls that name the material side. */
  constructor(private readonly arcs?: ConcaveArcs) {}

  get position(): Vec3 | undefined {
    return this.current
  }

  /** How many moves there are so far. */
  get count(): number {
    return this.passes.reduce((n, p) => n + p.moves.length, 0)
  }

  pass(kind: PassKind): void {
    this.passes.push({ kind, moves: [] })
  }

  private push(m: Move, to: Vec3): void {
    const p = this.passes.at(-1)
    if (p === undefined) throw new Error('MoveBuilder: no pass') // bug
    p.moves.push(m)
    this.current = to
  }

  /** Every move states its role (DF225 R1, docs/modes/plan-v0.1.md#move-roles). */
  rapid(to: Vec3, role: RapidRole): void {
    if (this.current !== undefined && same(this.current, to)) return
    this.push({ kind: 'rapid', to, role }, to)
  }

  line(to: Vec3, feed: number, role: FeedRole): void {
    if (this.current !== undefined && same(this.current, to)) return
    this.push({ kind: 'line', to, feed, role }, to)
  }

  /** DF1359: the tool waits where it stands, at the end of a plunge; under 1 ms: nothing. */
  dwell(seconds: number): void {
    if (this.current === undefined || !(seconds >= 0.001)) return
    this.push({ kind: 'dwell', to: this.current, seconds, role: 'plunge' }, this.current)
  }

  /**
   * Move along `s` (assumed to start at the current XY) with Z from `z0` to `z1`. With the
   * material side (`materialLeft`: on the left of the travel) and the builder's `arcs` rule, an
   * arc with the material outside it feeds at `concaveArcFeed` (DF220 A3); without, at `feed`.
   */
  seg(s: Seg3, feed: number, role: FeedRole, materialLeft?: boolean, engagement?: number): void {
    const { seg, z0, z1 } = s
    const full = feed
    if (materialLeft !== undefined && this.arcs !== undefined)
      feed = concaveArcFeed(seg, materialLeft, feed, this.arcs)
    const kind = this.passes.at(-1)?.kind
    const slowed = feed < full && (kind === 'rough' || kind === 'through')
    // AC6: the engagement measured along the move (adaptive passes), kept on each of its pieces
    const e = engagement === undefined ? {} : { engagement: Math.round(engagement * 10) / 10 }
    // a sliver of an arc is a line, or nothing: with its end on its start it reads as a full circle
    if (seg.kind === 'line' || Math.abs(seg.sweep) <= LEAST_SWEEP) {
      const [x, y] = seg.kind === 'line' ? seg.to : segPoint(seg, 1)
      const to: Vec3 = [x, y, z1]
      if (this.current !== undefined && same(this.current, to)) return
      this.push({ kind: 'line', to, feed, role, ...e }, to)
      return
    }
    const n = Math.max(1, Math.ceil(Math.abs(seg.sweep) / Math.PI - 1e-9))
    for (let k = 1; k <= n; k++) {
      const [x, y] = segPoint(seg, k / n)
      const to: Vec3 = [x, y, z0 + ((z1 - z0) * k) / n]
      const m: Move = {
        kind: 'arc',
        to,
        center: seg.center,
        cw: seg.sweep < 0,
        feed,
        role,
        ...e,
      }
      if (slowed) this.slowed.set(m, full)
      this.push(m, to)
    }
  }

  /**
   * AC6: the current pass's engagement limit (degrees); the built pass then carries its
   * `engagement` summary over the moves that recorded one. The largest limit given wins.
   */
  engagementLimit(deg: number): void {
    const p = this.passes.at(-1)
    if (p !== undefined) p.limit = Math.max(p.limit ?? 0, deg)
  }

  drill(m: Extract<Move, { kind: 'drill' }>): void {
    this.push(m, [m.at[0], m.at[1], m.retract])
  }

  /** Passes with at least one move; the roughing arcs at shallow turns at the full feed (DF700). */
  build(): Pass[] {
    return this.passes
      .filter((p) => p.moves.length > 0)
      .map(({ kind, moves: made, limit }) => {
        const moves =
          this.arcs === undefined ? made : unslowShallowTurns(made, this.slowed, this.arcs.diameter)
        const engagement = limit === undefined ? undefined : passEngagement(moves, limit)
        return engagement === undefined ? { kind, moves } : { kind, moves, engagement }
      })
  }
}

/**
 * AC6: a pass's engagement summary: the limit, and the largest and 95th-percentile (by length in
 * XY) engagement over its moves that recorded one (rounded to 0.1°); undefined when none did.
 * Doc: docs/plans/proposal-adaptive-clearing.md#ac6-implementation-notes
 */
export function passEngagement(moves: readonly Move[], limit: number): PassEngagement | undefined {
  const rows: { deg: number; len: number }[] = []
  let at: Vec3 | undefined
  for (const m of moves) {
    const from = at
    at = m.kind === 'drill' ? [m.at[0], m.at[1], m.retract] : m.to
    if (m.kind !== 'line' && m.kind !== 'arc') continue
    if (m.engagement === undefined || from === undefined) continue
    rows.push({ deg: m.engagement, len: moveLengthXY(from, m) })
  }
  if (rows.length === 0) return undefined
  rows.sort((a, b) => a.deg - b.deg)
  const total = rows.reduce((a, r) => a + r.len, 0)
  let p95 = rows.at(-1)!.deg
  let run = 0
  for (const r of rows) {
    run += r.len
    if (run >= 0.95 * total - 1e-12) {
      p95 = r.deg
      break
    }
  }
  const r1 = (v: number) => Math.round(v * 10) / 10
  return { limit: r1(limit), max: r1(rows.at(-1)!.deg), p95: r1(p95) }
}

/** A line's or arc's length in XY from `from` (arcs at most 180°, as the builder splits them). */
function moveLengthXY(from: Vec3, m: Extract<Move, { kind: 'line' | 'arc' }>): number {
  const chord = Math.hypot(m.to[0] - from[0], m.to[1] - from[1])
  if (m.kind === 'line') return chord
  const r = Math.hypot(from[0] - m.center[0], from[1] - m.center[1])
  if (!(r > 0)) return chord
  const a0 = Math.atan2(from[1] - m.center[1], from[0] - m.center[0])
  const a1 = Math.atan2(m.to[1] - m.center[1], m.to[0] - m.center[0])
  let sweep = m.cw ? a0 - a1 : a1 - a0
  while (sweep < 0) sweep += 2 * Math.PI
  return r * sweep
}
