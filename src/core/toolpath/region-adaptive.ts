/**
 * Adaptive clearing of one level of a closed pocket piece (AC1): a helix bore, then
 * engagement-tracked passes that keep the tool's engagement angle at or under the optimal load,
 * then a boundary loop round the piece's tool-centre region (leaving the finishing allowance).
 * Headless and deterministic; the 2D port gives the regions, a raster of the level's cleared
 * area gives the engagement (ACQ11: raster). `generateRegionPocket` emits the moves.
 * Doc: docs/plans/proposal-adaptive-clearing.md#ac1-implementation-notes (§ Generation (one level)),
 * docs/research/2026-12-07-adaptive-ac0-baseline.md
 *
 * The raster: cells of `cell` mm; a cell is cleared when the whole cell lies in a tool disc the
 * path has swept; a cell a disc's edge crosses keeps that disc (the latest) and a point in it is
 * tested exactly against it, so the cut's edges are exact up to the discs a cell forgets (read as
 * material: the safe side). The engagement at a tool position is the share of the periphery
 * circle, probed at 1° on a circle inset by `PROBE_INSET` (the oracle's), that lies on material
 * (the walls and islands included). The limit is converted to that circle (`probeLimit`) less
 * `GUARD_DEG`: the engagement is taken at the steps' ends, the oracle samples between them.
 *
 * Passes (proposal § Generation 3, FreeCAD's Adaptive as an algorithm reference only, ACQ5): from
 * a start in cleared area with material on the cutting side (right of the travel for climb), step
 * by `step`; each step's heading is searched within ±step/ρ (ρ: the minimum cutting radius) for
 * the heading turned farthest towards the material whose engagement stays ≤ the limit, the tool
 * centre inside the piece (a position outside reads as over the limit, so a pass slides along the
 * piece's boundary). A pass ends where no heading holds the limit, after `AIR_END` of air once it
 * has cut, or at `AIR_START` of air before it cuts. The first pass starts where the helix ends,
 * tangent to the bore (a spiral out of it falls out of the tracking); later passes start at points
 * of earlier passes (the latest pass first, from its start on) that still see material on their
 * cutting side within reach, else at the cleared position nearest the tool with material within
 * R + a_e (`frontier`). Each start is reached by a feed at the level where the straight way is
 * cleared, else over the top (AC2 links in cleared area). Then the boundary loop round every loop
 * of the piece; in T's corners it reads over the limit (the corner material the passes' minimum
 * radius leaves), up to `LOOP_MAX_DEG` (AC5 peels them first).
 *
 * Patents (ACQ10, AC0 report): no two-arc slot passes (US 7,577,490, live on Google Patents until
 * 2026-12-17): a piece narrower than the tool (its tool-centre region's inscribed circle under
 * R) is not cut adaptively; `generateRegionPocket` clears it by offset rings (`ADAPTIVE_NARROW`).
 */
import type { Vec2 } from '../geometry/model'
import {
  arcRadius,
  arcSweep,
  chainBounds,
  type Loop,
  type Region,
  type RegionPiece,
} from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { Err, fail, Ok, type AppResult } from '../../shared/result'
import { noSteps, type Steps } from '../workers/steps'
import type { AdaptiveFallback } from './model'
import { segLength, segPoint, type Seg } from './path'
import { fitOpenPolyline } from '../geometry/2d/fit-polyline'
import { deepestPoint, elementSeg, loopRing, ringFrom, type RingNode } from './region-rings'

const DEG = 180 / Math.PI
/** Probe points on the periphery circle (1°). */
const PROBES = 360
/** The probe circle's inset (mm): material thinner than this at the periphery does not count (the oracle's). */
const PROBE_INSET = 0.01
/**
 * The generator holds the limit less this (degrees): its engagement is taken at the steps' ends
 * and on a 1° probe; the oracle samples between them (AC0: ≈ 1° at p99).
 */
const GUARD_DEG = 2
/** Engagement under this (degrees) is air. */
const AIR_DEG = 2
/** Step iterations between `steps.step()` calls (≈ 10–40 ms). */
const STEP_BATCH = 1000
/** Most raster cells per piece (16 M: 16 MB per mask). */
const MAX_CELLS = 16_000_000
/** Bisection rounds of the heading search (the turn range / 512). */
const BISECT = 9
/** A step clearing less than this share of a_e × its length counts as air. */
const AIR_SHARE = 0.05
/** A pass clearing less than this share of a_e × R offers no starts for later passes. */
const MIN_PASS_SHARE = 0.5
/** Most steps of one pass (a guard; a pass round a 1 m pocket at D/30 takes ≈ 15 000). */
const MAX_PASS_STEPS = 200_000

export interface AdaptiveInput {
  /** The piece's tool-centre region: the tool centre stays in it (normalised). */
  readonly piece: RegionPiece
  /** Tool radius (mm). */
  readonly radius: number
  /** Optimal load: the radial width of cut a_e (mm) the engagement is held to. */
  readonly optimalLoad: number
  /** Climb: the material on the right of the travel (counter-clockwise round a bore). */
  readonly climb: boolean
  /** The entry helix: centre and radius (its bore is the first cleared area). */
  readonly helix: { readonly center: Vec2; readonly radius: number }
  /** Smallest radius of the tool-centre path inside a pass (mm; default 0.1 D). */
  readonly minCuttingRadius?: number
  /** Raster cell (mm; default D/100, at least 0.01, coarser to stay under 16 M cells). */
  readonly cell?: number
  /** Step along a pass (mm; default D/30). */
  readonly step?: number
}

/** How the tool reaches a cut from where the last one ended. */
export type AdaptiveLink = 'level' | 'retract'

export type AdaptiveCut =
  | {
      readonly kind: 'pass'
      /** Tool-centre polyline, from the start. */
      readonly points: readonly Vec2[]
      /** The engagement the generator measured at each point (probe degrees; 0 at the start). */
      readonly deg: readonly number[]
      /** `level`: a straight feed at the level through cleared area; `retract`: lift over. */
      readonly link: AdaptiveLink
      /** The tool ends clear of material (a rapid lift there meets nothing). */
      readonly free: boolean
    }
  | {
      /** The boundary loop: a whole loop of the piece's tool-centre region. */
      readonly kind: 'loop'
      readonly ring: readonly Seg[]
      readonly link: AdaptiveLink
      readonly free: boolean
    }

export interface AdaptivePlan {
  /** Where the helix starts and ends on its circle (rad). */
  readonly helix: { readonly center: Vec2; readonly radius: number; readonly angle: number }
  readonly cuts: readonly AdaptiveCut[]
  /** The limit as the engagement angle of a straight cut at the optimal load (degrees). */
  readonly limitDeg: number
  /** The limit on the inset probe circle (degrees): what the generator holds. */
  readonly probeLimitDeg: number
  /** Largest engagement the generator measured on the passes and on the loop (probe degrees). */
  readonly passMaxDeg: number
  readonly loopMaxDeg: number
  /** Area the passes and the loop left uncut within reach of the piece (mm², raster). */
  readonly leftArea: number
  /** Raster size and the steps taken (for the perf report). */
  readonly cells: number
  readonly stepCount: number
}

/** Engagement angle (degrees) of a straight cut of width `ae` by a tool of radius `R`, probed at `r`. */
export const probeLimit = (ae: number, R: number, r = R): number =>
  Math.acos(Math.max(-1, Math.min(1, (R - ae) / r))) * DEG

/** Straight-cut engagement angle (degrees) at width `ae`, tool radius `R`. */
export const loadAngle = (ae: number, R: number): number => probeLimit(ae, R, R)

// ------------------------------------------------------------------ raster

interface Grid {
  readonly x0: number
  readonly y0: number
  readonly cell: number
  readonly nu: number
  readonly nv: number
}

/** A loop as polygon vertices, arcs as chords within `tol` (mm). */
export function flattenLoop(l: Loop, tol: number): Vec2[] {
  const out: Vec2[] = []
  for (const e of l.elements) {
    out.push(e.a)
    if (e.kind !== 'arc') continue
    const r = arcRadius(e)
    const sweep = arcSweep(e)
    const max = r <= tol ? Math.PI / 2 : 2 * Math.acos(1 - tol / r)
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / max))
    const a0 = Math.atan2(e.a[1] - e.centre[1], e.a[0] - e.centre[0])
    for (let k = 1; k < n; k++) {
      const a = a0 + (sweep * k) / n
      out.push([e.centre[0] + r * Math.cos(a), e.centre[1] + r * Math.sin(a)])
    }
  }
  return out
}

/** Sets `mask` to 1 at the cells whose centres lie inside the polygons (even-odd). */
function rasterize(polys: readonly Vec2[][], g: Grid, mask: Uint8Array): void {
  const rows: number[][] = Array.from({ length: g.nv }, () => [])
  for (const poly of polys)
    for (let k = 0; k < poly.length; k++) {
      const p = poly[k]!
      const q = poly[(k + 1) % poly.length]!
      if (p[1] === q[1]) continue
      const [lo, hi] = p[1] < q[1] ? [p, q] : [q, p]
      const j0 = Math.max(0, Math.ceil((lo[1] - g.y0) / g.cell - 0.5))
      const j1 = Math.min(g.nv - 1, Math.ceil((hi[1] - g.y0) / g.cell - 0.5) - 1)
      for (let j = j0; j <= j1; j++) {
        const y = g.y0 + (j + 0.5) * g.cell
        rows[j]!.push(lo[0] + ((y - lo[1]) * (hi[0] - lo[0])) / (hi[1] - lo[1]))
      }
    }
  for (let j = 0; j < g.nv; j++) {
    const xs = rows[j]!.sort((a, b) => a - b)
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const a = Math.max(0, Math.ceil((xs[k]! - g.x0) / g.cell - 0.5))
      const b = Math.min(g.nu - 1, Math.ceil((xs[k + 1]! - g.x0) / g.cell - 0.5) - 1)
      mask.fill(1, j * g.nu + a, j * g.nu + b + 1)
    }
  }
}

const regionPolys = (r: Region, tol: number): Vec2[][] =>
  r.pieces.flatMap((p) => [p.outer, ...p.holes]).map((l) => flattenLoop(l, tol))

/**
 * The level's material state: `cleared` (1 = the whole cell is cut), `target` (1 = within reach
 * of the piece, to be cut), `allowed` (1 = a tool centre in this cell stays inside the piece).
 * A cell a disc's edge crosses keeps that disc (`owner`, the latest one): a point in an uncleared
 * cell is tested exactly against its owner, so the edges of the cuts are exact up to which disc a
 * cell remembers (an older disc forgotten reads as material: the safe side).
 */
class Field {
  readonly cleared: Uint8Array
  readonly target: Uint8Array
  readonly allowed: Uint8Array
  private readonly owner: Int32Array
  private dx = new Float64Array(1024)
  private dy = new Float64Array(1024)
  private dr2 = new Float64Array(1024)
  private discs = 0
  /** Target cells not yet cleared. */
  left = 0
  private readonly half: number
  private readonly px: Float64Array
  private readonly py: Float64Array
  private readonly wx: Float64Array
  private readonly wy: Float64Array

  constructor(
    readonly g: Grid,
    readonly R: number,
    readonly probe: number,
  ) {
    const n = g.nu * g.nv
    this.cleared = new Uint8Array(n)
    this.target = new Uint8Array(n)
    this.allowed = new Uint8Array(n)
    this.owner = new Int32Array(n).fill(-1)
    this.half = (g.cell * Math.SQRT2) / 2
    const ang = (k: number) => ((k + 0.5) * 2 * Math.PI) / PROBES
    this.px = Float64Array.from({ length: PROBES }, (_, k) => probe * Math.cos(ang(k)))
    this.py = Float64Array.from({ length: PROBES }, (_, k) => probe * Math.sin(ang(k)))
    // the link check's wider circle: one cell outside the periphery
    const w = R + g.cell
    this.wx = Float64Array.from({ length: PROBES }, (_, k) => w * Math.cos(ang(k)))
    this.wy = Float64Array.from({ length: PROBES }, (_, k) => w * Math.sin(ang(k)))
  }

  countTarget(): void {
    let n = 0
    for (let k = 0; k < this.target.length; k++) n += this.target[k]!
    this.left = n
  }

  private index(x: number, y: number): number {
    const i = Math.floor((x - this.g.x0) / this.g.cell)
    const j = Math.floor((y - this.g.y0) / this.g.cell)
    if (i < 0 || j < 0 || i >= this.g.nu || j >= this.g.nv) return -1
    return j * this.g.nu + i
  }

  isAllowed(x: number, y: number): boolean {
    const k = this.index(x, y)
    return k >= 0 && this.allowed[k] === 1
  }

  /** Whether the point (x, y) is uncut (outside the raster: the walls, uncut). */
  material(x: number, y: number): boolean {
    const k = this.index(x, y)
    if (k < 0) return true
    if (this.cleared[k] === 1) return false
    const o = this.owner[k]!
    if (o < 0) return true
    const ex = x - this.dx[o]!
    const ey = y - this.dy[o]!
    return ex * ex + ey * ey > this.dr2[o]!
  }

  /** Engagement at a tool centre (degrees on the probe circle): probe points on material. */
  engagement(x: number, y: number): number {
    let n = 0
    for (let k = 0; k < PROBES; k++) if (this.material(x + this.px[k]!, y + this.py[k]!)) n++
    return (n * 360) / PROBES
  }

  /** Whether the circle one cell outside the periphery at (x, y) lies wholly in cut area. */
  clearAt(x: number, y: number): boolean {
    for (let k = 0; k < PROBES; k++)
      if (this.material(x + this.wx[k]!, y + this.wy[k]!)) return false
    return true
  }

  /** Whether a target cell is uncleared at (x, y). */
  workAt(x: number, y: number): boolean {
    const k = this.index(x, y)
    return k >= 0 && this.target[k] === 1 && this.cleared[k] === 0
  }

  /** Cells of row `j` whose centres lie within `r` of (cx, cy): [a, b], a > b when none. */
  private span(cx: number, cy: number, r: number, j: number): [number, number] {
    const { x0, y0, cell, nu } = this.g
    const dy = y0 + (j + 0.5) * cell - cy
    const w2 = r * r - dy * dy
    if (w2 < 0) return [1, 0]
    const w = Math.sqrt(w2)
    return [
      Math.max(0, Math.ceil((cx - w - x0) / cell - 0.5)),
      Math.min(nu - 1, Math.floor((cx + w - x0) / cell - 0.5)),
    ]
  }

  private fill(j: number, a: number, b: number): number {
    const row = j * this.g.nu
    let cut = 0
    for (let k = row + a; k <= row + b; k++)
      if (this.cleared[k] === 0) {
        this.cleared[k] = 1
        if (this.target[k] === 1) this.left--
        cut++
      }
    return cut
  }

  private own(j: number, a: number, b: number, o: number): void {
    const row = j * this.g.nu
    for (let k = row + a; k <= row + b; k++) if (this.cleared[k] === 0) this.owner[k] = o
  }

  /**
   * Cut the disc of radius `r` (default the tool's) at (cx, cy): the cells wholly inside it are
   * cleared (less those of the disc at `prev`, cut already), the cells its edge crosses own it.
   * Returns the cells cleared.
   */
  stamp(cx: number, cy: number, prev?: Vec2, r = this.R): number {
    const { y0, cell, nv } = this.g
    if (this.discs === this.dx.length) {
      const grow = (a: Float64Array) => {
        const b = new Float64Array(a.length * 2)
        b.set(a)
        return b
      }
      this.dx = grow(this.dx)
      this.dy = grow(this.dy)
      this.dr2 = grow(this.dr2)
    }
    const o = this.discs++
    this.dx[o] = cx
    this.dy[o] = cy
    this.dr2[o] = r * r
    const ri = r - this.half
    const ro = r + this.half
    const j0 = Math.max(0, Math.ceil((cy - ro - y0) / cell - 0.5))
    const j1 = Math.min(nv - 1, Math.floor((cy + ro - y0) / cell - 0.5))
    let cut = 0
    for (let j = j0; j <= j1; j++) {
      const [oa, ob] = this.span(cx, cy, ro, j)
      if (oa > ob) continue
      const [a, b] = this.span(cx, cy, ri, j)
      if (a > b) {
        this.own(j, oa, ob, o)
        continue
      }
      if (oa < a) this.own(j, oa, a - 1, o)
      if (ob > b) this.own(j, b + 1, ob, o)
      if (prev === undefined) {
        cut += this.fill(j, a, b)
        continue
      }
      const [pa, pb] = this.span(prev[0], prev[1], ri, j)
      if (pa > pb || pb < a || pa > b) cut += this.fill(j, a, b)
      else {
        if (a < pa) cut += this.fill(j, a, pa - 1)
        if (b > pb) cut += this.fill(j, pb + 1, b)
      }
    }
    return cut
  }
}

// ------------------------------------------------------------------ generation

interface Track {
  readonly points: Vec2[]
  readonly deg: number[]
  readonly headings: number[]
  /** First point index not yet tried as a start. */
  next: number
  /** Area it cleared (mm², raster). */
  readonly removed: number
}

/**
 * One level of a closed piece: the helix bore, the passes, the boundary loop (see the file doc).
 * `steps.step()` every `STEP_BATCH` steps.
 */
export function adaptivePiece(
  port: Region2dPort,
  input: AdaptiveInput,
  steps: Steps = noSteps,
): AppResult<AdaptivePlan> {
  const { piece, radius: R, climb, helix } = input
  const D = 2 * R
  const region: Region = { pieces: [piece] }
  const box = chainBounds(piece.outer.elements)
  if (box === undefined) return fail('model.invariant', 'empty piece', { where: 'adaptivePiece' })
  const margin = R + 4 * (input.cell ?? D / 100)
  const w = box.max[0] - box.min[0] + 2 * margin
  const h = box.max[1] - box.min[1] + 2 * margin
  const cell = Math.max(input.cell ?? Math.max(0.01, D / 100), Math.sqrt((w * h) / MAX_CELLS))
  const g: Grid = {
    x0: box.min[0] - margin,
    y0: box.min[1] - margin,
    cell,
    nu: Math.ceil(w / cell),
    nv: Math.ceil(h / cell),
  }
  const probe = R - PROBE_INSET
  const f = new Field(g, R, probe)
  const tol = cell / 4
  // tool centres: the piece shrunk by a cell (a centre anywhere in an allowed cell is inside it)
  const inner = port.offset(region, cell)
  if (inner.isErr()) return Err(inner.unwrapErr())
  rasterize(regionPolys(inner.unwrap(), tol), g, f.allowed)
  // the material to cut: within reach of the piece, two cells in from the edge of that reach
  const reach = port.offset(region, -(R - 2 * cell))
  if (reach.isErr()) return Err(reach.unwrapErr())
  rasterize(regionPolys(reach.unwrap(), tol), g, f.target)
  f.countTarget()

  const ae = Math.min(input.optimalLoad, R)
  const limitDeg = loadAngle(ae, R)
  const limit = probeLimit(ae, R, probe) - GUARD_DEG
  const rho = Math.max(input.minCuttingRadius ?? 0.1 * D, 1e-3)
  const step = input.step ?? D / 30
  /** Toward the material: clockwise for climb (material on the right). */
  const tm = climb ? -1 : 1
  const AIR_START = 2 * Math.PI * rho + 2 * R
  const AIR_END = R / 2

  // the bore: the helix's swept disc
  const hc = helix.center
  f.stamp(hc[0], hc[1], undefined, helix.radius + R)
  const angle = -Math.PI / 2
  const start: Vec2 = [
    hc[0] + helix.radius * Math.cos(angle),
    hc[1] + helix.radius * Math.sin(angle),
  ]

  const cuts: AdaptiveCut[] = []
  const tracks: Track[] = []
  let stepCount = 0
  let passMax = 0
  let here: Vec2 = start
  const tick = (): AppResult<void> =>
    ++stepCount % STEP_BATCH === 0
      ? steps.step({
          done: g.nu * g.nv - f.left,
          total: g.nu * g.nv,
          label: 'adaptive',
        })
      : Ok(undefined)

  /** Whether the straight way from `a` to `b` keeps the tool in cleared area. */
  const free = (p: Vec2): boolean => f.clearAt(p[0], p[1])
  const clearWay = (a: Vec2, b: Vec2): boolean => {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1])
    const n = Math.max(1, Math.ceil(L / cell))
    for (let k = 0; k <= n; k++) {
      const x = a[0] + ((b[0] - a[0]) * k) / n
      const y = a[1] + ((b[1] - a[1]) * k) / n
      if (!f.clearAt(x, y)) return false
    }
    return true
  }

  /** Material within reach on the cutting side of a start at `p` heading `hd`. */
  const hasWork = (p: Vec2, hd: number): boolean => {
    for (const da of [0, -0.5, 0.5, -1, 1])
      for (const d of [R + 2 * cell, R + ae / 2, R + ae, R + 2 * ae]) {
        const a = hd + tm * (Math.PI / 2 + da)
        if (f.workAt(p[0] + d * Math.cos(a), p[1] + d * Math.sin(a))) return true
      }
    return false
  }

  /** One pass from `p` heading `hd`; returns its points (the first is `p`). */
  const runPass = (p0: Vec2, h0: number): AppResult<Track> => {
    const points: Vec2[] = [p0]
    const headings: number[] = [h0]
    const deg: number[] = [0]
    let p = p0
    let hd = h0
    let air = 0
    let cut = false
    let removedArea = 0
    for (;;) {
      const t = tick()
      if (t.isErr()) return Err(t.unwrapErr())
      // the step's heading: the most toward the material within the turn limit that holds the
      // limit (bisection). The step stays whole: a shorter one reads less, its front crescent
      // thinner than the probe's inset (a pass in halved steps read 35° here and 59° in the oracle)
      const tmax = Math.min(step / rho, Math.PI / 4)
      const ev = (s: number) => {
        const a = hd + tm * s
        const x = p[0] + step * Math.cos(a)
        const y = p[1] + step * Math.sin(a)
        return { x, y, a, e: f.isAllowed(x, y) ? f.engagement(x, y) : Infinity, d: step }
      }
      let pick: { x: number; y: number; a: number; e: number; d: number } | undefined = ev(tmax)
      if (pick.e > limit) {
        let lo = ev(-tmax)
        if (lo.e > limit) pick = undefined
        else {
          let sLo = -tmax
          let sHi = tmax
          for (let i = 0; i < BISECT; i++) {
            const mid = (sLo + sHi) / 2
            const m = ev(mid)
            if (m.e <= limit) {
              sLo = mid
              lo = m
            } else sHi = mid
          }
          pick = lo
        }
      }
      if (pick === undefined) break
      const removed = f.stamp(pick.x, pick.y, p) * cell * cell
      removedArea += removed
      p = [pick.x, pick.y]
      hd = Math.atan2(Math.sin(pick.a), Math.cos(pick.a))
      points.push(p)
      headings.push(hd)
      deg.push(pick.e)
      if (pick.e > passMax) passMax = pick.e
      // air: the step reads no engagement or clears (almost) nothing new
      if (pick.e < AIR_DEG || removed < AIR_SHARE * ae * pick.d) air += pick.d
      else {
        air = 0
        cut = true
      }
      if (cut ? air >= AIR_END : air >= AIR_START) break
      if (points.length > MAX_PASS_STEPS) break
    }
    // its start is the point it was started from: never a start again
    return Ok({ points, deg, headings, next: 1, removed: removedArea })
  }

  // the first pass: from the helix's end point, tangent to the bore
  const first = runPass(start, angle - tm * (Math.PI / 2))
  if (first.isErr()) return Err(first.unwrapErr())
  tracks.push(first.unwrap())
  here = first.unwrap().points.at(-1)!
  cuts.push({
    kind: 'pass',
    points: first.unwrap().points,
    deg: first.unwrap().deg,
    link: 'level',
    free: free(here),
  })

  /**
   * A start where no track offers one: the cleared tool position nearest the tool, on a grid of
   * `gs`, with material to cut within R + a_e (each grid point tried once); heading with the
   * material on the cutting side.
   */
  const gs = Math.max(4 * cell, ae / 2)
  const tried = new Set<number>()
  const WORK_PROBES = 36
  const frontier = (): { p: Vec2; h: number } | undefined => {
    const ni = Math.ceil((g.nu * cell) / gs)
    const nj = Math.ceil((g.nv * cell) / gs)
    let best: { p: Vec2; h: number; d: number; key: number } | undefined
    for (let j = 0; j < nj; j++)
      for (let i = 0; i < ni; i++) {
        const key = j * ni + i
        if (tried.has(key)) continue
        const x = g.x0 + (i + 0.5) * gs
        const y = g.y0 + (j + 0.5) * gs
        if (!f.isAllowed(x, y)) continue
        const d = Math.hypot(x - here[0], y - here[1])
        if (best !== undefined && d >= best.d) continue
        let mx = 0
        let my = 0
        let hits = 0
        for (let k = 0; k < WORK_PROBES; k++) {
          const a = (k * 2 * Math.PI) / WORK_PROBES
          for (const r of [R + 2 * cell, R + ae / 2, R + ae]) {
            if (!f.workAt(x + r * Math.cos(a), y + r * Math.sin(a))) continue
            mx += Math.cos(a)
            my += Math.sin(a)
            hits++
          }
        }
        if (hits < 2) {
          tried.add(key)
          continue
        }
        if (!f.clearAt(x, y)) continue
        best = { p: [x, y], h: Math.atan2(my, mx) - tm * (Math.PI / 2), d, key }
      }
    if (best === undefined) return undefined
    tried.add(best.key)
    return { p: best.p, h: best.h }
  }

  // later passes: the latest track's first point that still sees material, else older tracks'
  const spacing = Math.max(1, Math.round(R / 2 / step))
  for (;;) {
    let found: { p: Vec2; h: number } | undefined
    for (let t = tracks.length - 1; t >= 0 && found === undefined; t--) {
      const tr = tracks[t]!
      while (tr.next < tr.points.length) {
        const i = tr.next
        tr.next = i + spacing
        if (hasWork(tr.points[i]!, tr.headings[i]!)) {
          found = { p: tr.points[i]!, h: tr.headings[i]! }
          break
        }
      }
      if (tr.next >= tr.points.length) tracks.splice(t, 1)
    }
    found ??= frontier()
    if (found === undefined) break
    const link: AdaptiveLink = clearWay(here, found.p) ? 'level' : 'retract'
    const r = runPass(found.p, found.h)
    if (r.isErr()) return Err(r.unwrapErr())
    const tr = r.unwrap()
    if (tr.points.length > 1) {
      // a pass that cleared next to nothing offers no starts (no endless retries from its points)
      if (tr.removed >= MIN_PASS_SHARE * ae * R) tracks.push(tr)
      here = tr.points.at(-1)!
      cuts.push({ kind: 'pass', points: tr.points, deg: tr.deg, link, free: free(here) })
    }
  }

  // the boundary loop round every loop of the piece, from a point whose disc is clear (at the
  // corners of T it may read over the limit: the corner material the passes' minimum radius left;
  // peeling it first is AC5)
  let loopMax = 0
  for (const l of [piece.outer, ...piece.holes]) {
    const ring = loopRing(l, !climb)
    if (ring.length === 0) continue
    let best: { index: number; u: number; p: Vec2; e: number } | undefined
    for (const [index, sg] of ring.entries()) {
      const n = Math.max(1, Math.ceil(segLength(sg) / 0.5))
      for (let k = 0; k < n && (best === undefined || best.e > 0); k++) {
        const u = k / n
        const p = segPoint(sg, u)
        const e = f.clearAt(p[0], p[1]) ? 0 : f.engagement(p[0], p[1]) + 1
        if (best === undefined || e < best.e) best = { index, u, p, e }
      }
      if (best !== undefined && best.e === 0) break
    }
    if (best === undefined) continue
    const from = ringFrom(ring, best.index, best.u)
    const link: AdaptiveLink = clearWay(here, best.p) ? 'level' : 'retract'
    let prev: Vec2 | undefined
    for (const sg of from) {
      const n = Math.max(1, Math.ceil(segLength(sg) / (step / 2)))
      for (let k = 1; k <= n; k++) {
        const t = tick()
        if (t.isErr()) return Err(t.unwrapErr())
        const p = segPoint(sg, k / n)
        const e = f.engagement(p[0], p[1])
        if (e > loopMax) loopMax = e
        f.stamp(p[0], p[1], prev)
        prev = p
      }
    }
    here = best.p
    cuts.push({ kind: 'loop', ring: from, link, free: free(here) })
  }

  return Ok({
    helix: { center: hc, radius: helix.radius, angle },
    cuts,
    limitDeg,
    probeLimitDeg: limit,
    passMaxDeg: passMax,
    loopMaxDeg: loopMax,
    leftArea: f.left * cell * cell,
    cells: g.nu * g.nv,
    stepCount,
  })
}

// ------------------------------------------------------------------ pieces of a pocket

/**
 * A piece whose tool-centre region has no inscribed circle of this share of R is not cut
 * adaptively (a slot under 2 D wide, a neck): its offset rings clear it (the patent note above).
 */
export const ADAPTIVE_NARROW = 1
/**
 * The boundary loop may read up to this (degrees) in the corners of T (AC1's documented exception
 * until AC5's corner peeling; offset's rings read ≈ 108° there): above it the piece keeps offset
 * rings.
 */
export const LOOP_MAX_DEG = 90
/** Fitting tolerance of a pass's polyline to lines and arcs (mm; the proposal's `smoothing`). */
export const FIT_TOLERANCE = 0.01
/** A pass vertex turning more than this (rad) may stay a corner of the fit. */
const FIT_CORNER = 0.6

/** A pass's polyline as lines and tangent arcs within `FIT_TOLERANCE` (G2/G3, fewer blocks). */
export function fitPass(points: readonly Vec2[]): Seg[] {
  if (points.length < 2) return []
  const fit = fitOpenPolyline(points, { tolerance: FIT_TOLERANCE, cornerAngle: FIT_CORNER })
  const out: Seg[] = []
  for (const e of fit.elements) {
    const s = elementSeg(e)
    if (s !== undefined) out.push(s)
  }
  return out
}

export interface AdaptivePieces {
  /** The adaptive pieces' plans, with their passes fitted. */
  readonly plans: Map<RingNode, { readonly plan: AdaptivePlan; readonly passes: Seg[][] }>
  /** The pieces that keep offset rings, and why. */
  readonly fallbacks: readonly { readonly node: RingNode; readonly reason: AdaptiveFallback }[]
}

/**
 * The adaptive plan of each root piece (`ringTree` roots: the roughing's tool-centre region per
 * piece), the helix at its deepest point (`helixRadius`, at most its inscribed radius).
 */
export function adaptivePlans(
  port: Region2dPort,
  roots: readonly RingNode[],
  o: {
    readonly radius: number
    readonly optimalLoad: number
    readonly climb: boolean
    readonly helixRadius: number
    readonly steps?: Steps
  },
): AppResult<AdaptivePieces> {
  const plans = new Map<RingNode, { plan: AdaptivePlan; passes: Seg[][] }>()
  const fallbacks: { node: RingNode; reason: AdaptiveFallback }[] = []
  for (const n of roots) {
    const box = chainBounds(n.piece.outer.elements)
    if (box === undefined) continue
    const upper = Math.max(o.radius, Math.min(box.max[0] - box.min[0], box.max[1] - box.min[1]))
    const deep = deepestPoint(port, n.region, upper)
    if (deep.isErr()) return Err(deep.unwrapErr())
    const { point, radius } = deep.unwrap()
    if (radius < ADAPTIVE_NARROW * o.radius - 1e-9) {
      fallbacks.push({ node: n, reason: 'narrow' })
      continue
    }
    const plan = adaptivePiece(
      port,
      {
        piece: n.piece,
        radius: o.radius,
        optimalLoad: o.optimalLoad,
        climb: o.climb,
        helix: { center: point, radius: Math.min(o.helixRadius, radius) },
      },
      o.steps,
    )
    if (plan.isErr()) return Err(plan.unwrapErr())
    const p = plan.unwrap()
    if (p.loopMaxDeg > LOOP_MAX_DEG) {
      fallbacks.push({ node: n, reason: 'boundary' })
      continue
    }
    plans.set(n, {
      plan: p,
      passes: p.cuts.flatMap((c) => (c.kind === 'pass' ? [fitPass(c.points)] : [])),
    })
  }
  return Ok({ plans, fallbacks })
}
