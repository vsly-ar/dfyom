/**
 * Air-cut trimming (stock model SM-13, the optimiser's first step): the fed moves of a facing's or
 * pocket's offset clearing that the truth before the operation proves are air become links. A
 * stretch is air when the highest material (the `upper` field in the toolpath's frame, at or above
 * the truth) over the capsule of radius R + `AIR_MARGIN_XY` + a cell round its path lies at least
 * `AIR_MARGIN_Z` below its lower end; off the stock's footprint is never air. A span of air
 * pieces is re-linked by one straight stay-down link when that chord is air too (and the holder's
 * parts clear the truth along it), else along its own path, at the link feed (the machine's X/Y
 * maximum, never below the span's feed). The untrimmed toolpath is kept unless its time drops.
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

/** Material at least this far (mm) beside the tool's radius: the travel margin. */
export const AIR_MARGIN_XY = 1
/** Material at least this far (mm) below the tip: the rework margin (a Z zero set differently). */
export const AIR_MARGIN_Z = REWORK_MARGIN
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

/** The point at fraction `t` of a move from `from`. */
function pointAt(from: Vec3, m: LineMove | ArcMove, t: number): Vec3 {
  if (m.kind === 'line') return lerp(from, m.to, t)
  const s = arcSweep(from, m)
  const r = Math.hypot(from[0] - m.center[0], from[1] - m.center[1])
  const a = Math.atan2(from[1] - m.center[1], from[0] - m.center[0]) + s * t
  return [
    m.center[0] + r * Math.cos(a),
    m.center[1] + r * Math.sin(a),
    from[2] + (m.to[2] - from[2]) * t,
  ]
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
  constructor(
    private readonly s: ClearanceSurface,
    private readonly raw: ClearanceSurface,
    private readonly radius: number,
    private readonly holding: TrimWorkholding | undefined,
    private readonly envelope: readonly ClearanceSegment[] = [],
  ) {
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
      this.clear(this.s, a, b, this.radius + sag, z - AIR_MARGIN_Z, true) &&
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
      this.clear(this.raw, a, b, p.radius + HOLDER_STOCK_MARGIN, z + p.zFrom - AIR_MARGIN_Z, false),
    )
  }
}

/** The pieces of a trimmable move: steps of at most `TRIM_STEP`, each read for air. */
function split(from: Vec3, m: LineMove | ArcMove, test: AirTest): Piece[] {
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
    const air = sag <= ARC_SAG && test.air(a, b, sag)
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
  const { material, raw } = trimSurfaces(opts.field, opts.stock)
  const R = opts.tool.diameter / 2
  const test = new AirTest(
    material,
    raw,
    R + AIR_MARGIN_XY + material.cell,
    opts.workholding,
    opts.envelope,
  )
  const least = Math.max(TRIM_MIN, R)
  let pos: Vec3 | undefined
  let length = 0
  let spans = 0
  const passes = tp.passes.map((p): Pass => {
    if (!trimmablePass(p)) {
      for (const m of p.moves) pos = moveEnd(m)
      return p
    }
    // the moves, the trimmable ones split into pieces
    const entries: Entry[] = []
    for (const m of p.moves) {
      if (
        pos !== undefined &&
        (m.kind === 'line' || m.kind === 'arc') &&
        TRIMMABLE.has(m.role) &&
        feedLength(pos, m) > 1e-9
      )
        entries.push({ kind: 'split', move: m, from: pos, pieces: split(pos, m, test) })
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
          out.push(...relink(run, entries, test, opts))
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

/** A span's link: one straight chord when it is air, else its own pieces as links. */
function relink(
  run: readonly { e: number; k: number }[],
  entries: readonly Entry[],
  test: AirTest,
  opts: AirTrimOptions,
): Move[] {
  const pieces = run.map((x) => {
    const it = entries[x.e] as Item
    // the piece's start: the item's start or the end of the piece before it
    const from = x.k === 0 ? it.from : it.pieces[x.k - 1]!.to
    return { it, pc: it.pieces[x.k]!, from }
  })
  const feed = Math.max(
    ...pieces.map((q) => q.it.move.feed),
    opts.maxFeed ?? Number.NEGATIVE_INFINITY,
  )
  const start = pieces[0]!.from
  const end = pieces.at(-1)!.pc.to
  const path = pieces.reduce((s, q) => s + q.pc.length, 0)
  const chord = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2])
  if (
    chord < path - 1e-6 &&
    test.air(start, end) &&
    (opts.envelope === undefined || test.envelopeClear(start, end, opts.envelope))
  )
    return [{ kind: 'line', to: end, feed, role: 'link' }]
  return pieces.map(({ it, pc }): Move => {
    const m = it.move
    return m.kind === 'line'
      ? { kind: 'line', to: pc.to, feed, role: 'link' }
      : { kind: 'arc', to: pc.to, center: m.center, cw: m.cw, feed, role: 'link' }
  })
}

/** An axis-aligned box (mm). */
export interface TrimBox {
  readonly lo: Vec3
  readonly hi: Vec3
}

/**
 * Where a trim could find air (the early-out, before any truth is built): the box of the
 * trimmable passes' fed moves in their WCS, grown by `reach` in X/Y and by `AIR_MARGIN_Z` + 1
 * below, open upwards. Undefined: nothing to trim. `every`: of all its passes (what an operation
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
  return { lo: [lo[0], lo[1], lo[2] - AIR_MARGIN_Z - 1], hi: [hi[0], hi[1], Infinity] }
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
