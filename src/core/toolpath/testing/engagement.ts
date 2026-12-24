/**
 * Engagement oracle (adaptive clearing AC0): replays a toolpath's moves through an independent
 * material model and measures the **engagement angle** φ of the tool at points along every move
 * (the arc of the tool's periphery on material, in degrees; a straight cut at width a_e gives
 * φ = acos(1 − 2·a_e/D), a slot 180°). Test-only and headless; independent of every generator.
 * Doc: docs/research/2026-12-07-adaptive-ac0-baseline.md, docs/plans/proposal-adaptive-clearing.md#testing
 *
 * Material is a height per point (the stock top `top` inside `bounds`, air outside); a point
 * counts as material for a tool whose flat bottom is at z when its height is above z. Before the
 * tool is moved to each sample point the periphery circle is tested at `angleStep` and the
 * engaged share recorded; then the material the tool covers there is removed. Flat end mills only.
 *
 * Two models answer the same questions (ACQ11):
 * - `rasterMaterial`: a height map at `cell`; each sample stamps only the crescent the disc newly
 *   covers, after a short lag in which the last samples' discs are tested exactly. Error: the
 *   probe step plus ≈ cell/√2 in position where a probe point meets an older cut's edge.
 * - `polygonMaterial`: the cleared area per Z as CavalierContours regions (a move's swept band
 *   from `offsetPath`, united per move) plus the current move's partial sweep analytically. Exact
 *   up to the angle step for level moves; a ramp is united at its upper Z (never over-clears).
 */
import type { Vec2, Vec3 } from '../../geometry/model'
import type { Region } from '../../geometry/2d/model'
import type { Region2dPort } from '../../geometry/2d/port'
import { ROLE_CLASS, type MoveRole, type MoveRoleClass, type Toolpath } from '../model'
import type { Seg } from '../path'
import { segLength, segPoint } from '../path'
import { arcSweep } from '../stats'
import { steps, type Step } from './oracles'

const Z_EPS = 1e-4

/**
 * The polygon model's probe inset (mm): engagement counts material at least this deep inside the
 * periphery, so a circle grazing an older cut's edge (a ring closing on itself, a tool leaving the
 * cleared disc it entered by) does not count a zero-width sliver.
 */
export const PROBE_INSET = 0.01

export interface Bounds {
  readonly min: Vec2
  readonly max: Vec2
}

/** The material the oracle cuts. */
export interface MaterialModel {
  /** The periphery radius the circle is tested at (the raster's is inset, see its doc). */
  readonly probeRadius: number
  /** A new move starts: `seg` in XY, Z from `z0` to `z1`. */
  begin(seg: Seg, z0: number, z1: number): void
  /** Whether material lies above `z` at `p` (the current move counts up to the last `cut`). */
  material(p: Vec2, z: number): boolean
  /** The tool's flat bottom reached fraction `u` of the move, at `at`: remove what it covers. */
  cut(u: number, at: Vec3): void
  /** The move is done. */
  end(): void
}

// ------------------------------------------------------------------ raster

/**
 * A height map at `cell` over `bounds` (cell centres at (i + ½)·cell). A stamp lowers the cells
 * whose centres lie within R; at the same Z as the stamp before it only the cells outside that
 * disc (the crescent), row by row.
 *
 * The probe circle is inset by δ = cell/√2, so a probe point inside an older disc always falls in
 * a stamped cell (a path that comes back to where it was, as a ring closing on itself, reads 0,
 * not the half of the probes whose cells straddle the old disc's edge). Stamps lag the tool by
 * `lag` mm of path: the most recent samples' discs are tested exactly, at the probe radius, before
 * the map. Without the lag a probe point beside the tool, a fraction of a cell outside the previous
 * sample's disc, would fall in a cell that disc stamped (a slot read ≈ 145° at a 0.02 mm cell and
 * a 0.05 mm step). With it the map is read only where a stamped disc's edge is at least
 * lag²/2R − δ outside the probe circle; the default lag 2·√(2·R·cell) makes that ≈ 3 cells. The
 * inset reads a straight cut ≈ δ/(R·sin φ) rad low (0.2° at 60°, R 3, cell 0.02).
 */
export function rasterMaterial(opts: {
  readonly radius: number
  readonly bounds: Bounds
  readonly cell: number
  readonly top?: number
  readonly lag?: number
  /** SM-8: the heights to start from (an earlier tool's `heights()` on the same grid). */
  readonly initial?: Float32Array
}): MaterialModel & { readonly cells: number; heights(): Float32Array } {
  const { radius: R, bounds, cell } = opts
  const top = opts.top ?? 0
  const lag = opts.lag ?? 2 * Math.sqrt(2 * R * cell)
  const nu = Math.max(1, Math.ceil((bounds.max[0] - bounds.min[0]) / cell))
  const nv = Math.max(1, Math.ceil((bounds.max[1] - bounds.min[1]) / cell))
  const h = new Float32Array(nu * nv).fill(top)
  if (opts.initial !== undefined) {
    if (opts.initial.length !== h.length) throw new Error('rasterMaterial: initial grid differs')
    h.set(opts.initial)
  }
  const x0 = bounds.min[0]
  const y0 = bounds.min[1]
  const probe = R - cell / Math.SQRT2
  const P2 = probe * probe
  let prev: Vec3 | undefined
  /** Recent sample centres not yet stamped, oldest first, with the path length from each to the next. */
  const recent: Vec3[] = []
  const gaps: number[] = []
  let recentLength = 0

  /** Index range [a, b] of cells in row `j` whose centres lie within R of (cx, cy); a > b: none. */
  const span = (cx: number, cy: number, j: number): [number, number] => {
    const dy = y0 + (j + 0.5) * cell - cy
    const w2 = R * R - dy * dy
    if (w2 < 0) return [1, 0]
    const w = Math.sqrt(w2)
    const a = Math.max(0, Math.ceil((cx - w - x0) / cell - 0.5))
    const b = Math.min(nu - 1, Math.floor((cx + w - x0) / cell - 0.5))
    return [a, b]
  }
  const fill = (j: number, a: number, b: number, z: number) => {
    const row = j * nu
    for (let i = a; i <= b; i++) if (h[row + i]! > z) h[row + i] = z
  }
  const stamp = (at: Vec3) => {
    const [cx, cy, z] = at
    if (z >= top) {
      prev = undefined
      return
    }
    const j0 = Math.max(0, Math.ceil((cy - R - y0) / cell - 0.5))
    const j1 = Math.min(nv - 1, Math.floor((cy + R - y0) / cell - 0.5))
    const crescent = prev !== undefined && Math.abs(prev[2] - z) < 1e-9
    for (let j = j0; j <= j1; j++) {
      const [a, b] = span(cx, cy, j)
      if (a > b) continue
      if (!crescent) {
        fill(j, a, b, z)
        continue
      }
      const [pa, pb] = span(prev![0], prev![1], j)
      if (pa > pb || pb < a || pa > b) fill(j, a, b, z)
      else {
        if (a < pa) fill(j, a, pa - 1, z)
        if (b > pb) fill(j, pb + 1, b, z)
      }
    }
    prev = at
  }
  return {
    cells: nu * nv,
    /** The heights with every sample stamped (the lag flushed): the material the cut left. */
    heights: () => {
      while (recent.length > 0) stamp(recent.shift()!)
      gaps.length = 0
      recentLength = 0
      return h.slice()
    },
    probeRadius: probe,
    begin: () => {},
    material: (p, z) => {
      // the map first: most probe points are in the air there, and need no look at the lag's discs
      const i = Math.floor((p[0] - x0) / cell)
      const j = Math.floor((p[1] - y0) / cell)
      if (i < 0 || j < 0 || i >= nu || j >= nv) return false
      if (!(h[j * nu + i]! > z + Z_EPS)) return false
      for (let k = recent.length - 1; k >= 0; k--) {
        const q = recent[k]!
        if (q[2] > z + Z_EPS) continue
        const dx = p[0] - q[0]
        const dy = p[1] - q[1]
        if (dx * dx + dy * dy <= P2) return false
      }
      return true
    },
    cut: (_u, at) => {
      const last = recent.at(-1)
      if (last !== undefined) {
        const g = Math.hypot(at[0] - last[0], at[1] - last[1], at[2] - last[2])
        gaps.push(g)
        recentLength += g
      }
      recent.push(at)
      while (recent.length > 1 && recentLength - gaps[0]! >= lag) {
        recentLength -= gaps.shift()!
        stamp(recent.shift()!)
      }
    },
    end: () => {},
  }
}

// ------------------------------------------------------------------ polygons

/** Distance from `p` to the part of `seg` between fractions 0 and `u`. */
function distanceToPartial(seg: Seg, u: number, p: Vec2): number {
  if (seg.kind === 'line') {
    const b = segPoint(seg, u)
    const dx = b[0] - seg.from[0]
    const dy = b[1] - seg.from[1]
    const l2 = dx * dx + dy * dy
    const t =
      l2 === 0
        ? 0
        : Math.max(0, Math.min(1, ((p[0] - seg.from[0]) * dx + (p[1] - seg.from[1]) * dy) / l2))
    return Math.hypot(p[0] - seg.from[0] - t * dx, p[1] - seg.from[1] - t * dy)
  }
  const sweep = seg.sweep * u
  const a = Math.atan2(p[1] - seg.center[1], p[0] - seg.center[0])
  // the angle of p measured from the start in the sweep's direction, in [0, 2π)
  let d = (a - seg.start) * Math.sign(sweep || 1)
  d = ((d % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
  if (d <= Math.abs(sweep))
    return Math.abs(Math.hypot(p[0] - seg.center[0], p[1] - seg.center[1]) - seg.radius)
  const e0 = segPoint(seg, 0)
  const e1 = segPoint(seg, u)
  return Math.min(Math.hypot(p[0] - e0[0], p[1] - e0[1]), Math.hypot(p[0] - e1[0], p[1] - e1[1]))
}

/**
 * The cleared area as one CavalierContours region per Z the tool bottom stood at (rounded to
 * 1 µm): each finished move's swept band (`offsetPath(seg, R)`, a plunge's disc) is united into
 * its Z's region once `lag` mm of later moves have passed. A point is material when it lies inside
 * `bounds`, in no region at or below the query Z, and not within the probe radius of the current
 * (level) move's swept part or of a finished move still in the lag. The lag and the inset play the
 * raster's roles (see `rasterMaterial`), so both models answer the same question.
 */
export function polygonMaterial(opts: {
  readonly radius: number
  readonly bounds: Bounds
  readonly port: Region2dPort
  readonly top?: number
  /** Probe circle inset (mm, default `PROBE_INSET`); the raster's is cell/√2. */
  readonly inset?: number
  /** Path length (mm) a finished move stays exact before it is united (default 2·√(2·R·inset)). */
  readonly lag?: number
}): MaterialModel & { readonly unions: () => number } {
  const { radius: R, bounds, port } = opts
  const top = opts.top ?? 0
  const inset = opts.inset ?? PROBE_INSET
  const probe = R - inset
  const lag = opts.lag ?? 2 * Math.sqrt(2 * R * inset)
  const levels: { z: number; region: Region }[] = []
  let unions = 0
  let seg: Seg | undefined
  let z0 = 0
  let z1 = 0
  let u = 0
  /** Finished moves not yet united (tested exactly at the probe radius, as the raster's lag). */
  const pending: { seg: Seg; z: number; length: number }[] = []
  let pendingLength = 0
  const unite = (s: Seg, z: number) => {
    const c = segPoint(s, 1)
    const e: Vec2 = [c[0] + R, c[1]]
    const w: Vec2 = [c[0] - R, c[1]]
    const band =
      segLength(s) < 1e-6
        ? port.normalise([
            {
              elements: [
                { kind: 'arc', a: e, b: w, centre: c, ccw: true },
                { kind: 'arc', a: w, b: e, centre: c, ccw: true },
              ],
            },
          ])
        : port.offsetPath({ elements: [toElement(s)] }, R)
    if (band.isErr()) return
    unions++
    const level = levels.find((l) => l.z === z)
    if (level === undefined) {
      levels.push({ z, region: band.unwrap() })
      return
    }
    const merged = port.union(level.region, band.unwrap())
    if (merged.isOk()) level.region = merged.unwrap()
  }
  const toElement = (s: Seg) => {
    const a = segPoint(s, 0)
    const b = segPoint(s, 1)
    return s.kind === 'line'
      ? { kind: 'line' as const, a, b }
      : { kind: 'arc' as const, a, b, centre: s.center, ccw: s.sweep > 0 }
  }
  return {
    probeRadius: probe,
    unions: () => unions,
    begin: (s, a, b) => {
      seg = s
      z0 = a
      z1 = b
      u = 0
    },
    material: (p, z) => {
      if (
        p[0] < bounds.min[0] ||
        p[1] < bounds.min[1] ||
        p[0] > bounds.max[0] ||
        p[1] > bounds.max[1]
      )
        return false
      if (top <= z + Z_EPS) return false
      if (seg !== undefined && u > 0 && Math.abs(z1 - z0) < 1e-9 && z0 <= z + Z_EPS)
        if (distanceToPartial(seg, u, p) <= probe) return false
      for (const m of pending)
        if (m.z <= z + Z_EPS && distanceToPartial(m.seg, 1, p) <= probe) return false
      for (const l of levels) if (l.z <= z + Z_EPS && port.contains(l.region, p)) return false
      return true
    },
    cut: (frac) => {
      u = frac
    },
    end: () => {
      if (seg === undefined) return
      const s = seg
      seg = undefined
      // a plunge leaves its disc at its bottom, any other move its swept band at its upper Z (a
      // ramp: never more than it cut)
      const plunged = segLength(s) < 1e-6
      const z = Math.round((plunged ? Math.min(z0, z1) : Math.max(z0, z1)) * 1e6) / 1e6
      if (z >= top - Z_EPS) return
      pending.push({ seg: s, z, length: segLength(s) })
      pendingLength += segLength(s)
      while (pending.length > 1 && pendingLength - pending[0]!.length >= lag) {
        const first = pending.shift()!
        pendingLength -= first.length
        unite(first.seg, first.z)
      }
    },
  }
}

// ------------------------------------------------------------------ measuring

export interface EngagementOptions {
  /** Distance between samples along a move (mm, default 0.05). */
  readonly step?: number
  /** Angle between probe points on the periphery (degrees, default 1). */
  readonly angleStep?: number
}

/** One fed move's engagement. */
export interface MoveEngagement {
  readonly pass: number
  /** Index into `steps(toolpath)`. */
  readonly step: number
  readonly role: MoveRole
  readonly roleClass: MoveRoleClass
  readonly z: number
  readonly length: number
  /** Largest and mean φ over the move's samples (degrees). */
  readonly maxDeg: number
  readonly meanDeg: number
  /** Where the largest φ was measured. */
  readonly at: Vec3
}

/** Every sample: tool position, φ (degrees) and the index of its move in `moves`. */
export interface EngagementSamples {
  readonly x: Float64Array
  readonly y: Float64Array
  readonly z: Float64Array
  readonly deg: Float32Array
  readonly move: Int32Array
  readonly count: number
}

export interface EngagementResult {
  readonly moves: readonly MoveEngagement[]
  readonly samples: EngagementSamples
  /** Rapids that met material (a crash in a real cut). */
  readonly rapidsInMaterial: number
}

function stepSeg(s: Step): Seg {
  const { from, move: m } = s
  if (m.kind !== 'arc') return { kind: 'line', from: [from[0], from[1]], to: [m.to[0], m.to[1]] }
  return {
    kind: 'arc',
    center: m.center,
    radius: Math.hypot(from[0] - m.center[0], from[1] - m.center[1]),
    start: Math.atan2(from[1] - m.center[1], from[0] - m.center[0]),
    sweep: arcSweep(from, m),
  }
}

/** Measure every move of `toolpath` (in order, drill cycles expanded) against `model`. */
export function measureEngagement(
  toolpath: Toolpath,
  model: MaterialModel,
  opts: EngagementOptions = {},
): EngagementResult {
  const step = opts.step ?? 0.05
  const angleStep = opts.angleStep ?? 1
  const nAngles = Math.round(360 / angleStep)
  const r = model.probeRadius
  const cos = Float64Array.from(
    { length: nAngles },
    (_, k) => r * Math.cos(((k + 0.5) * 2 * Math.PI) / nAngles),
  )
  const sin = Float64Array.from(
    { length: nAngles },
    (_, k) => r * Math.sin(((k + 0.5) * 2 * Math.PI) / nAngles),
  )
  const list = steps(toolpath)
  const moves: MoveEngagement[] = []
  let cap = 1 << 16
  let x = new Float64Array(cap)
  let y = new Float64Array(cap)
  let zs = new Float64Array(cap)
  let deg = new Float32Array(cap)
  let mv = new Int32Array(cap)
  let count = 0
  let rapidsInMaterial = 0
  const push = (p: Vec3, d: number, m: number) => {
    if (count === cap) {
      cap *= 2
      const grow = <T extends Float64Array | Float32Array | Int32Array>(
        a: T,
        make: (n: number) => T,
      ): T => {
        const b = make(cap)
        b.set(a)
        return b
      }
      x = grow(x, (n) => new Float64Array(n))
      y = grow(y, (n) => new Float64Array(n))
      zs = grow(zs, (n) => new Float64Array(n))
      deg = grow(deg, (n) => new Float32Array(n))
      mv = grow(mv, (n) => new Int32Array(n))
    }
    x[count] = p[0]
    y[count] = p[1]
    zs[count] = p[2]
    deg[count] = d
    mv[count] = m
    count++
  }
  const engaged = (c: Vec3): number => {
    let n = 0
    for (let k = 0; k < nAngles; k++)
      if (model.material([c[0] + cos[k]!, c[1] + sin[k]!], c[2])) n++
    return n * angleStep
  }

  list.forEach((s, index) => {
    const seg = stepSeg(s)
    const { from, move: m } = s
    const lenXY = segLength(seg)
    const len = Math.max(lenXY, Math.abs(m.to[2] - from[2]))
    const n = Math.max(1, Math.ceil(len / step))
    model.begin(seg, from[2], m.to[2])
    const fed = m.kind !== 'rapid'
    const moveIndex = moves.length
    let max = 0
    let sum = 0
    let at: Vec3 = m.to
    let rapidHit = false
    for (let k = 1; k <= n; k++) {
      const u = k / n
      const xy = segPoint(seg, u)
      const p: Vec3 = [xy[0], xy[1], from[2] + (m.to[2] - from[2]) * u]
      const d = engaged(p)
      if (fed) {
        push(p, d, moveIndex)
        sum += d
        if (d > max) {
          max = d
          at = p
        }
      } else if (d > 0) rapidHit = true
      model.cut(u, p)
    }
    model.end()
    if (rapidHit) rapidsInMaterial++
    if (!fed) return
    moves.push({
      pass: s.pass,
      step: index,
      role: m.role,
      roleClass: ROLE_CLASS[m.role],
      z: Math.min(from[2], m.to[2]),
      length: Math.hypot(lenXY, m.to[2] - from[2]),
      maxDeg: max,
      meanDeg: sum / n,
      at,
    })
  })
  return {
    moves,
    samples: { x, y, z: zs, deg, move: mv, count },
    rapidsInMaterial,
  }
}

// ------------------------------------------------------------------ summaries

/** Engagement angle (degrees) of a straight cut at width `ae` with a tool of diameter `d`. */
export const engagementAngle = (ae: number, d: number): number =>
  (Math.acos(Math.max(-1, Math.min(1, 1 - (2 * ae) / d))) * 180) / Math.PI

/** The straight-cut width a_e (mm) that gives angle `deg` (≤ 180°) with a tool of diameter `d`. */
export const radialEngagement = (deg: number, d: number): number =>
  (d / 2) * (1 - Math.cos((Math.min(deg, 180) * Math.PI) / 180))

/**
 * DF1090: a cut's mean force over the one its feed is rated for at `limitDeg` and `rated` (mm/min):
 * at one stepdown and speed it goes as the width cut × the feed.
 */
export const meanForce = (deg: number, feed: number, limitDeg: number, rated: number): number =>
  (feed * radialEngagement(deg, 1)) / (rated * radialEngagement(limitDeg, 1))

export interface EngagementSummary {
  readonly samples: number
  readonly p50: number
  readonly p95: number
  readonly p99: number
  readonly max: number
  /** Share of samples at or above 175° (slotting). */
  readonly slotShare: number
  /** The move of the largest sample (the first, at a tie), so a failure names it (DF628). */
  readonly worst?: MoveEngagement
}

/** Percentiles of φ over the samples that `keep` selects (each sample is one `step` of path). */
export function summarise(
  r: EngagementResult,
  keep: (m: MoveEngagement, i: number) => boolean,
): EngagementSummary {
  const vals: number[] = []
  const { deg, move, count } = r.samples
  let worst: MoveEngagement | undefined
  let worstDeg = -Infinity
  for (let i = 0; i < count; i++) {
    const m = r.moves[move[i]!]!
    if (!keep(m, i)) continue
    if (deg[i]! > worstDeg) {
      worstDeg = deg[i]!
      worst = m
    }
    vals.push(deg[i]!)
  }
  vals.sort((a, b) => a - b)
  const q = (f: number) =>
    vals.length === 0 ? 0 : vals[Math.min(vals.length - 1, Math.floor(f * vals.length))]!
  return {
    samples: vals.length,
    p50: q(0.5),
    p95: q(0.95),
    p99: q(0.99),
    max: vals.length === 0 ? 0 : vals[vals.length - 1]!,
    slotShare: vals.length === 0 ? 0 : vals.filter((v) => v >= 175).length / vals.length,
    ...(worst === undefined ? {} : { worst }),
  }
}
