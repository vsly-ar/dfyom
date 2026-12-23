/**
 * The bevel a V-bit leaves along connected edges (DF1122, RE8), one definition for the design's solid
 * (`run-bevels.ts`) and the toolpath (`edge-reach.ts`). A cone never leaves anything steeper than its
 * own side, so through the bevel's upper line, its rim on the face `width` in from the edge, there is
 * one surface it can cut: over a point x it is the highest of z(R) − cot β · |x − R| over the rim's
 * places R. On a level face that is the known bevel; along a straight edge on a slope the plane of
 * gradient √(cot² β − m²), m the edge's climb; round an arc on a slope it is curved.
 *
 * `at` is the height a ring built beside a level edge is moved to: the edge's own on a level face.
 * Doc: docs/modes/edge-chamfers.md#a-bevel-on-a-slope
 *
 * Pure float64, headless.
 */
import type { Element } from './2d/model'
import { EdgeTopIndex } from './edge-top'
import type { Vec2, Vec3 } from './model'

/** The face beside a run, how it climbs in plan view, and the run's line or arc. */
export interface RunFace {
  readonly gradient: Vec2
  readonly element: Element | null
}

/** The bevel in plan view: its width, and cot of half its angle. */
export interface BevelShape {
  readonly width: number
  readonly cot: number
}

/** A face that climbs less than this is level. */
const FLAT = 1e-6
/** Runs meet when their ends are this near (mm). */
const SAME = 0.021
/** A turn below this goes straight on (radians). */
const STRAIGHT = (2 * Math.PI) / 180
/** A rim on an arc smaller than this is none: the bevel ends in the arc's centre (mm). */
const LEAST_RIM = 0.05
/** Places along an arc's rim are first tried this far apart (radians). */
const ARC_STEP = 0.1
/** In the design the cone touches the rim at most this far off (× the bevel's width). */
const NEAR_WIDTHS = 4

const dot = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1]
const into = (t: Vec2): Vec2 => [t[1], -t[0]]
export const climbs = (gradient: Vec2): boolean => Math.hypot(...gradient) > FLAT

/** Whether a V-bit bevels an edge that runs along `t` (the air on its left) in a face that climbs. */
export function bevelReaches(gradient: Vec2, t: Vec2, cot: number): boolean {
  const along = dot(gradient, t)
  const g = Math.sqrt(Math.max(0, cot * cot - along * along))
  return g >= cot / 2 - 1e-9 && g - dot(gradient, into(t)) >= cot / 10
}

/** A straight or round piece of an edge with its ends: place, height, direction. */
interface Piece {
  readonly gradient: Vec2
  readonly a: Vec3
  readonly b: Vec3
  readonly ta: Vec2
  readonly tb: Vec2
  readonly length: number
  readonly arc?: { readonly c: Vec2; readonly r: number; readonly ccw: boolean }
}

interface Corner {
  readonly q: Vec3
  readonly before?: Piece
  readonly after?: Piece
  /** How far it turns to the air (radians): the material goes round it, or points out (< 0). */
  readonly turn: number
  /** The lowest the design's cone comes where the material goes round it. */
  readonly foot?: number
}

/** A piece's rim between its ends: from where to where along the edge it goes (mm). */
interface Rim {
  readonly piece: Piece
  readonly from: number
  readonly to: number
}

/** Where a cone over a place touches a rim: the bevel's height over the place, and how far it is. */
interface Touch {
  readonly z: number
  readonly far: number
}
const NONE: Touch = { z: -Infinity, far: 0 }
/** The most `stretch` asks for (more only for a wide cone): the levels grow with its square. */
const MOST_STRETCH = 2.5
/** Places on each piece where `stretch` looks. */
const STRETCH_STEPS = 12

export class BevelHeights {
  private readonly level: EdgeTopIndex
  private readonly pieces: readonly Piece[]
  private readonly corners: readonly Corner[]
  private readonly rims: readonly Rim[]
  /** Whether a face beside these edges climbs. */
  readonly sloped: boolean

  /**
   * `runs`: connected edges with their `faces`; `radius`: how far from its axis the tool meets the bevel
   * of a piece other than the one beside it (the design's bevel is as wide as the edges need).
   */
  constructor(
    runs: readonly (readonly Vec3[])[],
    faces: readonly RunFace[],
    private readonly shape: BevelShape,
    private readonly radius = NEAR_WIDTHS * shape.width,
  ) {
    this.level = new EdgeTopIndex({ chains: runs })
    this.sloped = faces.some((f) => climbs(f.gradient))
    this.pieces = this.sloped ? runs.flatMap((r, i) => piecesOf(r, faces[i]!)) : []
    this.corners = cornersOf(this.pieces).map((c): Corner => {
      const { q, before, after, turn } = c
      if (turn <= STRAIGHT || before === undefined || after === undefined) return c
      const foot = Math.max(this.foot(before, before.tb, q[2]), this.foot(after, after.ta, q[2]))
      return { ...c, foot }
    })
    this.rims = this.pieces.map((piece): Rim => {
      const [start, end] = [
        this.corners.find((c) => c.after === piece),
        this.corners.find((c) => c.before === piece),
      ]
      // rims meet in a mitre where the material points out; an edge that just ends goes straight on
      const short = (c: Corner | undefined): number =>
        c?.before === undefined || c.after === undefined
          ? -Infinity
          : c.turn < -STRAIGHT && piece.arc === undefined
            ? shape.width * Math.tan(Math.min(-c.turn, 2.6) / 2)
            : 0
      return { piece, from: short(start), to: piece.length - short(end) }
    })
  }

  /** The height beside `p` a ring built beside a level edge is moved to. */
  at(p: Vec2): number {
    const { width: w, cot } = this.shape
    if (!this.sloped) return this.level.at(p) ?? -Infinity
    let near: number | undefined
    let own: Piece | undefined
    for (const x of this.pieces) {
      const d = beside(x, p)
      if (d !== undefined && (near === undefined || Math.abs(d) < Math.abs(near)))
        [near, own] = [d, x]
    }
    let corner: Corner | undefined
    let far = near === undefined ? Infinity : Math.abs(near) - 1e-9
    for (const c of this.corners) {
      const d = Math.hypot(p[0] - c.q[0], p[1] - c.q[1])
      if (d < far) [corner, far] = [c, d]
    }
    if (corner !== undefined) return this.round(corner, p, far)
    return near === undefined ? -Infinity : this.bevel(p, own) + cot * (w - near)
  }

  /**
   * How much wider a cone the bevel takes than on a level face, its axis `offset` into the
   * air (1 to `MOST_STRETCH`): along an edge that climbs it touches the rim uphill, further off, and the stock it has not cut
   * yet stands higher there, which its cutting edge must reach over. Stretches it cannot bevel, where
   * it would be more, are left out.
   */
  stretch(offset: number): number {
    const { width: w, cot } = this.shape
    // no more levels than that takes: two for a cone that is wide enough on a level face
    const cap = Math.max(MOST_STRETCH, (1.3 * this.radius) / (w + offset))
    let most = 1
    for (const x of this.pieces)
      for (let i = 0; i <= STRETCH_STEPS; i++) {
        const { q, t } = placeOn(x, i / STRETCH_STEPS)
        if (!bevelReaches(x.gradient, t, cot)) continue
        const m = into(t)
        const p: Vec2 = [q[0] - m[0] * offset, q[1] - m[1] * offset]
        const { far } = this.touch(p, x)
        most = Math.max(most, far / (w + offset))
        const left = this.radius * cot - (this.stockAround(p) - this.at(p))
        most = Math.max(most, left <= 0 ? cap : (this.radius * cot) / left)
      }
    return Math.min(cap, most)
  }

  /** The highest the stock of the bevels stands under the tool at `p`, before they are cut. */
  private stockAround(p: Vec2): number {
    let top = -Infinity
    for (const x of this.pieces) {
      if (Math.hypot(p[0] - x.a[0], p[1] - x.a[1]) > this.radius + x.length + this.shape.width)
        continue
      const n = Math.max(STRETCH_STEPS, Math.ceil(x.length / 0.5))
      for (let i = 0; i <= n; i++) {
        const { q, t } = placeOn(x, i / n)
        const m = into(t)
        for (const d of [0, this.shape.width]) {
          if (Math.hypot(q[0] + m[0] * d - p[0], q[1] + m[1] * d - p[1]) > this.radius) continue
          const [u, v] = [q[0] + m[0] * d - x.a[0], q[1] + m[1] * d - x.a[1]]
          top = Math.max(top, x.a[2] + x.gradient[0] * u + x.gradient[1] * v)
        }
      }
    }
    return top
  }

  /** The bevel over `p`, beside piece `own` if that is known. */
  bevel(p: Vec2, own?: Piece): number {
    const { cot } = this.shape
    let best = this.touch(p, own).z
    // the design's cone where the material goes round a corner
    for (const { q, foot } of this.corners)
      if (foot !== undefined) {
        const d = Math.hypot(p[0] - q[0], p[1] - q[1])
        if (d < this.radius) best = Math.max(best, foot - cot * d)
      }
    return best
  }

  /** The place of the rims a cone over `p` touches: the bevel's height over `p`, how far it is. */
  private touch(p: Vec2, own: Piece | undefined): Touch {
    let best: Touch = { z: -Infinity, far: 0 }
    for (const r of this.rims) {
      const x = this.fromRim(r, p, r.piece === own ? Infinity : this.radius)
      if (x.z > best.z) best = x
    }
    return best
  }

  /** Beside the end of an edge: straight on, or round a corner that points out. */
  private round({ q, before, after }: Corner, p: Vec2, a: number): number {
    const { width: w, cot } = this.shape
    if (before === undefined || after === undefined) {
      const [x, t] = before === undefined ? [after!, after!.ta] : [before, before.tb]
      const v: Vec2 = [p[0] - q[0], p[1] - q[1]]
      const d = dot(v, into(t))
      const z = q[2] + dot(x.gradient, t) * dot(v, t)
      return this.foot(x, t, z) + this.climb(x, t) * d + cot * (w - d)
    }
    const high = (x: Piece, t: Vec2): number =>
      this.foot(x, t, q[2]) - this.climb(x, t) * a + cot * (w + a)
    const [zx, zy] = [high(before, before.tb), high(after, after.ta)]
    const out: Vec2 = a < 1e-9 ? [0, 0] : [(p[0] - q[0]) / a, (p[1] - q[1]) / a]
    const angle = (t: Vec2) => Math.acos(Math.max(-1, Math.min(1, -dot(out, into(t)))))
    const [ax, ay] = [angle(before.tb), angle(after.ta)]
    const over = ax + ay < 1e-9 ? Math.max(zx, zy) : (zx * ay + zy * ax) / (ax + ay)
    return Math.max(over, this.bevel(p) + cot * (w + a))
  }

  /** The bevel's gradient across an edge along `t`. */
  private climb({ gradient }: Piece, t: Vec2): number {
    const along = dot(gradient, t)
    return Math.sqrt(Math.max(0, this.shape.cot ** 2 - along * along))
  }

  /** The bevel's height over the edge itself, at height `z` along `t`. */
  private foot(x: Piece, t: Vec2, z: number): number {
    return z + (dot(x.gradient, into(t)) - this.climb(x, t)) * this.shape.width
  }

  /** The highest a rim asks for over `p`, from its places within `reach` of it. */
  private fromRim({ piece: x, from, to }: Rim, p: Vec2, reach: number): Touch {
    const { width: w, cot } = this.shape
    if (from > to) return NONE
    if (x.arc === undefined) {
      const [t, m] = [x.ta, into(x.ta)]
      const v: Vec2 = [p[0] - x.a[0], p[1] - x.a[1]]
      const away = w - dot(v, m)
      const along = dot(x.gradient, t)
      const g = this.climb(x, t)
      const ahead = g < 1e-6 ? 0 : (along * Math.abs(away)) / g
      const s = Math.min(to, Math.max(from, dot(v, t) + ahead))
      const far = Math.hypot(s - dot(v, t), away)
      if (toBevel(w - away, far, w) > reach) return NONE
      return { z: x.a[2] + along * s + dot(x.gradient, m) * w - cot * far, far }
    }
    const { c, r, ccw } = x.arc
    const rho = ccw ? r + w : r - w
    if (rho < LEAST_RIM) {
      // no rim of its own: as straight sections
      const d = beside(x, p)
      if (d === undefined) return NONE
      const l = Math.hypot(p[0] - c[0], p[1] - c[1])
      const e: Vec2 = [(p[0] - c[0]) / l, (p[1] - c[1]) / l]
      const t: Vec2 = ccw ? [-e[1], e[0]] : [e[1], -e[0]]
      const z = x.a[2] + dot(x.gradient, [c[0] + r * e[0] - x.a[0], c[1] + r * e[1] - x.a[1]])
      return { z: this.foot(x, t, z) + this.climb(x, t) * d, far: Math.abs(w - d) }
    }
    if (Math.hypot(p[0] - c[0], p[1] - c[1]) - rho > 2 * (reach + w)) return NONE
    const a0 = Math.atan2(x.a[1] - c[1], x.a[0] - c[0])
    const sweep = (x.length / r) * (ccw ? 1 : -1)
    const awayAt = (u: number): number =>
      Math.hypot(
        p[0] - c[0] - rho * Math.cos(a0 + sweep * u),
        p[1] - c[1] - rho * Math.sin(a0 + sweep * u),
      )
    const f = (u: number): number => {
      const a = a0 + sweep * u
      const [px, py] = [c[0] + rho * Math.cos(a), c[1] + rho * Math.sin(a)]
      const z = x.a[2] + dot(x.gradient, [px - x.a[0], py - x.a[1]])
      return z - cot * Math.hypot(p[0] - px, p[1] - py)
    }
    const n = Math.max(2, Math.ceil(Math.abs(sweep) / ARC_STEP))
    let best = 0
    let z = f(0)
    for (let i = 1; i <= n; i++) {
      const now = f(i / n)
      if (now > z) [best, z] = [i, now]
    }
    // a whole circle goes on past its first place (DF1300)
    const whole = Math.abs(sweep) > 2 * Math.PI - ARC_STEP
    let [lo, hi] = [(best - 1) / n, (best + 1) / n]
    if (!whole) [lo, hi] = [Math.max(0, lo), Math.min(1, hi)]
    for (let i = 0; i < 18; i++) {
      const [u, v] = [lo + (hi - lo) * 0.382, lo + (hi - lo) * 0.618]
      if (f(u) > f(v)) hi = v
      else lo = u
    }
    const u = (lo + hi) / 2
    const touch = f(u) > z ? { z: f(u), far: awayAt(u) } : { z, far: awayAt(best / n) }
    const l = Math.hypot(p[0] - c[0], p[1] - c[1])
    return toBevel(ccw ? l - r : r - l, touch.far, w) > reach ? NONE : touch
  }
}

/** Whether two ends of edges are one point. */
const meet = (a: Vec3, b: Vec3): boolean =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= SAME

/** Per run a number, the same for runs that go on into each other. */
export function linesOf(runs: readonly (readonly Vec3[])[]): number[] {
  const line = runs.map((_, i) => i)
  runs.forEach((a, i) =>
    runs.forEach((b, j) => {
      if (!meet(a.at(-1)!, b[0]!)) return
      const [to, from] = [line[i]!, line[j]!]
      line.forEach((x, k) => {
        if (x === from) line[k] = to
      })
    }),
  )
  return line
}

/**
 * How far the cone first meets the bevel from its axis, `d` into the material beside the edge, on its
 * way to the rim `far` off.
 */
const toBevel = (d: number, far: number, width: number): number =>
  d >= 0 ? 0 : (far * -d) / (width - d)

/** The place and direction of a piece at its share `u`. */
function placeOn(x: Piece, u: number): { q: Vec2; t: Vec2 } {
  if (x.arc === undefined)
    return { q: [x.a[0] + x.ta[0] * x.length * u, x.a[1] + x.ta[1] * x.length * u], t: x.ta }
  const { c, r, ccw } = x.arc
  const a = Math.atan2(x.a[1] - c[1], x.a[0] - c[0]) + ((x.length * u) / r) * (ccw ? 1 : -1)
  const e: Vec2 = [Math.cos(a), Math.sin(a)]
  return { q: [c[0] + r * e[0], c[1] + r * e[1]], t: ccw ? [-e[1], e[0]] : [e[1], -e[0]] }
}

/** How far into the material `p` lies square beside a piece; undefined past its ends. */
function beside(x: Piece, p: Vec2): number | undefined {
  if (x.arc === undefined) {
    const v: Vec2 = [p[0] - x.a[0], p[1] - x.a[1]]
    const s = dot(v, x.ta)
    return s < 0 || s > x.length ? undefined : dot(v, into(x.ta))
  }
  const { c, r, ccw } = x.arc
  const l = Math.hypot(p[0] - c[0], p[1] - c[1])
  if (l < 1e-9) return undefined
  const from = Math.atan2(x.a[1] - c[1], x.a[0] - c[0])
  const turned = (Math.atan2(p[1] - c[1], p[0] - c[0]) - from) * (ccw ? 1 : -1)
  const s = r * (turned - 2 * Math.PI * Math.floor(turned / (2 * Math.PI)))
  return s > x.length ? undefined : ccw ? l - r : r - l
}

function cornersOf(pieces: readonly Piece[]): Corner[] {
  return [
    ...pieces.flatMap((after): Corner[] =>
      pieces.some((b) => meet(b.b, after.a)) ? [] : [{ q: after.a, after, turn: 0 }],
    ),
    ...pieces.map((before): Corner => {
      const after = pieces.find((x) => meet(before.b, x.a))
      if (after === undefined) return { q: before.b, before, turn: 0 }
      const [t, u] = [before.tb, after.ta]
      return {
        q: before.b,
        before,
        after,
        turn: Math.atan2(t[0] * u[1] - t[1] * u[0], dot(t, u)),
      }
    }),
  ]
}

function piecesOf(run: readonly Vec3[], { gradient, element }: RunFace): Piece[] {
  const [first, last] = [run[0]!, run.at(-1)!]
  if (element?.kind === 'arc') {
    const c = element.centre
    const r = Math.hypot(first[0] - c[0], first[1] - c[1])
    let length = 0
    for (let i = 0; i + 1 < run.length; i++) {
      const chord = Math.hypot(run[i + 1]![0] - run[i]![0], run[i + 1]![1] - run[i]![1])
      length += 2 * r * Math.asin(Math.min(1, chord / (2 * r)))
    }
    const at = (p: Vec3): Vec2 => {
      const e: Vec2 = [(p[0] - c[0]) / r, (p[1] - c[1]) / r]
      return element.ccw ? [-e[1], e[0]] : [e[1], -e[0]]
    }
    const arc = { c, r, ccw: element.ccw }
    return [{ gradient, a: first, b: last, ta: at(first), tb: at(last), length, arc }]
  }
  const points = element?.kind === 'line' ? [first, last] : run
  return points.slice(1).flatMap((b, i): Piece[] => {
    const a = points[i]!
    const length = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (length < 1e-6) return []
    const t: Vec2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length]
    return [{ gradient, a, b, ta: t, tb: t, length }]
  })
}
