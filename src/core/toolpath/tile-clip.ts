/**
 * Tiling (alignment phase 3, T2–T3): a plan operation's toolpath clipped to the region its tile
 * owns, in the tile's WCS. Clearing (facings, pockets) runs a seam past each boundary, paths
 * (profiles, Lines, edge chamfers) a lead, point work (holes, hole chamfers) goes whole to the
 * tile holding its centre; nothing is cut past the tile's reach (window ± margin). A feed move cut
 * by the range is re-entered by ramp and retrace along the path, never by a plunge at depth.
 * Doc: docs/modes/tiling.md#ownership-and-clipping, docs/modes/tiling.md#re-entry-ramp-and-retrace
 *
 * Works on the tool centre; pure, plain numbers (mm). Headless.
 */
import { z } from 'zod'
import type { ArcMove, AxisRates, Move, Pass, RapidMove, Toolpath, Vec2, Vec3 } from './model'
import type { PlannerSettings } from './motion-time'
import { arcBounds } from './span'
import { toolpathStats } from './stats'

/** The clip of one tile, in its WCS (mm). `from`/`to` absent: the stock's end tile. */
export interface TileClip {
  /** 0 = X, 1 = Y. */
  readonly axis: 0 | 1
  /** The owned range on the axis. */
  readonly from?: number
  readonly to?: number
  /** The reach (window ± margin): nothing is cut outside it. */
  readonly reachFrom: number
  readonly reachTo: number
  readonly seam: number
  readonly lead: number
  /**
   * DF224: an operation after another one of the setup. Past the later boundary (`to`) the tile
   * still has the material the setup started with (its clearing stopped at the seam), not what the
   * operation was planned over: its path runs only a seam past it (the lead is left to the next
   * tile), and a hole or ring that crosses a boundary past the seam goes to the later tile.
   * Doc: docs/modes/tiling.md#material-past-the-boundary-df224
   */
  readonly deferred?: boolean
}

export const TileClipSchema = z
  .strictObject({
    axis: z.union([z.literal(0), z.literal(1)]),
    from: z.number().exactOptional(),
    to: z.number().exactOptional(),
    reachFrom: z.number(),
    reachTo: z.number(),
    seam: z.number().min(0),
    lead: z.number().min(0),
    deferred: z.boolean().exactOptional(),
  })
  .readonly()

/** `spots` (DF1359): point work of many plunges in one pass, each spot whole. */
export type ClipMode = 'clear' | 'path' | 'point' | 'spots'

/** How a generator kind is clipped (docs/modes/tiling.md#ownership-and-clipping). */
export function clipModeOf(kind: string): ClipMode {
  switch (kind) {
    case 'facing':
    case 'pocket':
    case 'regionPocket':
      return 'clear'
    case 'drilling':
    case 'chamfer':
    case 'mark':
      return 'point'
    default:
      return 'path'
  }
}

const EPS = 1e-9
/** Ramp angle of a re-entry (deg) and its length limits (mm). */
const RAMP_DEG = 10
const RAMP_MIN = 1
const RAMP_MAX = 60
/** Above the level before, where a re-entry's ramp starts (mm). */
const RAMP_ABOVE = 0.5
/** Most legs of a zig-zag ramp along a short head. */
const MAX_RAMP_LEGS = 64

/**
 * The range a mode cuts in (tool centre), `[lo, hi]`. `radius`: the tool's, for a deferred path
 * (DF224): it stops a radius short of the seam past the later boundary, so its side stays off the
 * wall the clearing left there (at least half the lead before the boundary).
 */
export function clipRange(clip: TileClip, mode: ClipMode, radius = 0): [number, number] {
  const grow = mode === 'clear' ? clip.seam : mode === 'path' ? clip.lead : 0
  const later =
    mode === 'path' && clip.deferred === true ? Math.max(clip.seam - radius, -clip.lead / 2) : grow
  const lo = clip.from === undefined ? -Infinity : clip.from - grow
  const hi = clip.to === undefined ? Infinity : clip.to + later
  return [Math.max(lo, clip.reachFrom), Math.min(hi, clip.reachTo)]
}

/** Whether a centre belongs to the tile (a centre on a boundary goes to the later tile). */
export function ownsCentre(clip: TileClip, c: number): boolean {
  const from = clip.from ?? -Infinity
  const to = clip.to ?? Infinity
  return (
    c >= from - EPS &&
    (clip.to === undefined || c < to - EPS) &&
    c >= clip.reachFrom - EPS &&
    c <= clip.reachTo + EPS
  )
}

/**
 * Whether point work (a hole or a ring) centred at `c` and spanning `[lo, hi]` on the axis (tool
 * included) belongs to the tile: by its centre, except that a `deferred` operation's work crossing
 * a boundary past the seam goes to the later tile when it lies within that tile's lead (DF224:
 * the earlier tile has the setup's start material past the seam, the later one has it all cut).
 */
export function ownsWork(clip: TileClip, c: number, lo: number, hi: number): boolean {
  const own = ownsCentre(clip, c)
  if (clip.deferred !== true) return own
  const pushed = (b: number) => hi > b + clip.seam + EPS && lo >= b - clip.lead - EPS
  if (own && clip.to !== undefined && c < clip.to && pushed(clip.to)) return false
  if (!own && clip.from !== undefined && c < clip.from && pushed(clip.from))
    return lo >= clip.reachFrom - EPS && hi <= clip.reachTo + EPS
  return own
}

// ── geometry of one move ────────────────────────────────────────────────────────────────────

/** A piece of a move: its start, the move to its end, and whether it lies in the range. */
interface Piece {
  readonly start: Vec3
  readonly move: Move
  readonly inside: boolean
}

const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
]

interface ArcGeom {
  readonly c: Vec2
  readonly r: number
  readonly a0: number
  readonly sweep: number
}

function arcGeom(p: Vec3, m: ArcMove): ArcGeom {
  const c = m.center
  const a0 = Math.atan2(p[1] - c[1], p[0] - c[0])
  const a1 = Math.atan2(m.to[1] - c[1], m.to[0] - c[0])
  const twoPi = 2 * Math.PI
  let sweep = m.cw
    ? -((((a0 - a1) % twoPi) + twoPi) % twoPi)
    : (((a1 - a0) % twoPi) + twoPi) % twoPi
  // a closed arc (start = end) sweeps a full turn
  if (Math.abs(sweep) < 1e-12) sweep = m.cw ? -twoPi : twoPi
  return { c, r: Math.hypot(p[0] - c[0], p[1] - c[1]), a0, sweep }
}

function arcPoint(p: Vec3, m: ArcMove, g: ArcGeom, t: number): Vec3 {
  if (t <= 0) return p
  if (t >= 1) return m.to
  const a = g.a0 + g.sweep * t
  return [g.c[0] + g.r * Math.cos(a), g.c[1] + g.r * Math.sin(a), p[2] + (m.to[2] - p[2]) * t]
}

/** Fractions in (0, 1) where an arc crosses the plane `axis = v`. */
function arcCrossings(g: ArcGeom, axis: 0 | 1, v: number): number[] {
  if (!Number.isFinite(v) || g.r < EPS) return []
  const k = (v - g.c[axis]) / g.r
  if (k < -1 || k > 1) return []
  const base = axis === 0 ? Math.acos(k) : Math.asin(k)
  const angles = axis === 0 ? [base, -base] : [base, Math.PI - base]
  const out: number[] = []
  const twoPi = 2 * Math.PI
  for (const a of angles) {
    // the angle as a fraction of the sweep
    let d = a - g.a0
    if (g.sweep > 0) d = ((d % twoPi) + twoPi) % twoPi
    else d = -(((-d % twoPi) + twoPi) % twoPi)
    const t = d / g.sweep
    if (t > 1e-9 && t < 1 - 1e-9) out.push(t)
  }
  return out
}

/** A move from `p` cut into pieces by `[lo, hi]` on `axis`. */
function split(p: Vec3, m: Move, axis: 0 | 1, lo: number, hi: number): Piece[] {
  const inRange = (q: Vec3) => q[axis] >= lo - 1e-7 && q[axis] <= hi + 1e-7
  if (m.kind === 'drill') {
    const end: Vec3 = [m.at[0], m.at[1], m.retract]
    return [{ start: p, move: m, inside: inRange(end) }]
  }
  if (m.kind === 'arc') {
    const g = arcGeom(p, m)
    const ts = [0, ...arcCrossings(g, axis, lo), ...arcCrossings(g, axis, hi), 1].sort(
      (a, b) => a - b,
    )
    const out: Piece[] = []
    for (let i = 0; i + 1 < ts.length; i++) {
      const t0 = ts[i]!
      const t1 = ts[i + 1]!
      if (t1 - t0 < 1e-12) continue
      const a = arcPoint(p, m, g, t0)
      const b = arcPoint(p, m, g, t1)
      const mid = arcPoint(p, m, g, (t0 + t1) / 2)
      out.push({ start: a, move: { ...m, to: b }, inside: inRange(mid) })
    }
    return out
  }
  const q = m.to
  const d = q[axis] - p[axis]
  const ts = [0, 1]
  if (Math.abs(d) > EPS)
    for (const v of [lo, hi]) {
      if (!Number.isFinite(v)) continue
      const t = (v - p[axis]) / d
      if (t > 1e-9 && t < 1 - 1e-9) ts.push(t)
    }
  ts.sort((a, b) => a - b)
  const out: Piece[] = []
  for (let i = 0; i + 1 < ts.length; i++) {
    const a = lerp3(p, q, ts[i]!)
    const b = lerp3(p, q, ts[i + 1]!)
    out.push({ start: a, move: { ...m, to: b }, inside: inRange(lerp3(a, b, 0.5)) })
  }
  return out
}

const endOf = (m: Move): Vec3 => (m.kind === 'drill' ? [m.at[0], m.at[1], m.retract] : m.to)
const same = (a: Vec3, b: Vec3) =>
  Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7 && Math.abs(a[2] - b[2]) < 1e-7

/** The clearance height: the highest Z the toolpath reaches. */
function clearanceOf(tp: Toolpath): number {
  let z = -Infinity
  for (const p of tp.passes) for (const m of p.moves) z = Math.max(z, endOf(m)[2])
  return z
}

/** The largest step between the cutting levels, from the top (Z 0) down (mm). */
function levelStep(tp: Toolpath): number {
  // DF224: the levels are where the tool cuts level (a plunge's or a helix's end is not one: a
  // helix ending at Z −0.5 in air made the first level's step 1 mm, so its re-entry came down by
  // rapid 0.5 mm into the stock top)
  const zs = new Set<number>()
  let at: Vec3 | undefined
  for (const p of tp.passes)
    for (const m of p.moves) {
      if (
        (m.kind === 'line' || m.kind === 'arc') &&
        at !== undefined &&
        Math.abs(at[2] - m.to[2]) < 1e-9
      )
        zs.add(Math.round(m.to[2] * 1e4) / 1e4)
      at = endOf(m)
    }
  const levels = [...zs].filter((z) => z < 0).sort((a, b) => b - a)
  let d = 0
  let prev = 0
  for (const z of levels) {
    d = Math.max(d, prev - z)
    prev = z
  }
  return d
}

// ── the clip ────────────────────────────────────────────────────────────────────────────────

/**
 * The tool's footprint is read this far inside its radius (mm): the path itself cuts all of it, so
 * no wall stands in it, only what runs along at the radius (DF1346: 0.3 mm left slivers unseen).
 */
const RIM_INSET = 0.01
/**
 * How much higher than cut the material check's field may hold a ramp (mm): the step its slopes are
 * stamped in, and what it climbs across a cell (`stock-heights.ts`). The descent keeps its margin
 * over that, else the check refuses it.
 */
const FIELD_RISE = 0.1
const FIELD_REACH = 0.75
/** Spacing of the footprint's samples on the rim and inside it (mm), coarser for a large tool. */
const rimStep = (R: number) => Math.max(0.1, R / 60)
const innerStep = (R: number) => Math.max(0.25, R / 16)

/**
 * DF1380, DF1346: the material beside a range edge past which nothing is cut yet (a later boundary,
 * or the end of the reach). It stands at the setup's start height (Z 0 at most) until this
 * toolpath's own pieces have cut it, and where they cross the edge differs from level to level (a
 * level's helix lies past it, the next one's does not), so "the level above is cleared" holds for
 * a tool at the edge only as far as those pieces reached, on both sides of the edge.
 */
class UncutPast {
  /** By stretches of 2 R across the axis: each move in every stretch it spans. */
  private readonly cuts = new Map<number, EdgeCut[]>()
  /** The footprint's samples, the rim first: slivers stand there. */
  private readonly footprint: { readonly at: Vec2; readonly lower: number }[] = []
  constructor(
    private readonly axis: 0 | 1,
    private readonly edges: readonly number[],
    private readonly R: number,
    /** The tool's lower surface over its tip, by the distance from its axis. */
    private readonly surface: (rho: number) => number,
  ) {
    const ring = (r: number, step: number) => {
      const n = Math.max(1, Math.ceil((2 * Math.PI * r) / step))
      for (let i = 0; i < n; i++) {
        const w = (2 * Math.PI * i) / n
        this.footprint.push({ at: [r * Math.cos(w), r * Math.sin(w)], lower: surface(r) })
      }
    }
    ring(R - RIM_INSET, rimStep(R))
    for (let r = R - innerStep(R); r > 0; r -= innerStep(R)) ring(r, innerStep(R))
  }

  /** A move of the output from `a`: kept when it cuts what a tool at an edge stands over. */
  cut(a: Vec3, m: Move): void {
    if (m.kind === 'rapid' || m.kind === 'drill') return
    const { axis, R } = this
    const spans = [reached(a, m, 0), reached(a, m, 1)] as const
    const [lo, hi] = spans[axis]
    if (!this.edges.some((e) => hi > e - 3 * R && lo < e + 3 * R)) return
    const [from, to] = spans[axis === 0 ? 1 : 0].map((v) => Math.floor(v / (2 * R))) as [
      number,
      number,
    ]
    const z = [a[2], endOf(m)[2]] as const
    const [low, high] = [Math.min(...z), Math.max(...z)]
    const length = headLength(a, m)
    const rise =
      length < EPS || high - low < EPS ? 0 : FIELD_RISE + ((high - low) / length) * FIELD_REACH
    const cut = { a, m, spans, low, high, rise }
    for (let k = from; k <= to; k++) {
      const own = this.cuts.get(k)
      if (own === undefined) this.cuts.set(k, [cut])
      else own.push(cut)
    }
  }

  /** The lowest the tip may be at `s` without touching it (−∞: `s` is not at an edge). */
  under(s: Vec3): number {
    const { R, axis } = this
    if (!this.edges.some((e) => Math.abs(s[axis] - e) < R)) return -Infinity
    const k = Math.floor(s[axis === 0 ? 1 : 0] / (2 * R))
    // the lowest first: a sample cut that low already needs no more
    const near = [k - 1, k, k + 1]
      .flatMap((n) => this.cuts.get(n) ?? [])
      .filter(({ spans }) =>
        spans.every(([lo, hi], i) => lo <= s[i as 0 | 1] + 2 * R && hi >= s[i as 0 | 1] - 2 * R),
      )
      .sort((a, b) => a.low - b.low)
    let highest = -Infinity
    for (const { at, lower } of this.footprint) {
      const q: Vec2 = [s[0] + at[0], s[1] + at[1]]
      let z = 0
      for (const { a, m, low, high, rise } of near) {
        if (z - lower <= highest || low >= z) break
        const p = nearestOn(a, m, q)
        const d = Math.hypot(p[0] - q[0], p[1] - q[1])
        if (p[2] < z && d <= R) z = Math.min(z, Math.min(high, p[2] + rise) + this.surface(d))
      }
      highest = Math.max(highest, z - lower)
      if (highest >= 0) break
    }
    return highest
  }

  /** `under` on the way from `a` to `b`. */
  along(a: Vec3, b: Vec3): number {
    const n = Math.max(1, Math.ceil((4 * Math.hypot(b[0] - a[0], b[1] - a[1])) / this.R))
    let highest = -Infinity
    for (let k = 0; k <= n && highest < 0; k++)
      highest = Math.max(highest, this.under(lerp3(a, b, k / n)))
    return highest
  }
}

/** A cut near an edge: its move from `a`, what it spans per axis and its lowest Z. */
interface EdgeCut {
  readonly a: Vec3
  readonly m: Move
  readonly spans: readonly [readonly [number, number], readonly [number, number]]
  readonly low: number
  readonly high: number
  /** How much higher a slope counts, as the material check's field reads it (mm). */
  readonly rise: number
}

/** What a move from `a` spans on an axis, its start included (without the tool). */
function reached(a: Vec3, m: Move, axis: 0 | 1): [number, number] {
  const [lo, hi] = passSpan(a, [m], axis)
  return [Math.min(lo, a[axis]), Math.max(hi, a[axis])]
}

/** The point of a line or arc from `a` nearest `q` in XY. */
function nearestOn(a: Vec3, m: Move, q: Vec2): Vec3 {
  if (m.kind === 'arc') {
    const g = arcGeom(a, m)
    const turn = 2 * Math.PI
    const from = (Math.atan2(q[1] - g.c[1], q[0] - g.c[0]) - g.a0) * Math.sign(g.sweep)
    const t = (((from % turn) + turn) % turn) / Math.abs(g.sweep)
    if (t <= 1) return arcPoint(a, m, g, t)
    const d = (p: Vec3) => Math.hypot(p[0] - q[0], p[1] - q[1])
    return d(a) <= d(m.to) ? a : m.to
  }
  const to = endOf(m)
  const u = [to[0] - a[0], to[1] - a[1]] as const
  const l2 = u[0] * u[0] + u[1] * u[1]
  // straight down: its end is what it cut to
  if (l2 < EPS) return to[2] < a[2] ? to : a
  const t = ((q[0] - a[0]) * u[0] + (q[1] - a[1]) * u[1]) / l2
  return lerp3(a, to, Math.max(0, Math.min(1, t)))
}

class Out {
  readonly passes: Pass[] = []
  moves: Move[] = []
  pos: Vec3 | undefined
  constructor(
    readonly clearance: number,
    /** DF1380: what stands at the range's edges (absent: nothing to know). */
    private readonly past?: UncutPast,
    /** The feed down through it (mm/min). */
    private readonly plunge = Infinity,
  ) {}
  push(m: Move): void {
    if (this.pos !== undefined) this.past?.cut(this.pos, m)
    this.moves.push(m)
    this.pos = endOf(m)
  }
  /**
   * A rapid of the path itself, DF1346: the path came down, or crossed low, where pieces left out
   * had cleared it. Beside an edge a descent ends above what stands there and the rest is fed; a
   * crossing over it goes by the clearance height.
   */
  rapid(m: RapidMove): void {
    const at = this.pos
    if (at === undefined || this.past === undefined) return this.push(m)
    if (Math.abs(at[0] - m.to[0]) < EPS && Math.abs(at[1] - m.to[1]) < EPS) return this.down(m)
    const low = Math.min(at[2], m.to[2])
    if (low >= this.clearance - EPS || low >= this.past.along(at, m.to) - EPS) return this.push(m)
    this.link(m.to)
  }
  /** Straight down by rapid as far as nothing stands, then at the plunge feed (or straight up). */
  private down(m: RapidMove): void {
    const from = this.pos![2]
    const top = from > m.to[2] + EPS ? Math.min(from, this.standing(m.to) + RAMP_ABOVE) : -Infinity
    if (top <= m.to[2] + EPS || !Number.isFinite(this.plunge)) return this.push(m)
    if (from > top + EPS) this.push({ ...m, to: [m.to[0], m.to[1], top] })
    this.push({ kind: 'line', to: m.to, feed: this.plunge, role: 'approach' })
  }
  /** The highest material beside an edge of the range under the tool at `s` (−∞: none there). */
  standing(s: Vec3): number {
    return this.past?.under(s) ?? -Infinity
  }
  /** Whether the tool stands at `p`. */
  isAt(p: Vec3): boolean {
    return this.pos !== undefined && same(this.pos, p)
  }
  /** Up to clearance, over, and down by rapid to `to` (in air): retract, traverse, approach. */
  link(to: Vec3): void {
    const c = this.clearance
    if (this.pos !== undefined && same(this.pos, to)) return
    if (this.pos !== undefined && this.pos[2] < c - EPS)
      this.push({ kind: 'rapid', to: [this.pos[0], this.pos[1], c], role: 'retract' })
    if (
      this.pos === undefined ||
      Math.abs(this.pos[0] - to[0]) > EPS ||
      Math.abs(this.pos[1] - to[1]) > EPS
    )
      this.push({ kind: 'rapid', to: [to[0], to[1], Math.max(c, to[2])], role: 'traverse' })
    if (to[2] < c - EPS) this.down({ kind: 'rapid', to, role: 'approach' })
  }
  endPass(kind: Pass['kind'], operationId: string | undefined): void {
    if (this.moves.some((m) => m.kind !== 'rapid'))
      this.passes.push({
        kind,
        moves: this.moves,
        ...(operationId === undefined ? {} : { operationId }),
      })
    else if (this.moves.length > 0 && this.passes.length > 0) {
      // links only: keep them on the pass before (the tool's position stays continuous)
      const last = this.passes.pop()!
      this.passes.push({ ...last, moves: [...last.moves, ...this.moves] })
    }
    this.moves = []
  }
  /** Back at clearance at the end. */
  finish(): void {
    if (this.pos === undefined || this.pos[2] >= this.clearance - EPS) return
    const last = this.passes.pop()
    const up: RapidMove = {
      kind: 'rapid',
      to: [this.pos[0], this.pos[1], this.clearance],
      role: 'retract',
    }
    if (last === undefined) return
    this.passes.push({ ...last, moves: [...last.moves, up] })
    this.pos = up.to
  }
}

/** The part of a piece's move from its start for `len` mm (a line or arc), and its point there. */
function headOf(piece: Piece, len: number): { move: Move; at: Vec3; t: number } {
  const m = piece.move
  const p = piece.start
  if (m.kind === 'arc') {
    const g = arcGeom(p, m)
    const L = Math.abs(g.sweep) * g.r
    const t = L < EPS ? 1 : Math.min(1, len / L)
    const at = arcPoint(p, m, g, t)
    return { move: { ...m, to: at }, at, t }
  }
  if (m.kind === 'drill') return { move: m, at: endOf(m), t: 1 }
  const L = Math.hypot(m.to[0] - p[0], m.to[1] - p[1])
  const t = L < EPS ? 1 : Math.min(1, len / L)
  const at = lerp3(p, m.to, t)
  return { move: { ...m, to: at }, at, t }
}

/**
 * Re-entry into a feed piece at its start (TL-G): down to `above` over the start, ramp along the
 * piece's head to its own depth, back along it at depth, then the piece itself follows. A head
 * shorter than the ramp needs (a piece cut short by the range) is ramped back and forth along it,
 * each leg at most `RAMP_DEG` steep (IM10: one 33° ramp at the cutting feed). The ramp and the
 * retrace cut a slot, whatever the piece itself engages: never faster than `entryFeed` (DF692).
 */
function reenter(out: Out, piece: Piece, step: number, entryFeed: number): void {
  const s = piece.start
  const top = Math.min(out.clearance, Math.max(s[2] + step, out.standing(s)) + RAMP_ABOVE)
  out.link([s[0], s[1], top])
  if (top <= s[2] + EPS) return
  const tan = Math.tan((RAMP_DEG * Math.PI) / 180)
  const want = Math.min(RAMP_MAX, Math.max(RAMP_MIN, (top - s[2]) / tan))
  const head = headOf(piece, want)
  const m = head.move
  const feed = Math.min((m as { feed: number }).feed, entryFeed)
  const length = headLength(s, m)
  const legs = Math.min(
    MAX_RAMP_LEGS,
    Math.max(1, Math.ceil((top - s[2]) / Math.max(length * tan, EPS) - 1e-9)),
  )
  const at = (k: number) => top - ((top - s[2]) * k) / legs
  // a head without length (a vertical piece) is entered straight down
  const role = length > EPS ? 'ramp' : 'plunge'
  for (let k = 1; k <= legs; k++) {
    const forward = k % 2 === 1
    const to: Vec3 = forward ? [head.at[0], head.at[1], at(k)] : [s[0], s[1], at(k)]
    if (m.kind === 'arc') out.push({ ...m, to, cw: forward ? m.cw : !m.cw, feed, role })
    else out.push({ kind: 'line', to, feed, role })
  }
  // an odd count ends at the head's end: back at depth along the same path to the start (the
  // wedge under the last leg: `cut`, as a pocket's or a facing's ramp)
  if (legs % 2 === 1) {
    if (m.kind === 'arc')
      out.push({ kind: 'arc', to: s, center: m.center, cw: !m.cw, feed, role: 'cut' })
    else out.push({ kind: 'line', to: s, feed, role: 'cut' })
  }
}

/** The head's length in XY (mm). */
function headLength(start: Vec3, m: Move): number {
  if (m.kind === 'arc') {
    const g = arcGeom(start, m)
    return Math.abs(g.sweep) * g.r
  }
  if (m.kind === 'drill') return 0
  return Math.hypot(m.to[0] - start[0], m.to[1] - start[1])
}

/**
 * The toolpath clipped to the tile (docs/modes/tiling.md#ownership-and-clipping); stats
 * recomputed. A toolpath with nothing in the tile has no passes. `entryFeed`: the unraised feed of
 * a toolpath fed by engagement, the most its re-entries run at. `surface`: the tool's lower surface
 * over its tip by the distance from its axis (absent: flat).
 */
export function clipToolpath(
  tp: Toolpath,
  clip: TileClip,
  mode: ClipMode,
  maxFeedRate?: AxisRates,
  toolRadius = 0,
  planner?: PlannerSettings,
  entryFeed = Infinity,
  surface: (rho: number) => number = () => 0,
): Toolpath {
  const edges = mode !== 'point' && toolRadius > RIM_INSET ? uncutEdges(clip, mode, toolRadius) : []
  const past = edges.length === 0 ? undefined : new UncutPast(clip.axis, edges, toolRadius, surface)
  const out = new Out(clearanceOf(tp), past, lowestFeed(tp))
  if (mode === 'point') clipPoints(tp, clip, out, toolRadius)
  else if (mode === 'spots') clipSpots(tp, clip, out, toolRadius)
  else clipPaths(tp, clip, mode, out, toolRadius, entryFeed)
  out.finish()
  return { ...tp, passes: out.passes, stats: toolpathStats(out.passes, maxFeedRate, planner) }
}

/**
 * The edges of the range past which nothing is cut yet: the later one, and the earlier one where
 * the reach ends short of what the tile before cut (the first tile: always).
 */
function uncutEdges(clip: TileClip, mode: ClipMode, radius: number): number[] {
  const [lo, hi] = clipRange(clip, mode, radius)
  const before =
    clip.from === undefined
      ? -Infinity
      : clipRange({ ...clip, to: clip.from, reachTo: Infinity }, mode, radius)[1]
  return [...(lo > before + EPS ? [lo] : []), hi].filter(Number.isFinite)
}

/** The lowest feed of a toolpath (mm/min; ∞ without one): the way straight down. */
function lowestFeed(tp: Toolpath): number {
  let feed = Infinity
  for (const p of tp.passes)
    for (const m of p.moves)
      if (m.kind !== 'rapid' && m.kind !== 'dwell') feed = Math.min(feed, m.feed)
  return feed
}

function clipPaths(
  tp: Toolpath,
  clip: TileClip,
  mode: ClipMode,
  out: Out,
  R: number,
  entryFeed: number,
): void {
  const [lo, hi] = clipRange(clip, mode, R)
  const axis = clip.axis
  const step = levelStep(tp)
  let orig: Vec3 | undefined
  // whether the output follows the original path (nothing left out since the last move)
  let connected = true
  for (const pass of tp.passes) {
    for (const m of pass.moves) {
      if (orig === undefined) {
        // the first move: a horizontal rapid at clearance (Toolpath's contract)
        orig = endOf(m)
        if (m.kind === 'rapid' && m.to[axis] >= lo - 1e-7 && m.to[axis] <= hi + 1e-7) out.push(m)
        else connected = false
        continue
      }
      for (const piece of split(orig, m, axis, lo, hi)) {
        if (!piece.inside) connected = false
        else if (connected) {
          if (piece.move.kind !== 'rapid') out.push(piece.move)
          // one that leaves the range is not made: the tool goes on from here at clearance
          else if (same(piece.move.to, endOf(m))) out.rapid(piece.move)
          else connected = false
        } else {
          if (piece.move.kind === 'rapid') {
            if (!same(piece.move.to, endOf(m))) continue
            out.link(piece.move.to)
          } else if (piece.move.kind === 'drill') {
            out.link(piece.start)
            out.push(piece.move)
          } else {
            reenter(out, piece, step, entryFeed)
            out.push(piece.move)
          }
          connected = true
        }
      }
      orig = endOf(m)
    }
    out.endPass(pass.kind, pass.operationId)
  }
}

/**
 * A pass's span on the axis (move ends, arcs by what they sweep: DF251, not their whole circle),
 * without the tool.
 */
function passSpan(start: Vec3 | undefined, moves: readonly Move[], axis: 0 | 1): [number, number] {
  let lo = Infinity
  let hi = -Infinity
  let at = start
  for (const m of moves) {
    if (m.kind !== 'rapid') {
      const from = at
      const pts =
        m.kind === 'arc' && from !== undefined
          ? arcBounds(from, {
              to: m.to,
              i: m.center[0] - from[0],
              j: m.center[1] - from[1],
              cw: m.cw,
            })
          : [endOf(m)]
      for (const p of pts) {
        lo = Math.min(lo, p[axis])
        hi = Math.max(hi, p[axis])
      }
    }
    at = endOf(m)
  }
  return [lo, hi]
}

function clipPoints(tp: Toolpath, clip: TileClip, out: Out, R: number): void {
  const axis = clip.axis
  let orig: Vec3 | undefined
  for (const pass of tp.passes) {
    const start = orig
    const drills = pass.moves.filter((m) => m.kind === 'drill')
    if (drills.length > 0) {
      for (const m of pass.moves) {
        if (m.kind !== 'drill') continue
        const c = m.at[axis]
        if (!ownsWork(clip, c, c - R, c + R)) continue
        out.link([m.at[0], m.at[1], m.retract])
        out.push(m)
      }
    } else {
      // a ring (helical bore, hole chamfer): whole, by the centre of its cuts
      const cuts = pass.moves.filter((m) => m.kind !== 'rapid')
      const c =
        cuts.length === 0 ? undefined : cuts.reduce((s, m) => s + endOf(m)[axis], 0) / cuts.length
      const [lo, hi] = passSpan(start, pass.moves, axis)
      if (c !== undefined && ownsWork(clip, c, lo - R, hi + R)) {
        // DF1586: the way over from the ring before is made as planned only from there; after one
        // of another tile the tool goes straight to this ring's own start
        const at = (k: number) => (k === 0 ? start : endOf(pass.moves[k - 1]!))
        const first = pass.moves.findIndex((m) => m.kind !== 'rapid')
        const from = start !== undefined && out.isAt(start) ? 0 : first
        const begin = at(from)
        if (begin !== undefined) out.link(begin)
        let end = pass.moves.length
        for (; end > first; end--) {
          // nor is the way on to the next ring its own
          const [m, before] = [pass.moves[end - 1]!, at(end - 1)!]
          if (m.kind !== 'rapid' || (m.to[0] === before[0] && m.to[1] === before[1])) break
        }
        for (const m of pass.moves.slice(from, end)) out.push(m)
      }
    }
    for (const m of pass.moves) orig = endOf(m)
    out.endPass(pass.kind, pass.operationId)
  }
}

/**
 * DF1359: a pass of touch spots: each plunge with its dwell whole, to the one tile that owns its
 * centre (`ownsWork`: a spot over a boundary past the seam to the later tile). Spots that follow
 * each other keep the links between them; over a left out one the tool goes at the clearance.
 * Doc: docs/modes/tiling.md#ownership-and-clipping
 */
function clipSpots(tp: Toolpath, clip: TileClip, out: Out, R: number): void {
  const axis = clip.axis
  let orig: Vec3 | undefined
  for (const pass of tp.passes) {
    let between: Move[] = []
    let owned = false
    for (const m of pass.moves) {
      const from = orig
      orig = endOf(m)
      if (m.kind === 'line' && m.role === 'plunge' && from !== undefined) {
        const c = m.to[axis]
        const own = ownsWork(clip, c, c - R, c + R)
        if (own) {
          if (owned) for (const l of between) out.push(l)
          else out.link(from)
          out.push(m)
        }
        owned = own
        between = []
      } else if (m.kind === 'dwell') {
        if (owned) out.push(m)
      } else between.push(m)
    }
    out.endPass(pass.kind, pass.operationId)
  }
}
