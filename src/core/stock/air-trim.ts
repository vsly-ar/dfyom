/**
 * Air-cut trimming (stock model SM-13, the optimiser's first step): the fed moves of a facing's,
 * pocket's or profile's offset clearing that the truth before the operation proves are air become links. A
 * stretch is air when the highest material (the `upper` field in the toolpath's frame, at or above
 * the truth) over the capsule of radius R + `AIR_MARGIN_XY` + a cell round its path lies at least
 * `AIR_MARGIN_Z` below its lower end; off the stock's footprint is never air. A span of air
 * pieces is re-linked by one straight stay-down link when that chord is air too (and the holder's
 * parts clear the truth along it), else along its own path, at the link feed (the machine's X/Y
 * maximum, never below the span's feed). A straight descent keeps its plunge feed, and no link
 * becomes one (DF1218). The untrimmed toolpath is kept unless its time drops.
 * Doc: docs/architecture/stock-model.md#air-cut-trimming-sm-13
 *
 * Pure, headless.
 */
import { REWORK_MARGIN } from '../geometry/through-depth'
import type {
  AirTrim,
  ArcMove,
  LineMove,
  Move,
  Pass,
  Toolpath,
  ToolpathTool,
  Vec2,
  Vec3,
} from '../toolpath/model'
import type { PlannerSettings } from '../toolpath/motion-time'
import { engagementFeedTool } from '../toolpath/engagement-feed'
import { arcSweep, feedLength, moveEnd, toolpathStats } from '../toolpath/stats'
import {
  capsuleTop,
  HOLDER_STOCK_MARGIN,
  type ClearanceSegment,
  type ClearanceSurface,
} from './clearance'
import type { HeightField, SetupFrame, StockBox } from './query'
import { segmentDistance, type Footprint } from '../plan/workholding/obstacles'
import { maxOf, pushAll } from '../../shared/long-arrays'

/** The least distances (mm) to material: beside the tool's radius and below the tip. */
export interface AirMargin {
  readonly xy: number
  readonly z: number
}
/** Material at least this far (mm) beside the tool's radius: the travel margin. */
export const AIR_MARGIN_XY = 1
/** Material at least this far (mm) below the tip: the rework margin (a Z zero set differently). */
export const AIR_MARGIN_Z = REWORK_MARGIN
/** DF1179: the margins to what this setup's own cuts leave. */
export const AIR_MARGIN: AirMargin = { xy: AIR_MARGIN_XY, z: AIR_MARGIN_Z }
/**
 * DF1179: to what cuts of another setup or an earlier run leave: those lie only as exactly as the
 * part was put back. Reasons: docs/architecture/stock-model.md#profiles-and-cuts-of-another-setup-df1179
 */
export const AIR_MARGIN_OTHER: AirMargin = { xy: 2.5, z: 1 }
/** A move is read in steps of at most this (mm); it is split only at their ends. */
export const TRIM_STEP = 1
/** A span shorter than max(this, R) (mm) is cut as before (DF165's least piece). */
export const TRIM_MIN = 1
/** Arcs are read as chords within this sagitta (mm), the radius widened by it. */
const ARC_SAG = 0.05

/** The roles of a clearing pass's fed moves a trim may turn into links. */
const TRIMMABLE: ReadonlySet<string> = new Set(['cut', 'link', 'ramp', 'plunge'])

export interface AirTrimOptions {
  /** The truth before the operation as the `upper` field in the toolpath's frame (its WCS). */
  readonly field: HeightField
  /** DF1179: the margins to `field`'s material; absent: `AIR_MARGIN` (all cut in this setup). */
  readonly margin?: AirMargin
  /** DF1179: the same with this setup's cuts alone, read at `AIR_MARGIN`; either proves air. */
  readonly ownField?: HeightField
  /**
   * DF1179: for an operation that cuts its part free, the truth seen from below (the `upper` field
   * in `undersideFrame`): a pass keeps its moves from where it may be through its whole path.
   */
  readonly underside?: HeightField
  /** The stock box the field's frame reads (off it is never air). */
  readonly stock: StockBox
  readonly tool: Pick<ToolpathTool, 'diameter' | 'type'>
  /** The machine's X/Y feed limit (mm/min): the link feed. Absent: the span's own feed. */
  readonly maxFeed?: number
  /** SM-9's envelope above the flutes (a wider shank, the nut, the body): checked on chords. */
  readonly envelope?: readonly ClearanceSegment[]
  /**
   * The setup's workholding (`PlanOperationInput.keepOut`: clamps, vises, screws, bed bolts and
   * fixtures as prisms in the WCS) and the tool's reach (max(cutting, shank Ø) / 2, the
   * workholding check's cylinder): a stretch is never air within the check's margin of an item
   * whose top + margin lies above it (the generator went round it).
   */
  readonly workholding?: TrimWorkholding
  /** The stats' machine (as the generator's). */
  readonly maxFeedRate?: Vec3
  readonly planner?: PlannerSettings
}

export interface TrimWorkholding {
  readonly zones: readonly { readonly footprint: Footprint; readonly zMax: number }[]
  readonly margin: number
  /** The tool's radius in the workholding check (max(cutting, shank Ø) / 2). */
  readonly radius: number
}

/** Whether a pass is trimmed: offset clearing (not adaptive: DF261 trims those). */
export const trimmablePass = (p: Pass): boolean => p.kind === 'rough' && p.engagement === undefined

/** One piece of a split move: its end, and whether it is air. */
interface Piece {
  readonly to: Vec3
  air: boolean
  readonly length: number
}

/** A trimmable move and its pieces (one piece: not split). */
interface Item {
  readonly move: LineMove | ArcMove
  readonly from: Vec3
  readonly pieces: Piece[]
}

type Entry = { readonly kind: 'move'; readonly move: Move } | ({ readonly kind: 'split' } & Item)

const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
]

/** What `pointAt` reads of a move. */
type MovePath = Pick<LineMove, 'kind' | 'to'> | Pick<ArcMove, 'kind' | 'to' | 'center' | 'cw'>

/** The point at fraction `t` of a move from `from`; its X/Y does not depend on any Z. */
const pointAt = (from: Vec3, m: MovePath, t: number): Vec3 => along(from, m)(t)

/** `pointAt` for many points of one move. */
function along(from: Vec3, m: MovePath): (t: number) => Vec3 {
  if (m.kind === 'line') return (t) => lerp(from, m.to, t)
  const s = arcSweep(from, m)
  const r = Math.hypot(from[0] - m.center[0], from[1] - m.center[1])
  const a0 = Math.atan2(from[1] - m.center[1], from[0] - m.center[0])
  return (t) => {
    const a = a0 + s * t
    return [
      m.center[0] + r * Math.cos(a),
      m.center[1] + r * Math.sin(a),
      from[2] + (m.to[2] - from[2]) * t,
    ]
  }
}

/**
 * The truth surface the trim reads: the field's heights, with every cell whose ray along the
 * frame's axis misses the stock box raised to +∞ (`material`: off the stock is never air) or
 * left (`raw`: the holder's parts read the field as it is).
 */
export function trimSurfaces(
  field: HeightField,
  stock: StockBox,
): { material: ClearanceSurface; raw: ClearanceSurface } {
  const { nu, nv, cell } = field
  const h = Float64Array.from(field.h)
  const f = field.frame
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const u = field.origin[0] + (i + 0.5) * cell
      const v = field.origin[1] + (j + 0.5) * cell
      if (!rayHitsBox(f, u, v, stock)) h[j * nu + i] = Number.POSITIVE_INFINITY
    }
  const base = { nu, nv, cell, ou: field.origin[0], ov: field.origin[1] }
  return { material: { ...base, h }, raw: { ...base, h: field.h } }
}

/** Whether the line through frame point (u, v, ·) along `n` meets the stock box. */
function rayHitsBox(f: SetupFrame, u: number, v: number, s: StockBox): boolean {
  const o: Vec3 = [
    f.origin[0] + f.u[0] * u + f.v[0] * v,
    f.origin[1] + f.u[1] * u + f.v[1] * v,
    f.origin[2] + f.u[2] * u + f.v[2] * v,
  ]
  const hi = [s.length, s.width, s.thickness]
  let t0 = Number.NEGATIVE_INFINITY
  let t1 = Number.POSITIVE_INFINITY
  const eps = 1e-9
  for (let a = 0; a < 3; a++) {
    const d = f.n[a]!
    if (Math.abs(d) < 1e-12) {
      if (o[a]! < -eps || o[a]! > hi[a]! + eps) return false
      continue
    }
    const p = (0 - o[a]!) / d
    const q = (hi[a]! - o[a]!) / d
    t0 = Math.max(t0, Math.min(p, q))
    t1 = Math.min(t1, Math.max(p, q))
  }
  return t0 < t1 - eps
}

/** The trim's reader: is the capsule a → b (tip at `z`) air? */
class AirTest {
  private readonly lo: Vec2
  private readonly hi: Vec2
  private readonly radius: number
  constructor(
    private readonly s: ClearanceSurface,
    private readonly raw: ClearanceSurface,
    toolRadius: number,
    private readonly margin: AirMargin,
    private readonly holding: TrimWorkholding | undefined,
    private readonly envelope: readonly ClearanceSegment[] = [],
  ) {
    this.radius = toolRadius + margin.xy + s.cell
    this.lo = [s.ou, s.ov]
    this.hi = [s.ou + s.nu * s.cell, s.ov + s.nv * s.cell]
  }

  /**
   * The capsule of `r` round a → b reads no material above `limit` (`inside`: a centre off the
   * stock's footprint is never air; the capsule's margin may overhang it).
   */
  clear(s: ClearanceSurface, a: Vec3, b: Vec3, r: number, limit: number, inside: boolean): boolean {
    if (
      inside &&
      (Math.min(a[0], b[0]) < this.lo[0] ||
        Math.min(a[1], b[1]) < this.lo[1] ||
        Math.max(a[0], b[0]) > this.hi[0] ||
        Math.max(a[1], b[1]) > this.hi[1])
    )
      return false
    const ceiling = limit + 1e-9
    return capsuleTop(s, a[0], a[1], b[0], b[1], r, Number.NEGATIVE_INFINITY, ceiling) < ceiling
  }

  /** The tool's stretch a → b (a chord within `sag` of its path) is air. */
  air(a: Vec3, b: Vec3, sag = 0): boolean {
    const z = Math.min(a[2], b[2])
    return (
      this.clear(this.s, a, b, this.radius + sag, z - this.margin.z, true) &&
      this.holdingClear(a, b, sag)
    )
  }

  /**
   * The tool (and the holder's parts above it) keeps the workholding check's margin from every
   * item whose top + margin lies above it along a → b (the check's rule, never closer).
   */
  holdingClear(a: Vec3, b: Vec3, sag = 0): boolean {
    const h = this.holding
    if (h === undefined) return true
    const z = Math.min(a[2], b[2])
    const parts = [{ zFrom: 0, radius: h.radius }, ...this.envelope]
    for (const zone of h.zones)
      for (const p of parts) {
        if (!(z + p.zFrom < zone.zMax + h.margin)) continue
        const d = segmentDistance(zone.footprint, [a[0], a[1]], [b[0], b[1]]).distance
        if (d - sag - p.radius < h.margin) return false
      }
    return true
  }

  /** Every part of the envelope clears the truth along a → b (the tip's lower Z). */
  envelopeClear(a: Vec3, b: Vec3, parts: readonly ClearanceSegment[]): boolean {
    const z = Math.min(a[2], b[2])
    return parts.every((p) =>
      this.clear(
        this.raw,
        a,
        b,
        p.radius + Math.max(HOLDER_STOCK_MARGIN, this.margin.xy),
        z + p.zFrom - this.margin.z,
        false,
      ),
    )
  }
}

/** The frame `f` seen from below: x kept, y and z reversed. */
export const undersideFrame = (f: SetupFrame): SetupFrame => ({
  origin: f.origin,
  u: f.u,
  v: [-f.v[0], -f.v[1], -f.v[2]],
  n: [-f.n[0], -f.n[1], -f.n[2]],
})

/**
 * DF1179: the z at or below which `p` may have cut its part free: the lowest material under its
 * whole path (`radius` round it) + a cell + `AIR_MARGIN_Z`; no material there: every z.
 */
function freeBelow(p: Pass, start: Vec3 | undefined, under: ClearanceSurface, radius: number) {
  let depth = Number.NEGATIVE_INFINITY
  let pos = start
  for (const m of p.moves) {
    if (pos !== undefined && (m.kind === 'line' || m.kind === 'arc') && TRIMMABLE.has(m.role)) {
      const n = Math.max(1, Math.ceil(feedLength(pos, m) / TRIM_STEP))
      for (let k = 0, a = pos; k < n; k++) {
        const b = pointAt(pos, m, (k + 1) / n)
        depth = Math.max(depth, capsuleTop(under, a[0], -a[1], b[0], -b[1], radius, depth))
        a = b
      }
    }
    pos = moveEnd(m)
  }
  // the field from below reads up to a cell too deep (`upper` in a turned frame)
  return -depth + under.cell + AIR_MARGIN_Z
}

/**
 * DF1218: a straight descent: a plunge, or a move down steeper than 45°. It keeps its feed, also
 * through proven air: a Z zero set too low or a loose part under it is what no model knows
 * (docs/modes/cleared-moves.md#descents-through-an-earlier-cut-df1218).
 */
const descends = (from: Vec3, m: LineMove | ArcMove): boolean => {
  if (m.role === 'plunge') return true
  // along X/Y: an arc by its length (a helix)
  const along =
    m.kind === 'line'
      ? Math.hypot(m.to[0] - from[0], m.to[1] - from[1])
      : Math.hypot(from[0] - m.center[0], from[1] - m.center[1]) * Math.abs(arcSweep(from, m))
  return from[2] - m.to[2] > along
}

/** The pieces of a trimmable move: steps of at most `TRIM_STEP`, each read for air. */
function split(from: Vec3, m: LineMove | ArcMove, tests: readonly AirTest[]): Piece[] {
  const len = feedLength(from, m)
  const n = Math.max(1, Math.ceil(len / TRIM_STEP - 1e-9))
  const pieces: Piece[] = []
  let a = from
  for (let k = 1; k <= n; k++) {
    const b = k === n ? m.to : pointAt(from, m, k / n)
    let sag = 0
    if (m.kind === 'arc') {
      const r = Math.hypot(from[0] - m.center[0], from[1] - m.center[1])
      const half = Math.abs(arcSweep(from, m)) / n / 2
      sag = r * (1 - Math.cos(half))
    }
    const air = sag <= ARC_SAG && tests.some((t) => t.air(a, b, sag))
    const last = pieces.at(-1)
    // equal neighbours join: a move is split only where it enters or leaves air
    if (last !== undefined && last.air === air)
      pieces[pieces.length - 1] = { to: b, air, length: last.length + len / n }
    else pieces.push({ to: b, air, length: len / n })
    a = b
  }
  return pieces
}

/** A piece of `m` from `from` to `to` with `m`'s geometry, role and feed. */
function sub(m: LineMove | ArcMove, to: Vec3): LineMove | ArcMove {
  return { ...m, to }
}

/**
 * The toolpath with its air re-linked (see the module doc): `tp` itself when nothing is trimmed
 * or the time would not drop.
 */
export function trimAir(tp: Toolpath, opts: AirTrimOptions): Toolpath {
  // the tools DF165 rates: the reach is the cylinder below the flutes
  if (!engagementFeedTool(opts.tool) || !tp.passes.some(trimmablePass)) return tp
  const R = opts.tool.diameter / 2
  const reading = (field: HeightField, margin: AirMargin): AirTest => {
    const { material, raw } = trimSurfaces(field, opts.stock)
    return new AirTest(material, raw, R, margin, opts.workholding, opts.envelope)
  }
  const tests = [
    ...(opts.ownField === undefined ? [] : [reading(opts.ownField, AIR_MARGIN)]),
    reading(opts.field, opts.margin ?? AIR_MARGIN),
  ]
  const under =
    opts.underside === undefined ? undefined : trimSurfaces(opts.underside, opts.stock).raw
  const least = Math.max(TRIM_MIN, R)
  let pos: Vec3 | undefined
  let length = 0
  let spans = 0
  const passes = tp.passes.map((p): Pass => {
    if (!trimmablePass(p)) {
      for (const m of p.moves) pos = moveEnd(m)
      return p
    }
    const keep = under === undefined ? -Infinity : freeBelow(p, pos, under, R)
    // the moves, the trimmable ones split into pieces
    const entries: Entry[] = []
    for (const m of p.moves) {
      if (
        pos !== undefined &&
        (m.kind === 'line' || m.kind === 'arc') &&
        TRIMMABLE.has(m.role) &&
        feedLength(pos, m) > 1e-9 &&
        Math.min(pos[2], m.to[2]) > keep &&
        !descends(pos, m)
      )
        entries.push({ kind: 'split', move: m, from: pos, pieces: split(pos, m, tests) })
      else entries.push({ kind: 'move', move: m })
      pos = moveEnd(m)
    }
    // spans: runs of air pieces; a short one is cut as before
    const flat: { e: number; k: number }[] = []
    const runs: { e: number; k: number }[][] = []
    const close = () => {
      if (flat.length === 0) return
      const len = flat.reduce((s, x) => s + (entries[x.e] as Item).pieces[x.k]!.length, 0)
      if (len < least) for (const x of flat) (entries[x.e] as Item).pieces[x.k]!.air = false
      else runs.push([...flat])
      flat.length = 0
    }
    entries.forEach((en, e) => {
      if (en.kind !== 'split') return close()
      en.pieces.forEach((pc, k) => (pc.air ? flat.push({ e, k }) : close()))
    })
    close()
    if (runs.length === 0) return p
    // the moves again: kept pieces as they were, each span as its link
    const startOf = new Map<string, { e: number; k: number }[]>()
    const inSpan = new Set<string>()
    for (const r of runs) {
      startOf.set(`${r[0]!.e}:${r[0]!.k}`, r)
      for (const x of r) inSpan.add(`${x.e}:${x.k}`)
    }
    const out: Move[] = []
    entries.forEach((en, e) => {
      if (en.kind === 'move' || !en.pieces.some((pc) => pc.air)) return out.push(en.move)
      // consecutive kept pieces of the move join again
      let kept: Vec3 | undefined
      const flush = () => {
        if (kept !== undefined) out.push(sub(en.move, kept))
        kept = undefined
      }
      en.pieces.forEach((pc, k) => {
        const key = `${e}:${k}`
        const run = startOf.get(key)
        if (run !== undefined) {
          flush()
          pushAll(out, relink(run, entries, tests, opts))
          length += run.reduce((s, x) => s + (entries[x.e] as Item).pieces[x.k]!.length, 0)
          spans++
        } else if (inSpan.has(key)) flush()
        else kept = pc.to
      })
      flush()
    })
    return { ...p, moves: out }
  })
  if (spans === 0) return tp
  const stats = toolpathStats(passes, opts.maxFeedRate, opts.planner)
  if (!(stats.estimatedSeconds < tp.stats.estimatedSeconds - 1e-9)) return tp
  const trimmed: AirTrim = {
    seconds: tp.stats.estimatedSeconds - stats.estimatedSeconds,
    length,
    spans,
  }
  return { ...tp, passes, stats, trimmed }
}

/** A piece of a span with its move and its start. */
interface SpanPiece {
  readonly m: LineMove | ArcMove
  readonly from: Vec3
  readonly pc: Piece
}

/**
 * A span's links: one straight chord when it is air, else its own pieces as links. A chord that would
 * be a straight descent (DF1218: over a helix's turns): the pieces that go down along their path,
 * the stretches between them each by this rule.
 */
function relink(
  run: readonly { e: number; k: number }[],
  entries: readonly Entry[],
  tests: readonly AirTest[],
  opts: AirTrimOptions,
): Move[] {
  const pieces = run.map((x): SpanPiece => {
    const it = entries[x.e] as Item
    // the piece's start: the item's start or the end of the piece before it
    const from = x.k === 0 ? it.from : it.pieces[x.k - 1]!.to
    return { m: it.move, pc: it.pieces[x.k]!, from }
  })
  const feed = maxOf(
    pieces.map((q) => q.m.feed),
    opts.maxFeed ?? Number.NEGATIVE_INFINITY,
  )
  const along = (of: readonly SpanPiece[]): Move[] =>
    of.map(({ m, pc }) =>
      m.kind === 'line'
        ? { kind: 'line', to: pc.to, feed, role: 'link' }
        : { kind: 'arc', to: pc.to, center: m.center, cw: m.cw, feed, role: 'link' },
    )
  const link = (of: readonly SpanPiece[]): Move[] => {
    const start = of[0]!.from
    const end = of.at(-1)!.pc.to
    const path = of.reduce((s, q) => s + q.pc.length, 0)
    const chord = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2])
    const clear =
      chord < path - 1e-6 &&
      tests.some(
        (t) =>
          t.air(start, end) &&
          (opts.envelope === undefined || t.envelopeClear(start, end, opts.envelope)),
      )
    return clear ? [{ kind: 'line', to: end, feed, role: 'link' }] : along(of)
  }
  const [start, end] = [pieces[0]!.from, pieces.at(-1)!.pc.to]
  if (!(start[2] - end[2] > Math.hypot(end[0] - start[0], end[1] - start[1]))) return link(pieces)
  const out: Move[] = []
  for (let i = 0; i < pieces.length;) {
    const down = sinks(pieces[i]!)
    let j = i + 1
    while (j < pieces.length && sinks(pieces[j]!) === down) j++
    const part = pieces.slice(i, j)
    pushAll(out, down ? along(part) : link(part))
    i = j
  }
  return out
}

/** Whether a piece goes down. */
const sinks = (q: SpanPiece): boolean => q.from[2] - q.pc.to[2] > 1e-6

/** An axis-aligned box (mm). */
export interface TrimBox {
  readonly lo: Vec3
  readonly hi: Vec3
}

/**
 * Where a trim could find air (the early-out, before any truth is built): the box of the
 * trimmable passes' fed moves in their WCS, grown by `reach` in X/Y and by `AIR_MARGIN_Z` + 1
 * below (DF1179: `AIR_MARGIN_OTHER`'s), open upwards. Undefined: nothing to trim. `every`: of all its passes (what an operation
 * cuts at all, DF691).
 */
export function trimRegion(tp: Toolpath, reach: number, every = false): TrimBox | undefined {
  const lo: [number, number, number] = [Infinity, Infinity, Infinity]
  const hi: [number, number] = [-Infinity, -Infinity]
  const add = (x: number, y: number, z: number, r: number) => {
    lo[0] = Math.min(lo[0], x - r)
    lo[1] = Math.min(lo[1], y - r)
    hi[0] = Math.max(hi[0], x + r)
    hi[1] = Math.max(hi[1], y + r)
    lo[2] = Math.min(lo[2], z)
  }
  for (const p of tp.passes) {
    if (!every && !trimmablePass(p)) continue
    for (const m of p.moves) {
      if (m.kind === 'line') add(m.to[0], m.to[1], m.to[2], reach)
      if (m.kind === 'arc') {
        const r = Math.hypot(m.to[0] - m.center[0], m.to[1] - m.center[1])
        add(m.center[0], m.center[1], m.to[2], r + reach)
      }
      if (m.kind === 'drill') add(m.at[0], m.at[1], m.bottom, reach)
    }
  }
  if (!(lo[0] <= hi[0])) return undefined
  return { lo: [lo[0], lo[1], lo[2] - AIR_MARGIN_OTHER.z - 1], hi: [hi[0], hi[1], Infinity] }
}

/** `trimRegion`'s growth beside the path (mm) for a tool: its radius, the largest margin, a cell. */
export const trimReach = (toolRadius: number): number => toolRadius + AIR_MARGIN_OTHER.xy + 1

/** One reading of `trimAir` for `mayHoldAir`: the earlier cuts it knows and its margin. */
export interface EarlierReading {
  readonly cuts: readonly EarlierCut[]
  readonly margin: AirMargin
}

/** An earlier toolpath for `mayHoldAir`: its largest radius and its WCS in the stock frame. */
export interface EarlierCut {
  readonly toolpath: Toolpath
  readonly radius: number
  readonly frame: SetupFrame
}

/**
 * `mayHoldAir`'s grid (mm), its longest step along an earlier move, and its slack across a tool's
 * axis (the truth's cell, an arc's sagitta) and along it (the truth's height steps).
 */
const REACH_CELL = 1
const REACH_STEP = 4
const REACH_SLACK = 0.6
const REACH_SLACK_Z = 0.1

/** `mayHoldAir`'s cells over the region in the stock box. */
interface ReachGrid {
  readonly lo: readonly number[]
  readonly hi: readonly number[]
  readonly straight: boolean
  readonly ou: number
  readonly ov: number
  readonly nu: number
  readonly nv: number
  /** The stock's own top per cell, at or below the truth's. */
  readonly own: Float64Array
}

function reachGrid(to: SetupFrame, stock: StockBox, region: TrimBox): ReachGrid | undefined {
  const size = [stock.length, stock.width, stock.thickness]
  const axes = [to.u, to.v, to.n]
  // the stock box in `to`
  const lo = [0, 0, 0]
  const hi = [0, 0, 0]
  axes.forEach((e, a) => {
    const o = to.origin[0] * e[0] + to.origin[1] * e[1] + to.origin[2] * e[2]
    lo[a] = -o
    hi[a] = -o
    size.forEach((s, k) => {
      lo[a]! += Math.min(0, s * e[k]!)
      hi[a]! += Math.max(0, s * e[k]!)
    })
  })
  // a tilted frame's rays leave the stock at different heights: every cut there counts as from above,
  // and the stock's own slanted top can leave air
  const straight = Math.abs(Math.abs(to.n[2]) - 1) < 1e-9
  const top = hi[2]!
  const ou = Math.max(lo[0]!, region.lo[0])
  const ov = Math.max(lo[1]!, region.lo[1])
  const nu = Math.ceil((Math.min(hi[0]!, region.hi[0]) - ou) / REACH_CELL)
  const nv = Math.ceil((Math.min(hi[1]!, region.hi[1]) - ov) / REACH_CELL)
  if (!(nu > 0 && nv > 0)) return undefined
  // the stock's own top per cell, at or below the truth's: over a convex box a ray's exit is concave
  // across the cell, so its least is at a corner; a corner off the box says nothing (open)
  const own = new Float64Array(nu * nv).fill(top)
  if (!straight) {
    const exit = (x: number, y: number): number => {
      let from = Number.NEGATIVE_INFINITY
      let till = Number.POSITIVE_INFINITY
      for (let k = 0; k < 3; k++) {
        const at = to.origin[k]! + x * to.u[k]! + y * to.v[k]!
        const n = to.n[k]!
        if (Math.abs(n) < 1e-9) {
          if (at < 0 || at > size[k]!) return Number.NEGATIVE_INFINITY
          continue
        }
        from = Math.max(from, Math.min(-at / n, (size[k]! - at) / n))
        till = Math.min(till, Math.max(-at / n, (size[k]! - at) / n))
      }
      return from <= till ? till : Number.NEGATIVE_INFINITY
    }
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const [x, y] = [ou + i * REACH_CELL, ov + j * REACH_CELL]
        own[j * nu + i] =
          Math.min(
            exit(x, y),
            exit(x + REACH_CELL, y),
            exit(x, y + REACH_CELL),
            exit(x + REACH_CELL, y + REACH_CELL),
          ) - REACH_SLACK_Z
      }
  }
  return { lo, hi, straight, ou, ov, nu, nv, own }
}

/** What earlier cuts can have opened per cell, in the later toolpath's frame (mm). */
export interface EarlierReach {
  /** How far down cuts from above reach. */
  readonly down: Float64Array
  /** How far up cuts from below reach. */
  readonly up: Float64Array
  /** The hull of the others. */
  readonly low: Float64Array
  readonly high: Float64Array
}

/** `earlierReach` for the tests; undefined: the region lies beside the stock. */
export function reachOf(
  cuts: readonly EarlierCut[],
  to: SetupFrame,
  stock: StockBox,
  region: TrimBox,
): EarlierReach | undefined {
  const grid = reachGrid(to, stock, region)
  return grid && earlierReach(cuts, grid, to, stock, region.lo[2])
}

/**
 * The boxes of the tool's body along every fed move of `cuts`, gathered per cell; undefined: `stop`
 * said so. Drilling and clearing repeat a path level after level and copy operations repeat each
 * other, so of the moves of one shape only the deepest is marked where that gives the same cells
 * (`Repeats`, DF1503).
 */
function earlierReach(
  cuts: readonly EarlierCut[],
  { lo, hi, straight, ou, ov, nu, nv, own }: ReachGrid,
  to: SetupFrame,
  stock: StockBox,
  floor: number,
  stop?: () => boolean,
): EarlierReach | undefined {
  const top = hi[2]!
  const axes = [to.u, to.v, to.n]
  const down = own.slice()
  const up = new Float64Array(nu * nv).fill(lo[2]!)
  const low = new Float64Array(nu * nv).fill(Number.POSITIVE_INFINITY)
  const high = new Float64Array(nu * nv).fill(Number.NEGATIVE_INFINITY)
  const L = Math.hypot(stock.length, stock.width, stock.thickness)
  const bodies: Body[] = []
  const bodyOf = (radius: number, f: SetupFrame): Body => {
    const known = bodies.find((b) => b.radius === radius && sameFrame(b.frame, f))
    if (known !== undefined) return known
    const point = (p: Vec3): number[] => {
      const d = [0, 1, 2].map(
        (a) => f.origin[a]! + p[0] * f.u[a]! + p[1] * f.v[a]! + p[2] * f.n[a]! - to.origin[a]!,
      )
      return axes.map((e) => d[0]! * e[0] + d[1]! * e[1] + d[2]! * e[2])
    }
    // the body reaches out of the stock along its axis
    const out = axes.map((e) => L * (f.n[0] * e[0] + f.n[1] * e[1] + f.n[2] * e[2]))
    // across the axis by the radius, along it by the height steps only
    const grow = out.map(
      (o) => (radius + REACH_SLACK) * Math.sqrt(Math.max(0, 1 - (o / L) ** 2)) + REACH_SLACK_Z,
    )
    const mark = (p: readonly number[], q: readonly number[]) => {
      const from = (a: number) => Math.min(p[a]!, q[a]!) + Math.min(0, out[a]!) - grow[a]!
      const till = (a: number) => Math.max(p[a]!, q[a]!) + Math.max(0, out[a]!) + grow[a]!
      const z0 = from(2)
      const z1 = till(2)
      if (z1 < floor) return
      const i1 = Math.min(nu - 1, Math.floor((till(0) - ou) / REACH_CELL))
      const j1 = Math.min(nv - 1, Math.floor((till(1) - ov) / REACH_CELL))
      for (let j = Math.max(0, Math.floor((from(1) - ov) / REACH_CELL)); j <= j1; j++)
        for (let i = Math.max(0, Math.floor((from(0) - ou) / REACH_CELL)); i <= i1; i++) {
          const k = j * nu + i
          if (!straight || z1 >= top) down[k] = Math.min(down[k]!, z0)
          else if (z0 <= lo[2]!) up[k] = Math.max(up[k]!, z1)
          else {
            low[k] = Math.min(low[k]!, z0)
            high[k] = Math.max(high[k]!, z1)
          }
        }
    }
    const path = (a: Vec3, m: MovePath, n: number) => {
      const at = n > 1 ? along(a, m) : undefined
      let p = point(a)
      for (let k = 1; k <= n; k++) {
        const q = point(at === undefined || k === n ? m.to : at(k / n))
        mark(p, q)
        p = q
      }
    }
    // one axis, upright in both frames: a point's X/Y is then the same at every Z
    const upright = [f, to].every(
      (g) => g.u[2] === 0 && g.v[2] === 0 && g.n[0] === 0 && g.n[1] === 0 && Math.abs(g.n[2]) === 1,
    )
    // whether every shallower copy of a path of this lowest Z marks the same kind of cell, no deeper
    const covers = (z: number): boolean => {
      const w = point([0, 0, z])[2]!
      return out[2]! > 0
        ? w + out[2]! + grow[2]! >= Math.max(top, floor) + SAME_Z
        : w + grow[2]! < top - SAME_Z && w + out[2]! - grow[2]! <= lo[2]! - SAME_Z
    }
    const made: Body = {
      radius,
      frame: f,
      drill: (p, q) => mark(point(p), point(q)),
      path,
      repeats: upright ? new Repeats(path, covers) : undefined,
    }
    bodies.push(made)
    return made
  }
  for (const { toolpath, radius, frame } of cuts) {
    if (stop?.() === true) return undefined
    const body = bodyOf(radius, frame)
    let pos: Vec3 | undefined
    for (const p of toolpath.passes)
      for (const m of p.moves) {
        if (m.kind === 'drill') {
          body.drill([m.at[0], m.at[1], m.bottom], [m.at[0], m.at[1], m.top])
        } else if (pos !== undefined && m.kind !== 'rapid' && m.kind !== 'dwell') {
          if (body.repeats === undefined) body.path(pos, m, reachSteps(pos, m))
          else body.repeats.add(pos, m)
        }
        pos = moveEnd(m)
      }
  }
  for (const b of bodies) b.repeats?.end()
  return { down, up, low, high }
}

/** Marks a move from `from` in `n` steps. */
type MarkPath = (from: Vec3, m: MovePath, n: number) => void

/** The cutting body of earlier cuts: tools of one radius in one frame mark alike. */
interface Body {
  readonly radius: number
  readonly frame: SetupFrame
  readonly drill: (bottom: Vec3, top: Vec3) => void
  readonly path: MarkPath
  readonly repeats: Repeats | undefined
}

const sameFrame = (a: SetupFrame, b: SetupFrame): boolean =>
  (['origin', 'u', 'v', 'n'] as const).every((k) => a[k].every((x, i) => x === b[k][i]))

/**
 * The steps an earlier move is marked in: at most 4 mm and, on an arc, 0.2 rad: its sagitta
 * (≤ 0.005 r and ≤ 2 / r mm) stays within the slack.
 */
const reachSteps = (from: Vec3, m: LineMove | ArcMove): number => {
  const turn = m.kind === 'arc' ? Math.abs(arcSweep(from, m)) / 0.2 : 1
  return Math.max(1, Math.ceil(Math.max(feedLength(from, m) / REACH_STEP, turn)))
}

/** Two moves of a shape are compared only this far (mm) apart in Z: far above any rounding. */
const SAME_Z = 1e-9

/** The deepest move met of one shape in X/Y and one number of steps. */
interface Shape {
  readonly m: LineMove | ArcMove
  readonly ax: number
  readonly ay: number
  /** An arc's length in X/Y (mm) and its turn in steps. */
  readonly flat: number
  readonly turn: number
  readonly n: number
  /** The Z at its start and end. */
  za: number
  zb: number
  readonly next: Shape | undefined
}

/**
 * The moves of one body by their shape in X/Y. In an upright frame every step of a deeper copy
 * covers the same cells as the shallower one's and reaches further into the stock, so the shallower
 * one changes nothing: only the deepest is marked, at the `end`. Moves that cross in Z are marked
 * one by one.
 */
class Repeats {
  private readonly shapes = new Map<number, Shape>()
  private readonly f = new Float64Array(6)
  private readonly i = new Int32Array(this.f.buffer)

  constructor(
    private readonly mark: MarkPath,
    private readonly covers: (z: number) => boolean,
  ) {}

  add(from: Vec3, m: LineMove | ArcMove): void {
    const key = this.key(from, m)
    const first = this.shapes.get(key)
    let flat: number | undefined
    let turn = 1
    for (let s = first; s !== undefined; s = s.next) {
      if (s.ax !== from[0] || s.ay !== from[1] || !sameEnd(s.m, m)) continue
      ;({ flat, turn } = s)
      if (s.n !== this.steps(from, m, flat, turn)) continue
      this.deepest(s, from, m)
      return
    }
    if (flat === undefined && m.kind === 'arc') {
      const sweep = Math.abs(arcSweep(from, m))
      flat = Math.hypot(from[0] - m.center[0], from[1] - m.center[1]) * sweep
      turn = sweep / 0.2
    }
    flat ??= 0
    this.shapes.set(key, {
      m,
      ax: from[0],
      ay: from[1],
      flat,
      turn,
      n: this.steps(from, m, flat, turn),
      za: from[2],
      zb: m.to[2],
      next: first,
    })
  }

  /** Marks the deepest move of each shape. */
  end(): void {
    for (const first of this.shapes.values())
      for (let s: Shape | undefined = first; s !== undefined; s = s.next)
        this.mark([s.ax, s.ay, s.za], atEnd(s.m, s.zb), s.n)
  }

  private deepest(s: Shape, from: Vec3, m: LineMove | ArcMove): void {
    const [a, b] = [from[2] - s.za, m.to[2] - s.zb]
    if (a === 0 && b === 0) return
    if (a >= SAME_Z && b >= SAME_Z && this.covers(Math.min(s.za, s.zb))) return
    if (a <= -SAME_Z && b <= -SAME_Z && this.covers(Math.min(from[2], m.to[2]))) {
      s.za = from[2]
      s.zb = m.to[2]
    } else this.mark(from, m, s.n)
  }

  /** `reachSteps`, an arc's sweep known. */
  private steps(from: Vec3, m: LineMove | ArcMove, flat: number, turn: number): number {
    const length = m.kind === 'line' ? feedLength(from, m) : Math.hypot(flat, m.to[2] - from[2])
    return Math.max(1, Math.ceil(Math.max(length / REACH_STEP, turn)))
  }

  private key(from: Vec3, m: LineMove | ArcMove): number {
    const { f, i } = this
    f[0] = from[0]
    f[1] = from[1]
    f[2] = m.to[0]
    f[3] = m.to[1]
    f[4] = m.kind === 'arc' ? m.center[0] : 0
    f[5] = m.kind === 'arc' ? m.center[1] : 0
    let h = m.kind === 'line' ? 1 : m.cw ? 2 : 3
    for (let k = 0; k < i.length; k++) {
      h = Math.imul(h ^ i[k]!, 0x9e3779b1)
      h ^= h >>> 15
    }
    return h
  }
}

/** Whether two moves from one point run the same way in X/Y. */
const sameEnd = (a: LineMove | ArcMove, b: LineMove | ArcMove): boolean =>
  a.to[0] === b.to[0] &&
  a.to[1] === b.to[1] &&
  (a.kind === 'arc'
    ? b.kind === 'arc' &&
      a.cw === b.cw &&
      a.center[0] === b.center[0] &&
      a.center[1] === b.center[1]
    : b.kind === 'line')

/** The move ending at `z` instead. */
const atEnd = (m: LineMove | ArcMove, z: number): MovePath => {
  const to: Vec3 = [m.to[0], m.to[1], z]
  return m.kind === 'line' ? { kind: 'line', to } : { kind: 'arc', to, center: m.center, cw: m.cw }
}

/**
 * Whether `trimAir` can find a span at all (the second early-out, before any truth is swept): per
 * grid cell how far down from the stock's top the earlier cuts can have opened it, each cut taken as
 * the box of the tool's body. A piece can be air only when, under its middle and round it at the
 * tool's radius + margin, that reaches below the tip's margin. As in `trimAir`, any of `readings`
 * proves a piece, so a run may join pieces of several. Every bound errs towards air, so `false` is
 * certain: the trim would return the toolpath as it is.
 */
export function mayHoldAir(
  tp: Toolpath,
  toolRadius: number,
  readings: readonly EarlierReading[],
  to: SetupFrame,
  stock: StockBox,
  region: TrimBox,
  opts: {
    /** Any single point of the path, not a span: whether the readings can prove a chord either. */
    readonly point?: boolean
    /** Asked per earlier toolpath: whether to give up (an aborted task); the answer is then `true`. */
    readonly stop?: () => boolean
  } = {},
): boolean {
  const grid = reachGrid(to, stock, region)
  if (grid === undefined) return false
  const { lo, hi, ou, ov, nu, nv } = grid
  const airs: ((p: Vec3) => boolean)[] = []
  for (const { cuts, margin } of readings) {
    const reach = earlierReach(cuts, grid, to, stock, region.lo[2], opts.stop)
    if (reach === undefined) return true
    const { down, up, low, high } = reach
    const open = (x: number, y: number, z: number, inside: boolean): boolean => {
      const out = x < lo[0]! || y < lo[1]! || x > hi[0]! || y > hi[1]!
      if (out) return !inside
      const i = Math.min(nu - 1, Math.max(0, Math.floor((x - ou) / REACH_CELL)))
      const j = Math.min(nv - 1, Math.max(0, Math.floor((y - ov) / REACH_CELL)))
      // the column open from the stock's top down
      const k = j * nu + i
      let open = down[k]!
      if (high[k]! >= open) open = Math.min(open, low[k]!)
      if (up[k]! >= open) open = Number.NEGATIVE_INFINITY
      return open <= z - margin.z
    }
    const r = toolRadius + margin.xy
    const round = Array.from({ length: 16 }, (_, k) => [
      r * Math.cos((k * Math.PI) / 8),
      r * Math.sin((k * Math.PI) / 8),
    ])
    airs.push(
      ([x, y, z]) =>
        open(x, y, z, true) && round.every(([dx, dy]) => open(x + dx!, y + dy!, z, false)),
    )
  }
  const air = (p: Vec3): boolean => airs.some((a) => a(p))
  const least = Math.max(TRIM_MIN, toolRadius) - 1e-6
  let pos: Vec3 | undefined
  for (const p of tp.passes) {
    let run = 0
    for (const m of p.moves) {
      const from = pos
      pos = moveEnd(m)
      if (!trimmablePass(p)) continue
      const len =
        from === undefined || (m.kind !== 'line' && m.kind !== 'arc') ? 0 : feedLength(from, m)
      if (
        from === undefined ||
        (m.kind !== 'line' && m.kind !== 'arc') ||
        !TRIMMABLE.has(m.role) ||
        !(len > 1e-9) ||
        descends(from, m)
      ) {
        run = 0
        continue
      }
      // `split`'s pieces
      const n = Math.max(1, Math.ceil(len / TRIM_STEP - 1e-9))
      const at = along(from, m)
      if (opts.point === true) {
        for (let k = 0; k <= n; k++) if (air(at(k / n))) return true
        continue
      }
      for (let k = 0; k < n; k++) {
        const [x, y] = at((k + 0.5) / n)
        // (a piece is read at its lower end)
        const z = Math.min(at(k / n)[2], at((k + 1) / n)[2])
        if (air([x, y, z])) {
          run += len / n
          if (run >= least) return true
        } else run = 0
      }
    }
  }
  return false
}

/**
 * Whether an earlier toolpath (moves in its WCS `from`; both frames in the stock frame) can have
 * removed material inside `region` (in the WCS `to`): per fed move the box of the tool's body (the
 * tip's path and that path pushed out along the tool axis past the stock, grown by the radius),
 * clipped to the stock box, its corners in `to`. Rapids are left out. Leaving an operation out of
 * the truth only leaves material in it: the trim finds less air, never more.
 */
export function removalTouches(
  tp: Toolpath,
  radius: number,
  from: SetupFrame,
  to: SetupFrame,
  stock: StockBox,
  region: TrimBox,
): boolean {
  const L = Math.hypot(stock.length, stock.width, stock.thickness)
  const S = [stock.length, stock.width, stock.thickness]
  const toStock = (p: readonly number[]): number[] => {
    const { origin: o, u, v, n } = from
    return [0, 1, 2].map((a) => o[a]! + p[0]! * u[a]! + p[1]! * v[a]! + p[2]! * n[a]!)
  }
  const touches = (pts: readonly (readonly number[])[], r: number): boolean => {
    const lo = [Infinity, Infinity, Infinity]
    const hi = [-Infinity, -Infinity, -Infinity]
    for (const p of pts)
      for (const q of [p, [p[0]!, p[1]!, p[2]! + L]]) {
        const s = toStock(q)
        for (let a = 0; a < 3; a++) {
          lo[a] = Math.min(lo[a]!, s[a]! - r)
          hi[a] = Math.max(hi[a]!, s[a]! + r)
        }
      }
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.max(lo[a]!, 0)
      hi[a] = Math.min(hi[a]!, S[a]!)
      if (lo[a]! > hi[a]!) return false
    }
    const blo = [Infinity, Infinity, Infinity]
    const bhi = [-Infinity, -Infinity, -Infinity]
    for (let k = 0; k < 8; k++) {
      const d = [
        (k & 1 ? hi[0]! : lo[0]!) - to.origin[0],
        (k & 2 ? hi[1]! : lo[1]!) - to.origin[1],
        (k & 4 ? hi[2]! : lo[2]!) - to.origin[2],
      ]
      const w = [to.u, to.v, to.n].map((e) => d[0]! * e[0] + d[1]! * e[1] + d[2]! * e[2])
      for (let a = 0; a < 3; a++) {
        blo[a] = Math.min(blo[a]!, w[a]!)
        bhi[a] = Math.max(bhi[a]!, w[a]!)
      }
    }
    for (let a = 0; a < 3; a++) if (bhi[a]! < region.lo[a]! || blo[a]! > region.hi[a]!) return false
    return true
  }
  let pos: Vec3 | undefined
  for (const p of tp.passes)
    for (const m of p.moves) {
      if (m.kind === 'drill') {
        const pts = [
          [m.at[0], m.at[1], m.bottom],
          [m.at[0], m.at[1], m.top],
        ]
        if (touches(pts, radius)) return true
        continue
      }
      if (pos !== undefined && m.kind === 'line' && touches([pos, m.to], radius)) return true
      if (pos !== undefined && m.kind === 'arc') {
        const r = Math.hypot(m.to[0] - m.center[0], m.to[1] - m.center[1])
        if (touches([pos, m.to, [m.center[0], m.center[1], m.to[2]]], radius + r)) return true
      }
      pos = m.to
    }
  return false
}
