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
 * circle, probed at 1° on a circle inset by `PROBE_INSET` (the oracle's; at most 1/20 of a step, SM-8b), that lies on material
 * (the walls and islands included). The limit is converted to that circle (`probeLimit`) less
 * `GUARD_DEG`: the engagement is taken at the steps' ends, the oracle samples between them.
 *
 * Passes (proposal § Generation 3, FreeCAD's Adaptive as an algorithm reference only, ACQ5): from
 * a start in cleared area with material on the cutting side (right of the travel for climb), step
 * by `step`; each step's heading is searched within ±step/ρ (ρ: the minimum cutting radius) for
 * the heading turned farthest towards the material whose engagement stays ≤ the limit, the tool
 * centre inside the piece (a position outside reads as over the limit, so a pass slides along the
 * piece's boundary). A pass ends where no heading holds the limit, after `AIR_END` of air once it
 * has cut, or at `AIR_START` of air before it cuts; AC4: the air after its last cutting step is
 * then taken back (the raster logs the pass's stamps and rolls them back), so the pass ends where
 * it last cut and a pass that never cut is dropped. The first pass starts where the helix ends,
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
import { segLength, segPoint, segSlice, type Seg } from './path'
import { tangentAt, tangentEnd } from './leads'
import { fitOpenPolyline } from '../geometry/2d/fit-polyline'
import { deepestPoint, elementSeg, loopRing, ringFrom, type RingNode } from './region-rings'
import { maxOf, pushAll } from '../../shared/long-arrays'

const DEG = 180 / Math.PI
/** Probe points on the periphery circle (1°). */
const PROBES = 360
/** The probe circle's inset (mm): material thinner than this at the periphery does not count (the oracle's). */
const PROBE_INSET = 0.01
/**
 * SM-8b: the inset is at most this share of the step. A step's front crescent is a step thick at
 * the front and thins to nothing at the side; the probe sees it only where it is thicker than the
 * inset, so the generator under-reads by ≈ inset/step rad at the crescent's thin end. 0.01 mm on
 * a Ø 3's 0.1 mm step read ≈ 4° low (oracle p50 47° at a 45.6° limit); 1/20 of the step is what a
 * Ø 6 reads with 0.01 mm (unchanged from Ø 6 up, byte for byte).
 */
const INSET_PER_STEP = 1 / 20
/**
 * The generator holds the limit less this (degrees): its engagement is taken at the steps' ends
 * and on a 1° probe; the oracle samples between them (AC0: ≈ 1° at p99).
 */
const GUARD_DEG = 2
/** Engagement under this (degrees) is air. */
const AIR_DEG = 2
/**
 * AC2: the height above the level's floor stay-down links run at (mm; ACQ4/ACQ8: off the floor,
 * not rubbing it). A short link lifts less (its rise and fall need room); under
 * `LINK_LIFT_MIN` it stays on the floor.
 */
export const LINK_LIFT = 0.2
export const LINK_LIFT_MIN = 0.01
/** Step iterations between `steps.step()` calls (≈ 10–40 ms). */
const STEP_BATCH = 1000
/** Most raster cells per piece (16 M: 16 MB per mask). */
const MAX_CELLS = 16_000_000
/**
 * Bisection rounds of the heading search over the whole turn range (to its 1/64: ≈ 0.002 mm
 * across a step, under the raster's cell).
 */
const BISECT = 6

/** A heading tried for a step: where it ends, its direction, the engagement there (over the limit: only known to be over). */
interface Probe {
  readonly x: number
  readonly y: number
  readonly a: number
  readonly e: number
  readonly d: number
}
/** A step clearing less than this share of a_e × its length counts as air. */
const AIR_SHARE = 0.05
/** A pass clearing less than this share of a_e × R offers no starts for later passes. */
const MIN_PASS_SHARE = 0.5
/**
 * AC2: a stay-down link may be at most this multiple of the straight distance (FreeCAD's keep
 * tool down ratio, proposal § Linking: stay-down); longer, the tool goes over the top.
 */
export const KEEP_DOWN_RATIO = 3
/**
 * AC4b both ways: a return pass (conventional) holds this share of the optimal load (the light
 * return of docs/plans/proposal-adaptive-clearing.md#ac4b-implementation-notes).
 */
export const BOTH_WAYS_LOAD = 0.5
/**
 * DF1091: a start goes back to the end of the material's edge the passes come from when it lies at
 * least this many R away (measured 0 to 8 R: proposal-side-entry.md#where-the-passes-start-df1091).
 */
const EDGE_BACK = 1
/** Most steps of one pass (a guard; a pass round a 1 m pocket at D/30 takes ≈ 15 000). */
const MAX_PASS_STEPS = 200_000
/**
 * SM-8: a seed is shrunk by this (mm) and its arcs cut into chords within it, so its polygon
 * never claims air past the seed (chords of a concave arc lie outside it by up to the tolerance).
 */
export const SEED_CHORD = 0.002

/**
 * SM-8b: material a seeded level may leave (mm², the raster's): above it the level stalled and the
 * pass falls back to the offset rest. A working seeded level leaves none inside the tool-centre
 * region (0 on every case measured); a stalled one leaves 100–215 mm² (a 6 mm tool, 1.8–3 mm
 * stepover). The coverage proofs' own tolerance.
 */
export const STALL_AREA = 0.05

/**
 * DF933: what the passes may leave inside the tool-centre region for the loop (mm²): slivers of a
 * few cells along the stock's edge (0.06 mm² over 35 mm beside a clamp). The loop clears them, its
 * own engagement and what it leaves are checked; a stalled level leaves a hundred times this.
 */
export const STALL_LEFT = 1

/**
 * SM-8b's guard, kept as a safety net since AC5 fixed the stalls' causes: whether a level left
 * material (`stalledArea` over `STALL_LEFT` or `uncutArea` over `STALL_AREA`); such a level falls back (`stalled`).
 */
export const levelStalled = (p: {
  readonly stalledArea: number
  readonly uncutArea: number
}): boolean => p.stalledArea > STALL_LEFT || p.uncutArea > STALL_AREA

export interface AdaptiveInput {
  /** The piece's tool-centre region: the tool centre stays in it (normalised). */
  readonly piece: RegionPiece
  /** Tool radius (mm). */
  readonly radius: number
  /** Optimal load: the radial width of cut a_e (mm) the engagement is held to. */
  readonly optimalLoad: number
  /** Climb: the material on the right of the travel (counter-clockwise round a bore). */
  readonly climb: boolean
  /**
   * AC4b both ways: where a pass ends with material on its other side, the next pass turns
   * round there and cuts back conventional at `BOTH_WAYS_LOAD` of the optimal load, instead of
   * a link back (absent: every pass in `climb`'s direction).
   */
  readonly bothWays?: boolean
  /** The entry helix: centre and radius (its bore is the first cleared area). */
  readonly helix: { readonly center: Vec2; readonly radius: number }
  /**
   * Stock model SM-8 (adaptive seeding, AC5): the area cleared down to this level before the pass
   * (the truth's region stack: what earlier operations left, docs/architecture/stock-model.md#adaptive-seeding-sm-8).
   * The level starts from it: passes begin where it meets material (a plunge in its air), the
   * helix only when it offers no start; a boundary loop with no material is left out. Absent:
   * the level starts from the helix bore alone (AC1).
   */
  readonly seed?: Region
  /**
   * Stock and part PF7: with a seed, where the tool stands at the level before the passes (an
   * entry from the waste or from outside the stock ended there, its disc in the seed): the first
   * pass is reached from it by a stay-down link where one runs, else over the top. Absent: the
   * first pass is entered over the top (SM-8).
   */
  readonly from?: Vec2
  /**
   * PF7: the first pass's heading from `from` (an entry's line, back along it): tried first,
   * then its reverse, with the material on the cutting side. Absent: the frontier's starts.
   */
  readonly fromHeading?: number
  /** Smallest radius of the tool-centre path inside a pass (mm; default 0.1 D). */
  readonly minCuttingRadius?: number
  /** Raster cell (mm; default D/100, at least 0.01, coarser to stay under 16 M cells). */
  readonly cell?: number
  /** Step along a pass (mm; default D/30). */
  readonly step?: number
}

/**
 * How the tool reaches a cut from where the last one ended (AC2): `stay`, fed at the level (plus
 * the lift) along `path` through what the level has cleared (its first point where the last cut
 * ended, its last the cut's start; one point: the tool is there); `retract`, over the top.
 */
export type AdaptiveLink =
  { readonly kind: 'stay'; readonly path: readonly Vec2[] } | { readonly kind: 'retract' }

export type AdaptiveCut =
  | {
      readonly kind: 'pass'
      /** Tool-centre polyline, from the start. */
      readonly points: readonly Vec2[]
      /**
       * The engagement the generator measured at each point (probe degrees; 0 at the start); over
       * the limit with the turn counted (`turnedDeg`).
       */
      readonly deg: readonly number[]
      readonly link: AdaptiveLink
      /** The tool ends clear of material (a rapid lift there meets nothing). */
      readonly free: boolean
      /** AC4b: a both-ways return: the material on the other side than `climb` puts it. */
      readonly conventional?: true
    }
  | {
      /**
       * The boundary loop: a whole loop of the piece's tool-centre region. AC5: or a corner peel,
       * an open stretch of that region opened by a radius (round one of its sharp corners).
       */
      readonly kind: 'loop'
      readonly ring: readonly Seg[]
      /** AC3: the largest engagement measured along each of `ring`'s segments (probe degrees). */
      readonly segDeg: readonly number[]
      readonly link: AdaptiveLink
      readonly free: boolean
    }

export interface AdaptivePlan {
  /**
   * Where the helix starts and ends on its circle (rad); undefined: a seeded level (SM-8) entered
   * by a plunge in its seed's air, no helix.
   */
  readonly helix:
    { readonly center: Vec2; readonly radius: number; readonly angle: number } | undefined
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
  /**
   * SM-8b: of `leftArea`, the cells whose centre lies outside the seed (mm², raster): material the
   * passes left (a seed's own edge cells excluded). Equal to `leftArea` without a seed.
   */
  readonly uncutArea: number
  /**
   * SM-8b: material the passes left inside the tool-centre region before the loop (mm², raster;
   * 0 without a seed). Over `STALL_LEFT`: the level stalled (`adaptivePlans`' `stalled`).
   */
  readonly stalledArea: number
  /**
   * AC2: the stay-down way from where the level ends (the last cut's end) to the helix's start,
   * through the cleared level, for the next level's helix (undefined: none, it goes over the top).
   */
  readonly toNextLevel: readonly Vec2[] | undefined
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
  /**
   * AC4: the changes since `mark()` (cell × 2 + 1 when it was cleared, × 2 when only its owner
   * changed; then its owner before), so `rollback()` can undo the trailing air of a pass.
   */
  private log: number[] = []
  private logDiscs = 0
  /** Target cells not yet cleared. */
  left = 0
  private readonly half: number
  /** 1 / the cell (a multiply in the hot loops). */
  private readonly inv: number
  private readonly px: Float64Array
  private readonly py: Float64Array
  private readonly wx: Float64Array
  private readonly wy: Float64Array
  /**
   * SM-8: the seed's boundary cells (cleared area given before the level, `seed`): per cell the
   * start of its boundary pieces in `seedPieces` (−1: none), the count in `seedCount`, and
   * whether its centre lies in the seed (`seedIn`). A point in such a cell is tested exactly: its
   * centre's side, flipped by each piece the way from the centre crosses. Undefined: no seed.
   */
  private seedStart: Int32Array | undefined
  private seedCount: Uint16Array | undefined
  private seedIn: Uint8Array | undefined
  private seedPieces: Float64Array | undefined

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
    this.inv = 1 / g.cell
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

  /**
   * SM-8: the cleared area given before the level (`polys`, even-odd, already shrunk by the
   * caller's safety): cells with no boundary piece and their centre inside are cleared; a cell a
   * piece crosses keeps its pieces and is tested exactly (`inSeed`), so a seed's edge is exact up
   * to its polygon. Then `left` counts the target cells not cleared.
   */
  seed(polys: readonly Vec2[][]): void {
    const { x0, y0, cell, nu, nv } = this.g
    const n = nu * nv
    const inside = new Uint8Array(n)
    rasterize(polys, this.g, inside)
    // boundary pieces of at most a cell, listed in every cell of their box
    const cells: number[] = []
    const coords: number[] = []
    for (const poly of polys)
      for (let k = 0; k < poly.length; k++) {
        const p = poly[k]!
        const q = poly[(k + 1) % poly.length]!
        const len = Math.hypot(q[0] - p[0], q[1] - p[1])
        const m = Math.max(1, Math.ceil(len / cell))
        for (let t = 0; t < m; t++) {
          const ax = p[0] + ((q[0] - p[0]) * t) / m
          const ay = p[1] + ((q[1] - p[1]) * t) / m
          const bx = p[0] + ((q[0] - p[0]) * (t + 1)) / m
          const by = p[1] + ((q[1] - p[1]) * (t + 1)) / m
          const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - x0) / cell))
          const i1 = Math.min(nu - 1, Math.floor((Math.max(ax, bx) - x0) / cell))
          const j0 = Math.max(0, Math.floor((Math.min(ay, by) - y0) / cell))
          const j1 = Math.min(nv - 1, Math.floor((Math.max(ay, by) - y0) / cell))
          for (let j = j0; j <= j1; j++)
            for (let i = i0; i <= i1; i++) {
              cells.push(j * nu + i)
              coords.push(ax, ay, bx, by)
            }
        }
      }
    const order = Array.from({ length: cells.length }, (_, k) => k).sort(
      (a, b) => cells[a]! - cells[b]! || a - b,
    )
    const start = new Int32Array(n).fill(-1)
    const count = new Uint16Array(n)
    const pieces = new Float64Array(coords.length)
    order.forEach((src, dst) => {
      const c = cells[src]!
      if (start[c] === -1) start[c] = dst
      count[c] = Math.min(0xffff, count[c]! + 1)
      for (let e = 0; e < 4; e++) pieces[4 * dst + e] = coords[4 * src + e]!
    })
    for (let c = 0; c < n; c++) if (inside[c] === 1 && start[c] === -1) this.cleared[c] = 1
    this.seedStart = start
    this.seedCount = count
    this.seedIn = inside
    this.seedPieces = pieces
    let left = 0
    for (let c = 0; c < n; c++) if (this.target[c] === 1 && this.cleared[c] === 0) left++
    this.left = left
  }

  /** Whether the centre of cell `c` is uncut (its owner disc and the seed's edges). */
  centreMaterial(c: number): boolean {
    const { x0, y0, cell, nu } = this.g
    return this.material(x0 + ((c % nu) + 0.5) * cell, y0 + (Math.floor(c / nu) + 0.5) * cell)
  }

  /** AC5: the discs in buckets of `R` (built on demand, for `centreUncut`), and at which state. */
  private bucket: Map<number, number[]> | undefined
  private bucketAt = -1
  private version = 0

  /**
   * AC5: whether the centre of cell `c` is uncut by every disc stamped (not only the one the cell
   * remembers) and outside the seed: the material truly left there. A cell many discs' edges
   * cross forgets the older ones (the safe side for the engagement), so `centreMaterial` alone
   * reads scattered single cells as left that were cut (≈ 0.1 mm² over a large level at 0.25 D).
   */
  centreUncut(c: number): boolean {
    if (!this.centreMaterial(c)) return false
    const { x0, y0, cell, nu } = this.g
    const x = x0 + ((c % nu) + 0.5) * cell
    const y = y0 + (Math.floor(c / nu) + 0.5) * cell
    if (this.bucketAt !== this.version) {
      this.bucket = new Map()
      for (let o = 0; o < this.discs; o++) {
        const k = Math.floor(this.dx[o]! / this.R) * 65536 + Math.floor(this.dy[o]! / this.R)
        let l = this.bucket.get(k)
        if (l === undefined) this.bucket.set(k, (l = []))
        l.push(o)
      }
      this.bucketAt = this.version
    }
    const bi = Math.floor(x / this.R)
    const bj = Math.floor(y / this.R)
    for (let i = bi - 2; i <= bi + 2; i++)
      for (let j = bj - 2; j <= bj + 2; j++)
        for (const o of this.bucket!.get(i * 65536 + j) ?? []) {
          const ex = x - this.dx[o]!
          const ey = y - this.dy[o]!
          if (ex * ex + ey * ey <= this.dr2[o]!) return false
        }
    return true
  }

  /**
   * SM-8b: the target cells whose centre is uncut (outside the seed, outside every disc the
   * raster remembers for it), within `mask` if given. AC5: read at the centre, not by the cell's
   * `cleared` bit: a cell two discs share is cut wholly but cleared by neither (it keeps the
   * latest), and such cells between wide passes read as 0.1–0.5 mm² left (a false stall).
   */
  uncut(mask?: Uint8Array): number {
    let n = 0
    for (let c = 0; c < this.target.length; c++)
      if (
        this.target[c] === 1 &&
        (mask === undefined || mask[c] === 1) &&
        this.cleared[c] === 0 &&
        this.centreUncut(c)
      )
        n++
    return n
  }

  /** SM-8: whether a target cell is left whose centre is uncut (material to cut). */
  uncovered(): boolean {
    for (let c = 0; c < this.target.length; c++)
      if (this.target[c] === 1 && this.cleared[c] === 0 && this.centreUncut(c)) return true
    return false
  }

  /** SM-8: whether (x, y) in cell `c` lies in the seed (false without one or off its boundary). */
  private inSeed(c: number, x: number, y: number): boolean {
    const st = this.seedStart
    if (st === undefined || st[c]! < 0) return false
    const { x0, y0, cell, nu } = this.g
    const cx = x0 + ((c % nu) + 0.5) * cell
    const cy = y0 + (Math.floor(c / nu) + 0.5) * cell
    let inside = this.seedIn![c] === 1
    const P = this.seedPieces!
    const s = st[c]!
    const e = s + this.seedCount![c]!
    for (let k = s; k < e; k++) {
      const ax = P[4 * k]!
      const ay = P[4 * k + 1]!
      const bx = P[4 * k + 2]!
      const by = P[4 * k + 3]!
      // the way centre → point crosses the piece (a graze through a vertex shared by two
      // pieces has measure zero at float positions)
      const d1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
      const d2 = (bx - ax) * (y - ay) - (by - ay) * (x - ax)
      if (d1 > 0 === d2 > 0) continue
      const d3 = (x - cx) * (ay - cy) - (y - cy) * (ax - cx)
      const d4 = (x - cx) * (by - cy) - (y - cy) * (bx - cx)
      if (d3 > 0 !== d4 > 0) inside = !inside
    }
    return inside
  }

  private index(x: number, y: number): number {
    const i = Math.floor((x - this.g.x0) * this.inv)
    const j = Math.floor((y - this.g.y0) * this.inv)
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
    if (o >= 0) {
      const ex = x - this.dx[o]!
      const ey = y - this.dy[o]!
      if (ex * ex + ey * ey <= this.dr2[o]!) return false
    }
    return !this.inSeed(k, x, y)
  }

  /**
   * Engagement at a tool centre (degrees on the probe circle): probe points on material. With
   * `cap`, it stops as soon as the count passes the cap (the value returned is then only known
   * to be over it: AC2, the heading search needs no more).
   */
  engagement(x: number, y: number, cap = Infinity): number {
    const most = (cap * PROBES) / 360
    // `material` inlined: the generator's hottest loop (AC2 profile)
    const { x0, y0, nu, nv } = this.g
    const inv = this.inv
    const { cleared, owner, dx, dy, dr2, px, py, seedStart } = this
    let n = 0
    for (let k = 0; k < PROBES; k++) {
      const qx = x + px[k]!
      const qy = y + py[k]!
      const i = Math.floor((qx - x0) * inv)
      const j = Math.floor((qy - y0) * inv)
      let on = true
      if (i >= 0 && j >= 0 && i < nu && j < nv) {
        const c = j * nu + i
        if (cleared[c] === 1) on = false
        else {
          const o = owner[c]!
          if (o >= 0) {
            const ex = qx - dx[o]!
            const ey = qy - dy[o]!
            on = ex * ex + ey * ey > dr2[o]!
          }
          // SM-8: a seed's boundary cell, tested exactly
          if (on && seedStart !== undefined && seedStart[c]! >= 0) on = !this.inSeed(c, qx, qy)
        }
      }
      if (on && ++n > most) break
    }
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
    return k >= 0 && this.target[k] === 1 && this.cleared[k] === 0 && !this.inSeed(k, x, y)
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
        if (this.logging) this.log.push(2 * k + 1, this.owner[k]!)
        this.cleared[k] = 1
        if (this.target[k] === 1) this.left--
        cut++
      }
    return cut
  }

  private own(j: number, a: number, b: number, o: number): void {
    const row = j * this.g.nu
    for (let k = row + a; k <= row + b; k++)
      if (this.cleared[k] === 0) {
        if (this.logging) this.log.push(2 * k, this.owner[k]!)
        this.owner[k] = o
      }
  }

  /** AC4: whether stamps are logged (inside a pass). */
  logging = false

  /** AC4: forget the changes so far (they are kept for good). */
  mark(): void {
    this.log.length = 0
    this.logDiscs = this.discs
  }

  /** AC4: undo every stamp since `mark()` (the raster as it was then). */
  rollback(): void {
    const log = this.log
    for (let i = log.length - 2; i >= 0; i -= 2) {
      const e = log[i]!
      const k = e >> 1
      if ((e & 1) === 1) {
        this.cleared[k] = 0
        if (this.target[k] === 1) this.left++
      }
      this.owner[k] = log[i + 1]!
    }
    log.length = 0
    this.discs = this.logDiscs
    this.version++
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
    this.version++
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

// ------------------------------------------------------------------ links (AC2)

/**
 * Stay-down links (AC2, proposal § Linking: stay-down): a way for the tool's disc from where a
 * cut ended to where the next starts through what the level has cleared. A position is free when
 * no probe of its periphery circle (inset as the engagement's) lies on
 * material; positions are tested `spacing` apart, close enough that the sliver two discs leave
 * between them (spacing² / 8R) stays under the inset. The way: straight if free, else the
 * shortest way on a grid of free positions (A*, 8 neighbours `spacing` apart), pulled straight
 * where it can be, and only if it is at most `ratio` × the straight distance (FreeCAD's keep tool
 * down ratio); else none (the link goes over the top). The ends are trusted: the tool stood at
 * the first (its disc cut there), the cut that starts at the last begins there.
 *
 * DF436: the search's costs are whole `LINK_COST_UNIT`s of a spacing (a diagonal step
 * `LINK_DIAGONAL` of them), so equally long grid ways cost exactly the same whatever order their
 * steps were summed in, and their ties go to the lower node. With float costs the many equal ways
 * of an 8-neighbour grid were told apart by last-bit rounding, which follows the ends' last bits,
 * and those differ across machines (V8's Math.sin/cos/atan2 differ in the last bit between arm64
 * and x64): the same plan then took another way on Linux CI than on macOS.
 */
interface LinkPlanner {
  /** The way from `a` to `b` (its first point `a`, its last `b`), or undefined. */
  way(a: Vec2, b: Vec2, ratio: number): Vec2[] | undefined
  /** Material was cut since the last call (the grid's blocked positions are tested again). */
  changed(): void
}

/** DF436: the link search's cost unit, a spacing's fraction (a power of two: exact). */
const LINK_COST_UNIT = 1024
/** DF436: a diagonal step's cost in units (√2 rounded up: a diagonal never looks shorter than it is). */
const LINK_DIAGONAL = Math.ceil(LINK_COST_UNIT * Math.SQRT2)

function linkPlanner(f: Field, R: number, cell: number, inset: number): LinkPlanner {
  const g = f.g
  const spacing = Math.max(cell, Math.sqrt(8 * R * inset * 0.8) / Math.SQRT2)
  /** A length in whole cost units (DF436). */
  const units = (mm: number) => Math.round((mm / spacing) * LINK_COST_UNIT)
  const ni = Math.max(1, Math.ceil((g.nu * cell) / spacing))
  const nj = Math.max(1, Math.ceil((g.nv * cell) / spacing))
  const n = ni * nj
  /** 0 not tested, 1 free (for good: material is only removed), 2 blocked at `epochOf`. */
  const state = new Uint8Array(n)
  const epochOf = new Int32Array(n)
  let epoch = 0
  const gScore = new Float64Array(n)
  const from = new Int32Array(n)
  const seen = new Int32Array(n)
  let search = 0
  const freeAt = (x: number, y: number) => f.engagement(x, y, 0) === 0
  const nodeX = (k: number) => g.x0 + ((k % ni) + 0.5) * spacing
  const nodeY = (k: number) => g.y0 + (Math.floor(k / ni) + 0.5) * spacing
  const nodeFree = (k: number): boolean => {
    const st = state[k]!
    if (st === 1) return true
    if (st === 2 && epochOf[k] === epoch) return false
    const ok = freeAt(nodeX(k), nodeY(k))
    state[k] = ok ? 1 : 2
    epochOf[k] = epoch
    return ok
  }
  /** The open points between `a` and `b` (not the ends) are free. */
  const straight = (a: Vec2, b: Vec2): boolean => {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1])
    const m = Math.ceil(L / spacing)
    for (let k = 1; k < m; k++)
      if (!freeAt(a[0] + ((b[0] - a[0]) * k) / m, a[1] + ((b[1] - a[1]) * k) / m)) return false
    return true
  }
  /** Free nodes within two spacings of `p` that see it straight, nearest first. */
  const near = (p: Vec2): number[] => {
    const i0 = Math.floor((p[0] - g.x0) / spacing)
    const j0 = Math.floor((p[1] - g.y0) / spacing)
    const out: { k: number; d: number }[] = []
    for (let j = j0 - 2; j <= j0 + 2; j++)
      for (let i = i0 - 2; i <= i0 + 2; i++) {
        if (i < 0 || j < 0 || i >= ni || j >= nj) continue
        const k = j * ni + i
        if (!nodeFree(k)) continue
        const q: Vec2 = [nodeX(k), nodeY(k)]
        if (straight(p, q)) out.push({ k, d: Math.hypot(q[0] - p[0], q[1] - p[1]) })
      }
    return out.sort((x, y) => x.d - y.d || x.k - y.k).map((x) => x.k)
  }
  // a binary heap of nodes by f = g + h in whole units (ties to the lower node: deterministic)
  const heap: number[] = []
  const fs: number[] = []
  const before = (fa: number, ka: number, fb: number, kb: number) =>
    fa < fb || (fa === fb && ka < kb)
  const push = (k: number, fk: number) => {
    let i = heap.length
    heap.push(k)
    fs.push(fk)
    while (i > 0) {
      const up = (i - 1) >> 1
      if (!before(fk, k, fs[up]!, heap[up]!)) break
      heap[i] = heap[up]!
      fs[i] = fs[up]!
      i = up
    }
    heap[i] = k
    fs[i] = fk
  }
  const pop = (): number => {
    const top = heap[0]!
    const k = heap.pop()!
    const fk = fs.pop()!
    if (heap.length > 0) {
      let i = 0
      for (;;) {
        const l = 2 * i + 1
        if (l >= heap.length) break
        const r = l + 1
        const c = r < heap.length && before(fs[r]!, heap[r]!, fs[l]!, heap[l]!) ? r : l
        if (!before(fs[c]!, heap[c]!, fk, k)) break
        heap[i] = heap[c]!
        fs[i] = fs[c]!
        i = c
      }
      heap[i] = k
      fs[i] = fk
    }
    return top
  }
  const STEPS: readonly (readonly [number, number, number])[] = [
    [1, 0, LINK_COST_UNIT],
    [-1, 0, LINK_COST_UNIT],
    [0, 1, LINK_COST_UNIT],
    [0, -1, LINK_COST_UNIT],
    [1, 1, LINK_DIAGONAL],
    [-1, 1, LINK_DIAGONAL],
    [1, -1, LINK_DIAGONAL],
    [-1, -1, LINK_DIAGONAL],
  ]
  return {
    changed: () => {
      epoch++
    },
    way: (a, b, ratio) => {
      if (straight(a, b)) return [a, b]
      const most = ratio * Math.hypot(b[0] - a[0], b[1] - a[1])
      const starts = near(a)
      if (starts.length === 0) return undefined
      const goals = new Set(near(b))
      if (goals.size === 0) return undefined
      search++
      heap.length = 0
      fs.length = 0
      const h = (k: number) => units(Math.hypot(nodeX(k) - b[0], nodeY(k) - b[1]))
      const cap = units(1.09 * most + 4 * spacing)
      for (const k of starts) {
        const g0 = units(Math.hypot(nodeX(k) - a[0], nodeY(k) - a[1]))
        seen[k] = search
        gScore[k] = g0
        from[k] = -1
        push(k, g0 + h(k))
      }
      let end = -1
      while (heap.length > 0) {
        const fk = fs[0]!
        const k = pop()
        // the grid's way is at most ≈ 8 % longer than the straightest one (pulled below)
        if (fk > cap) break
        if (fk > gScore[k]! + h(k)) continue
        if (goals.has(k)) {
          end = k
          break
        }
        const gk = gScore[k]!
        const i = k % ni
        const j = Math.floor(k / ni)
        for (const [di, dj, w] of STEPS) {
          const ii = i + di
          const jj = j + dj
          if (ii < 0 || jj < 0 || ii >= ni || jj >= nj) continue
          const q = jj * ni + ii
          const gq = gk + w
          if (seen[q] === search && gScore[q]! <= gq) continue
          if (!nodeFree(q)) continue
          seen[q] = search
          gScore[q] = gq
          from[q] = k
          push(q, gq + h(q))
        }
      }
      if (end < 0) return undefined
      const nodes: Vec2[] = [b]
      for (let k = end; k >= 0; k = from[k]!) nodes.push([nodeX(k), nodeY(k)])
      nodes.push(a)
      nodes.reverse()
      // pulled straight: from each kept point the farthest one it sees (galloping, then halving)
      const out: Vec2[] = [a]
      let at = 0
      while (at < nodes.length - 1) {
        let ok = at + 1
        let span = 1
        while (ok + span < nodes.length && straight(nodes[at]!, nodes[ok + span]!)) {
          ok += span
          span *= 2
        }
        for (let half = span >> 1; half >= 1; half >>= 1)
          if (ok + half < nodes.length && straight(nodes[at]!, nodes[ok + half]!)) ok += half
        out.push(nodes[ok]!)
        at = ok
      }
      return pathLength(out) <= most + 1e-9 ? out : undefined
    },
  }
}

/** Length of a polyline (mm). */
export const pathLength = (pts: readonly Vec2[]): number => {
  let L = 0
  for (let k = 1; k < pts.length; k++)
    L += Math.hypot(pts[k]![0] - pts[k - 1]![0], pts[k]![1] - pts[k - 1]![1])
  return L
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
  /** AC4b: the side its material was on (`tm`: climb's; the other: a both-ways return). */
  readonly side: number
  /**
   * DF261 air-cut trimming: the leading steps in clear air (no engagement read, no cell cleared)
   * the link may take instead, straight from the start (0: none): the cut starts at
   * `points[lead]`.
   */
  readonly lead: number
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
  const step = input.step ?? D / 30
  const inset = Math.min(PROBE_INSET, step * INSET_PER_STEP)
  const probe = R - inset
  const f = new Field(g, R, probe)
  const tol = cell / 4
  const seeded = input.seed !== undefined
  // tool centres: the piece shrunk by a cell (a centre anywhere in an allowed cell is inside it)
  const inner = port.offset(region, cell)
  if (inner.isErr()) return Err(inner.unwrapErr())
  rasterize(regionPolys(inner.unwrap(), tol), g, f.allowed)
  // the material to cut: within reach of the piece, two cells in from the edge of that reach
  const reach = port.offset(region, -(R - 2 * cell))
  if (reach.isErr()) return Err(reach.unwrapErr())
  rasterize(regionPolys(reach.unwrap(), tol), g, f.target)
  f.countTarget()
  if (input.seed !== undefined && input.seed.pieces.length > 0) {
    // the seed shrunk by the chords' tolerance: its polygon never reaches past it
    const sh = port.offset(input.seed, SEED_CHORD)
    if (sh.isErr()) return Err(sh.unwrapErr())
    f.seed(regionPolys(sh.unwrap(), SEED_CHORD))
  }

  const ae = Math.min(input.optimalLoad, R)
  const limitDeg = loadAngle(ae, R)
  const limit = probeLimit(ae, R, probe) - GUARD_DEG
  /** AC4b: a both-ways return's limit (at `BOTH_WAYS_LOAD` of the optimal load). */
  const backLimit = probeLimit(BOTH_WAYS_LOAD * ae, R, probe) - GUARD_DEG
  const rho = Math.max(input.minCuttingRadius ?? MIN_CUTTING_RADIUS * D, 1e-3)
  /** Toward the material: clockwise for climb (material on the right). */
  const tm = climb ? -1 : 1
  const AIR_START = 2 * Math.PI * rho + 2 * R
  const AIR_END = R / 2

  const hc = helix.center
  const angle = -Math.PI / 2
  const start: Vec2 = [
    hc[0] + helix.radius * Math.cos(angle),
    hc[1] + helix.radius * Math.sin(angle),
  ]

  const cuts: AdaptiveCut[] = []
  const tracks: Track[] = []
  let stepCount = 0
  let passMax = 0
  // SM-8: a seeded level starts where its seed meets material, nearest the piece's middle
  // PF7: one entered from the waste or outside the stock starts where its entry ended
  let here: Vec2 = seeded
    ? (input.from ?? [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2])
    : start
  /** The tool stands at `here` (a seeded level: after its first cut, or its PF7 entry). */
  let started = !seeded || input.from !== undefined
  let bored = false
  const tick = (): AppResult<void> =>
    ++stepCount % STEP_BATCH === 0
      ? steps.step({
          done: g.nu * g.nv - f.left,
          total: g.nu * g.nv,
          label: 'adaptive',
        })
      : Ok(undefined)

  /** The tool ends clear of material at `p` (a rapid lift there meets nothing). */
  const free = (p: Vec2): boolean => f.clearAt(p[0], p[1])
  const links = linkPlanner(f, R, cell, inset)
  const linkTo = (a: Vec2, b: Vec2): AdaptiveLink => {
    const path = links.way(a, b, KEEP_DOWN_RATIO)
    return path === undefined ? { kind: 'retract' } : { kind: 'stay', path }
  }

  /** Material within reach on the cutting side of a start at `p` heading `hd`. */
  const hasWork = (p: Vec2, hd: number, side = tm): boolean => {
    for (const da of [0, -0.5, 0.5, -1, 1])
      for (const d of [R + 2 * cell, R + ae / 2, R + ae, R + 2 * ae]) {
        const a = hd + side * (Math.PI / 2 + da)
        if (f.workAt(p[0] + d * Math.cos(a), p[1] + d * Math.sin(a))) return true
      }
    return false
  }

  /** AC5: probes round a start (`seat`) and a stuck pass (`arcHeading`). */
  const SEAT_PROBES = 180
  /**
   * AC5: a start seated beside the material: from the free position `p0`, moved towards the
   * nearest material (the mean direction of the material on the first circle round it, growing
   * from R by two cells, that meets any) to the farthest position on that way that is free and
   * inside the piece; its heading `h0` kept. A frontier start lies up to R + ae from the
   * material: its pass turned into the material at the minimum radius in the air and met it
   * head-on, no heading held the limit, the pass was dropped and the frontier ran out of starts
   * (the SM-8b stalls, seeded or not).
   */
  const seat = (p0: Vec2, h0: number): { p: Vec2; h: number } => {
    let p = p0
    const most = 2 * ae + 4 * cell
    // the material's directions on the circle of radius r round q (indices of SEAT_PROBES)
    const hits = (q: Vec2, r: number): boolean[] => {
      const out: boolean[] = []
      for (let k = 0; k < SEAT_PROBES; k++) {
        const a = (k * 2 * Math.PI) / SEAT_PROBES
        out.push(f.material(q[0] + r * Math.cos(a), q[1] + r * Math.sin(a)))
      }
      return out
    }
    const mean = (h: boolean[]): number => {
      let mx = 0
      let my = 0
      h.forEach((on, k) => {
        if (!on) return
        mx += Math.cos((k * 2 * Math.PI) / SEAT_PROBES)
        my += Math.sin((k * 2 * Math.PI) / SEAT_PROBES)
      })
      return Math.atan2(my, mx)
    }
    for (let r = R + 2 * cell; r <= R + most; r += 2 * cell) {
      const h = hits(p, r)
      if (!h.some((x) => x)) continue
      const m = mean(h)
      const d = r - R - 2 * cell
      const c = Math.cos(m)
      const sn = Math.sin(m)
      const n = Math.ceil(d / cell)
      for (let k = n; k >= 1; k--) {
        const x = p[0] + (k * d * c) / n
        const y = p[1] + (k * d * sn) / n
        if (f.isAllowed(x, y) && f.engagement(x, y, 0) === 0) {
          p = [x, y]
          break
        }
      }
      break
    }
    return { p, h: h0 }
  }

  /**
   * AC5: the heading at `p` along the material's edge with the material on `side` and none
   * ahead: the longest run of material on the circle R + 3 cells round `p`, its end away from
   * `side`, turned a quarter towards the travel. Undefined: no material round `p`, or all round.
   */
  const arcHeading = (p: Vec2, side: number): number | undefined => {
    const h: boolean[] = []
    for (let k = 0; k < SEAT_PROBES; k++) {
      const a = (k * 2 * Math.PI) / SEAT_PROBES
      h.push(f.material(p[0] + (R + 3 * cell) * Math.cos(a), p[1] + (R + 3 * cell) * Math.sin(a)))
    }
    if (h.every((x) => x) || !h.some((x) => x)) return undefined
    let best = -1
    let bestLen = 0
    // runs start after a miss (the circle has one at least)
    const first = h.findIndex((x) => !x)
    for (let k = 0; k < SEAT_PROBES;) {
      const i = (first + k) % SEAT_PROBES
      if (!h[i]) {
        k++
        continue
      }
      let len = 0
      while (k + len < SEAT_PROBES && h[(first + k + len) % SEAT_PROBES]) len++
      if (len > bestLen) {
        bestLen = len
        best = i
      }
      k += len
    }
    // material on the right (side −1): the run's counter-clockwise end; on the left: its clockwise end
    const da = (2 * Math.PI) / SEAT_PROBES
    const end = side < 0 ? (best + bestLen - 1) * da : best * da
    return end - side * (Math.PI / 2)
  }

  /** AC5: most turns on the spot in one pass. */
  const MAX_PIVOTS = 8
  const tmax = Math.min(step / rho, Math.PI / 4)
  /**
   * One step from `p` (the last heading `hd`, the last step's turn `turn`) with the material on
   * `side` (`tm`: climb's): the heading turned farthest towards the material within the turn
   * limit whose engagement stays ≤ `lim` (bisection), and its turn. The step stays whole: a
   * shorter one reads less, its front crescent thinner than the probe's inset (a pass in halved
   * steps read 35° here and 59° in the oracle). Reads the raster only.
   */
  const search = (
    p: Vec2,
    hd: number,
    turn: number | undefined,
    side: number,
    lim: number,
  ): { readonly pick: Probe | undefined; readonly turn: number } => {
    const ev = (s: number): Probe => {
      const a = hd + side * s
      const x = p[0] + step * Math.cos(a)
      const y = p[1] + step * Math.sin(a)
      return { x, y, a, e: f.isAllowed(x, y) ? f.engagement(x, y, lim) : Infinity, d: step }
    }
    const pick = ev(tmax)
    if (pick.e <= lim) return { pick, turn: tmax }
    // AC2: the boundary between the turns that hold the limit (sLo) and those over it (sHi),
    // first in a bracket round the last step's turn (the load changes little from step to
    // step), else over the whole range; then bisected to `res` (≈ 0.002 mm across the step)
    const res = (2 * tmax) / (1 << BISECT)
    let lo: Probe | undefined
    let sLo = -tmax
    let sHi = tmax
    if (turn !== undefined) {
      const w = tmax / 8
      const b1 = Math.min(tmax, turn + w)
      if (b1 < tmax) {
        const e1 = ev(b1)
        if (e1.e <= lim) {
          lo = e1
          sLo = b1
        } else sHi = b1
      }
      const a1 = Math.max(-tmax, turn - w)
      if (lo === undefined && a1 > -tmax) {
        const e2 = ev(a1)
        if (e2.e <= lim) {
          lo = e2
          sLo = a1
        } else sHi = a1
      }
    }
    if (lo === undefined) {
      const e3 = ev(-tmax)
      if (e3.e <= lim) lo = e3
    }
    if (lo !== undefined)
      while (sHi - sLo > res) {
        const mid = (sLo + sHi) / 2
        const m = ev(mid)
        if (m.e <= lim) {
          sLo = mid
          lo = m
        } else sHi = mid
      }
    return { pick: lo, turn: sLo }
  }

  /**
   * One pass from `p` heading `hd`; returns its points (the first is `p`). AC4: the air after its
   * last cutting step is not run (the raster forgets it: `Field.rollback`), so a pass that never
   * cuts has no point but its start.
   */
  /** DF261: the tool's disc clear all along the straight from `a` to `b` (every cell or so). */
  const chordClear = (a: Vec2, b: Vec2): boolean => {
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / cell))
    for (let k = 0; k <= n; k++) {
      const x = a[0] + ((b[0] - a[0]) * k) / n
      const y = a[1] + ((b[1] - a[1]) * k) / n
      if (!f.isAllowed(x, y) || f.engagement(x, y, 0) > 0) return false
    }
    return true
  }
  const runPass = (p0: Vec2, h0: number, side: number, lim: number): AppResult<Track> => {
    const points: Vec2[] = [p0]
    const headings: number[] = [h0]
    const deg: number[] = [0]
    /** The raster's own readings, where `deg` counts the turn (DF1306). */
    const read: number[] = [0]
    let p = p0
    let hd = h0
    let air = 0
    let cut = false
    let removedArea = 0
    /** AC4: points up to the last step that cut and the area cleared by then. */
    let kept = 1
    let keptArea = 0
    f.logging = true
    f.mark()
    /** The last step's turn toward the material (rad), where the next step's search starts. */
    let turn: number | undefined
    let pivots = 0
    /** DF261: the steps so far all in clear air, and the last one a link may go to straight. */
    let clear = true
    let lead = 0
    for (;;) {
      const t = tick()
      if (t.isErr()) return Err(t.unwrapErr())
      let found = search(p, hd, turn, side, lim)
      let pivoted = false
      if (found.pick === undefined && pivots < MAX_PIVOTS) {
        // AC5: stuck (every heading within the turn reads over the limit: the material ahead
        // closes in faster than the pass can turn, in a channel or a front at a wide stepover):
        // turn on the spot to run along the material's edge, a sharp corner in the pass
        const h2 = arcHeading(p, side)
        if (h2 !== undefined) {
          const again = search(p, h2, undefined, side, lim)
          if (again.pick !== undefined) {
            pivots++
            found = again
            pivoted = true
          }
        }
      }
      const pick = found.pick
      turn = found.turn
      if (pick === undefined) break
      touch(pick.x, pick.y)
      // DF261: whether the start sees this step straight through clear air, before the step
      // stamps (the field is still as the link found it: the steps before cleared nothing)
      const straight = clear && pick.e === 0 && chordClear(p0, [pick.x, pick.y])
      const removed = f.stamp(pick.x, pick.y, p) * cell * cell
      removedArea += removed
      p = [pick.x, pick.y]
      hd = Math.atan2(Math.sin(pick.a), Math.cos(pick.a))
      points.push(p)
      headings.push(hd)
      read.push(pick.e)
      deg.push(pivoted ? pick.e : turnedDeg(pick.e, found.turn, limit))
      if (clear && pick.e === 0 && removed === 0) {
        if (straight) lead = points.length - 1
      } else clear = false
      // air: the step reads no engagement or clears (almost) nothing new
      if (pick.e < AIR_DEG || removed < AIR_SHARE * ae * pick.d) air += pick.d
      else {
        air = 0
        cut = true
        kept = points.length
        keptArea = removedArea
        f.mark()
      }
      if (cut ? air >= AIR_END : air >= AIR_START) break
      if (points.length > MAX_PASS_STEPS) break
    }
    // AC4: the air after the last step that cut is not run, the link to the next cut starts there
    f.rollback()
    f.logging = false
    points.length = kept
    headings.length = kept
    deg.length = kept
    read.length = kept
    removedArea = keptArea
    for (const d of read) if (d > passMax) passMax = d
    // its start is the point it was started from: never a start again
    return Ok({
      points,
      deg,
      headings,
      next: 1,
      removed: removedArea,
      side,
      lead: Math.min(lead, kept - 1),
    })
  }

  /**
   * A start where no track offers one: the cleared tool position nearest the tool, on a grid of
   * `gs`, with material to cut within R + a_e (each grid point tried once); heading with the
   * material on the cutting side. AC2: the grid's states are kept between calls and only the
   * points near what was cut since are looked at again (`touch`): a point's state depends on the
   * cells within `reach` of it, which change only under a disc stamped within `reach` + R. The
   * choice is the one a full scan makes (nearest, ties to the lower row, then column).
   */
  const gs = Math.max(4 * cell, ae / 2)
  const WORK_PROBES = 36
  const ni = Math.ceil((g.nu * cell) / gs)
  const nj = Math.ceil((g.nv * cell) / gs)
  /** 0 to look at, 1 dead (outside, tried, or no work round it: work only shrinks), 2 waiting (not clear), 3 a candidate. */
  const state = new Uint8Array(ni * nj)
  const DEAD = 1
  const WAITING = 2
  const CANDIDATE = 3
  const candidates: number[] = []
  // the blocks of grid points a stamp may change (a block spans the change radius)
  const changeRadius = 2 * R + Math.max(ae, 2 * cell) + 3 * cell
  const bs = Math.max(1, Math.ceil(changeRadius / gs))
  const bi = Math.ceil(ni / bs)
  const bj = Math.ceil(nj / bs)
  const touched = new Uint8Array(bi * bj)
  const touchedList: number[] = []
  let all = true
  const touch = (x: number, y: number) => {
    const i = Math.floor((x - g.x0) / gs / bs)
    const j = Math.floor((y - g.y0) / gs / bs)
    if (i < 0 || j < 0 || i >= bi || j >= bj) return
    const k = j * bi + i
    if (touched[k] === 0) {
      touched[k] = 1
      touchedList.push(k)
    }
  }
  // the probes round a grid point: 36 directions at three distances (cos, sin, distance)
  const WX: number[] = []
  const WY: number[] = []
  const WC: number[] = []
  const WS: number[] = []
  for (let k = 0; k < WORK_PROBES; k++) {
    const a = (k * 2 * Math.PI) / WORK_PROBES
    for (const r of [R + 2 * cell, R + ae / 2, R + ae]) {
      WC.push(Math.cos(a))
      WS.push(Math.sin(a))
      WX.push(r * Math.cos(a))
      WY.push(r * Math.sin(a))
    }
  }
  /** Material to cut round (x, y): the probes on it (up to `enough`) and their mean direction. */
  const work = (
    x: number,
    y: number,
    enough = Infinity,
  ): { hits: number; mx: number; my: number } => {
    let mx = 0
    let my = 0
    let hits = 0
    for (let k = 0; k < WX.length && hits < enough; k++) {
      if (!f.workAt(x + WX[k]!, y + WY[k]!)) continue
      mx += WC[k]!
      my += WS[k]!
      hits++
    }
    return { hits, mx, my }
  }
  const look = (key: number) => {
    const st = state[key]!
    if (st === DEAD) return
    const x = g.x0 + ((key % ni) + 0.5) * gs
    const y = g.y0 + (Math.floor(key / ni) + 0.5) * gs
    if (!f.isAllowed(x, y)) state[key] = DEAD
    else if (!f.clearAt(x, y)) state[key] = WAITING
    else if (work(x, y, 2).hits < 2) state[key] = DEAD
    else {
      if (st !== CANDIDATE) candidates.push(key)
      state[key] = CANDIDATE
    }
  }
  const frontier = (): { p: Vec2; h: number } | undefined => {
    if (all) {
      for (let k = 0; k < ni * nj; k++) look(k)
      all = false
    } else {
      for (const t of touchedList) {
        const ti = t % bi
        const tj = Math.floor(t / bi)
        for (let j = Math.max(0, (tj - 1) * bs); j < Math.min(nj, (tj + 2) * bs); j++)
          for (let i = Math.max(0, (ti - 1) * bs); i < Math.min(ni, (ti + 2) * bs); i++)
            look(j * ni + i)
      }
    }
    for (const t of touchedList) touched[t] = 0
    touchedList.length = 0
    let best = -1
    let bestD = Infinity
    let w = 0
    for (const key of candidates) {
      if (state[key] !== CANDIDATE) continue
      candidates[w++] = key
      const d = Math.hypot(
        g.x0 + ((key % ni) + 0.5) * gs - here[0],
        g.y0 + (Math.floor(key / ni) + 0.5) * gs - here[1],
      )
      if (d < bestD || (d === bestD && key < best)) {
        bestD = d
        best = key
      }
    }
    candidates.length = w
    if (best < 0) return undefined
    state[best] = DEAD
    const p: Vec2 = [g.x0 + ((best % ni) + 0.5) * gs, g.y0 + (Math.floor(best / ni) + 0.5) * gs]
    const { mx, my } = work(p[0], p[1])
    const m = Math.atan2(my, mx)
    return seat(p, m - tm * (Math.PI / 2))
  }

  /**
   * AC5: a start for material the frontier misses (its grid and probes are coarse: a scrap
   * between passes, a front whose clear positions the corners beside it block). The material's
   * edge cells inside the tool-centre region (exact at their centres), nearest the tool first,
   * each tried once: a free position R + 2 cells from it in one of `SCRAP_DIRS` directions,
   * seated (`seat`), heading with the material on the cutting side. Built once when the
   * frontier first runs dry; cells cut since are skipped. Without it a scrap of 0.1–0.2 mm²
   * between passes was left (and read as a stall).
   */
  let scraps: number[] | undefined
  const SCRAP_DIRS = 24
  const scrap = (): { p: Vec2; h: number } | undefined => {
    const { nu, nv } = g
    const at = (c: number): Vec2 => [
      g.x0 + ((c % nu) + 0.5) * cell,
      g.y0 + (Math.floor(c / nu) + 0.5) * cell,
    ]
    const isMat = (c: number) =>
      f.target[c] === 1 && f.allowed[c] === 1 && f.cleared[c] === 0 && f.centreMaterial(c)
    if (scraps === undefined) {
      scraps = []
      for (let c = 0; c < nu * nv; c++) {
        if (!isMat(c) || !f.centreUncut(c)) continue
        const i = c % nu
        const j = Math.floor(c / nu)
        // an edge cell: a neighbour not material
        if (
          (i > 0 && !isMat(c - 1)) ||
          (i < nu - 1 && !isMat(c + 1)) ||
          (j > 0 && !isMat(c - nu)) ||
          (j < nv - 1 && !isMat(c + nu))
        )
          scraps.push(c)
      }
    }
    for (;;) {
      let best = -1
      let bestD = Infinity
      let w = 0
      for (const c of scraps) {
        if (!isMat(c)) continue
        scraps[w++] = c
        const q = at(c)
        const d = Math.hypot(q[0] - here[0], q[1] - here[1])
        if (d < bestD) {
          bestD = d
          best = c
        }
      }
      scraps.length = w
      if (best < 0) return undefined
      scraps.splice(scraps.indexOf(best), 1)
      const q = at(best)
      const r = R + 2 * cell
      for (let k = 0; k < SCRAP_DIRS; k++) {
        const a = (k * 2 * Math.PI) / SCRAP_DIRS
        const x = q[0] + r * Math.cos(a)
        const y = q[1] + r * Math.sin(a)
        if (!f.isAllowed(x, y) || f.engagement(x, y, 0) > 0) continue
        const m = a + Math.PI
        return seat([x, y], m - tm * (Math.PI / 2))
      }
    }
  }

  /**
   * AC4b both ways: where the last pass ended, turned round with the material on the other side
   * (a conventional return after a climb pass, at `BOTH_WAYS_LOAD` of the optimal load; a climb
   * pass after a return): the next pass's first try, with no link at all.
   */
  const backFrom = (tr: Track): { p: Vec2; h: number; side: number } | undefined =>
    input.bothWays === true && tr.points.length > 1
      ? { p: tr.points.at(-1)!, h: tr.headings.at(-1)! + Math.PI, side: -tr.side }
      : undefined
  /** The bore (the helix's swept disc) and the first pass from its end, tangent to it. */
  const bore = (): AppResult<Track> => {
    bored = true
    f.stamp(hc[0], hc[1], undefined, helix.radius + R)
    touch(hc[0], hc[1])
    const first = runPass(start, angle - tm * (Math.PI / 2), tm, limit)
    if (first.isErr()) return first
    tracks.push(first.unwrap())
    here = first.unwrap().points.at(-1)!
    started = true
    cuts.push({
      kind: 'pass',
      points: first.unwrap().points,
      deg: first.unwrap().deg,
      link: { kind: 'stay', path: [start] },
      free: free(here),
    })
    return first
  }
  let back: { p: Vec2; h: number; side: number } | undefined
  if (!seeded) {
    const first = bore()
    if (first.isErr()) return Err(first.unwrapErr())
    back = backFrom(first.unwrap())
  } else if (input.from !== undefined && input.fromHeading !== undefined) {
    // PF7: the first pass from where the entry ended, along its line (its slot is cleared)
    for (const h of [input.fromHeading, input.fromHeading + Math.PI]) {
      if (!hasWork(input.from, h)) continue
      const r = runPass(input.from, h, tm, limit)
      if (r.isErr()) return Err(r.unwrapErr())
      const tr = r.unwrap()
      links.changed()
      if (tr.points.length <= 1) continue
      if (tr.removed >= MIN_PASS_SHARE * ae * R) tracks.push(tr)
      here = tr.points.at(-1)!
      const lead = tr.lead
      cuts.push({
        kind: 'pass',
        points: lead === 0 ? tr.points : tr.points.slice(lead),
        deg: lead === 0 ? tr.deg : [0, ...tr.deg.slice(lead + 1)],
        link: { kind: 'stay', path: lead === 0 ? [input.from] : [input.from, tr.points[lead]!] },
        free: free(here),
      })
      back = backFrom(tr)
      break
    }
  }

  /**
   * DF1091: where the passes along the material at a start `s` come from: from it back along the
   * material's edge (in the air beside it, the material on the passes' cutting side) to where the
   * edge ends (a wall, or no material on that side). Started there a pass runs the edge's whole
   * length. From a point along it the stretch behind the start stayed: each later pass, started
   * at the first point of the last one that still saw material, began a little farther on, and
   * what stood behind them was left to hundreds of short passes across it. An edge that closes on
   * itself (material all round a cleared area) has no end, and an end nearer than `EDGE_BACK` R
   * is not worth the way: `s` as it is. Reads the raster only.
   */
  const edgeStart = (s: { p: Vec2; h: number }): AppResult<{ p: Vec2; h: number }> => {
    let p = s.p
    let hd = s.h + Math.PI
    let turn: number | undefined
    let far = false
    // the way may end up going round something else (an island) without coming back to `s`: a
    // mark moved on after 64, 128, 256 … steps is met again there
    let mark = p
    let markFar = false
    let next = 64
    for (let n = 0; n < MAX_PASS_STEPS; n++) {
      const t = tick()
      if (t.isErr()) return Err(t.unwrapErr())
      if (!hasWork(p, hd, -tm)) break
      const { pick, turn: got } = search(p, hd, turn, -tm, 0)
      if (pick === undefined) break
      p = [pick.x, pick.y]
      hd = pick.a
      turn = got
      const d = Math.hypot(p[0] - s.p[0], p[1] - s.p[1])
      if (d > 2 * R) far = true
      else if (far && d < R) return Ok(s)
      const dm = Math.hypot(p[0] - mark[0], p[1] - mark[1])
      if (dm > 2 * step) markFar = true
      else if (markFar && dm < step) return Ok(s)
      if (n === next) {
        mark = p
        markFar = false
        next *= 2
      }
    }
    if (Math.hypot(p[0] - s.p[0], p[1] - s.p[1]) < EDGE_BACK * R) return Ok(s)
    return Ok({ p, h: hd + Math.PI })
  }

  // later passes: the latest track's first point that still sees material, else older tracks'
  const spacing = Math.max(1, Math.round(R / 2 / step))
  for (;;) {
    let found: { p: Vec2; h: number; side: number } | undefined
    if (back !== undefined && hasWork(back.p, back.h, back.side)) found = back
    const turned = found !== undefined
    /** Started where it stands: a return's end, a scrap (no edge worth following back). */
    let still = turned
    back = undefined
    for (let t = tracks.length - 1; t >= 0 && found === undefined; t--) {
      const tr = tracks[t]!
      while (tr.next < tr.points.length) {
        const i = tr.next
        tr.next = i + spacing
        // a climb pass from a point of a return runs the other way along it
        const h = tr.headings[i]! + (tr.side === tm ? 0 : Math.PI)
        if (hasWork(tr.points[i]!, h)) {
          found = { p: tr.points[i]!, h, side: tm }
          break
        }
      }
      if (tr.next >= tr.points.length) tracks.splice(t, 1)
    }
    if (found === undefined) {
      const fr = frontier()
      if (fr !== undefined) found = { ...fr, side: tm }
    }
    if (found === undefined) {
      const sc = scrap()
      if (sc !== undefined) found = { ...sc, side: tm }
      still = true
    }
    // SM-8: a seed with no start next to material (no cleared room for the disc there) is
    // entered by the helix as an unseeded level is
    if (found === undefined && seeded && !bored && cuts.length === 0 && f.uncovered()) {
      const first = bore()
      if (first.isErr()) return Err(first.unwrapErr())
      back = backFrom(first.unwrap())
      continue
    }
    if (found === undefined) break
    // DF1091: from the end of the edge the passes come from; one that cuts nothing there (the
    // raster is then as it was): from the start itself
    const at = still ? Ok(found) : edgeStart(found)
    if (at.isErr()) return Err(at.unwrapErr())
    let link: AdaptiveLink = { kind: 'retract' }
    let made: Track | undefined
    for (const s of at.unwrap() === found ? [found] : [at.unwrap(), found]) {
      if (turned) link = { kind: 'stay', path: [here] }
      else if (started) link = linkTo(here, s.p)
      const r = runPass(s.p, s.h, found.side, found.side === tm ? limit : backLimit)
      if (r.isErr()) return Err(r.unwrapErr())
      made = r.unwrap()
      if (made.points.length > 1) break
    }
    const tr = made!
    links.changed()
    if (tr.points.length > 1) {
      // a pass that cleared next to nothing offers no starts (no endless retries from its points)
      if (tr.removed >= MIN_PASS_SHARE * ae * R) tracks.push(tr)
      here = tr.points.at(-1)!
      started = true
      // DF261: the leading air is not cut: the link goes on straight through it (the disc clear
      // all along) to where the pass meets material, at the link's feed and lift
      const lead = tr.lead
      cuts.push({
        kind: 'pass',
        points: lead === 0 ? tr.points : tr.points.slice(lead),
        deg: lead === 0 ? tr.deg : [0, ...tr.deg.slice(lead + 1)],
        link:
          lead === 0 || link.kind === 'retract'
            ? link
            : { kind: 'stay', path: [...link.path, tr.points[lead]!] },
        free: free(here),
        ...(tr.side === tm ? {} : { conventional: true as const }),
      })
      back = backFrom(tr)
    }
  }

  /**
   * The largest engagement (probe degrees) along `pts` (on T's boundary or inside it) cut in
   * order from the field as it is, then the field restored (a dry run); it stops once over the
   * peels' limit.
   */
  const dryRun = (pts: readonly Vec2[], cap = limit): number => {
    let most = 0
    f.logging = true
    f.mark()
    let prev: Vec2 | undefined
    for (const p of pts) {
      const e = f.engagement(p[0], p[1], cap)
      if (e > most) most = e
      if (most > cap) break
      f.stamp(p[0], p[1], prev)
      prev = p
    }
    f.rollback()
    f.logging = false
    return most
  }
  /**
   * AC5 corner peeling (proposal § Corners, walls and rest material): at a sharp convex corner of
   * T (a tangent break turning inwards: the wall's corner is tighter than R + the allowance, a
   * roughing's T) the loop wraps material on a quarter of the tool or more, and the passes'
   * minimum radius leaves more (C4's recut read 99–101°). So the corner is peeled: stretches of T
   * opened by a radius r (its corners rounded at r, its edges kept; T's own lines and arcs) within
   * `PEEL_LEAD` R + the arc's tangent length of the corner, at falling r, each cut (a `loop` cut)
   * only if its dry run on the field holds the passes' limit; r from the minimum cutting radius
   * (up to `PEEL_UP` doublings while over the limit), then halved, a too-deep step retried at
   * 0.7 and 0.85 of the last r, down to `PEEL_FLOOR` D. The loop then runs round T opened by the
   * largest last radius: into the sharp corner it reads ≈ 110° however much was peeled (the
   * corner wraps the tool), so the corner's cusp (≤ (√2 − 1) r deep at 90°, in front of the
   * allowance) is left to the finishing. Returns the piece the loop runs on (`piece` itself
   * without such corners, or when no peel holds or opening splits the piece).
   */
  const peelCorners = (): AppResult<RegionPiece> => {
    const sharp: { k: Vec2; turn: number }[] = []
    for (const l of [piece.outer, ...piece.holes]) {
      const ring = loopRing(l)
      const n = ring.length
      for (let k = 0; k < n && n > 1; k++) {
        const a = tangentEnd(ring[(k - 1 + n) % n]!)
        const b = tangentAt(ring[k]!)
        const turn = Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1])
        if (turn > PEEL_TURN) sharp.push({ k: segPoint(ring[k]!, 0), turn })
      }
    }
    if (sharp.length === 0) return Ok(piece)
    /** T opened by r (its convex corners rounded at r), memoised. */
    const opened = new Map<number, Region>()
    const openAt = (r: number): AppResult<Region> => {
      const got = opened.get(r)
      if (got !== undefined) return Ok(got)
      const a = port.offset(region, r)
      if (a.isErr()) return Err(a.unwrapErr())
      const b = port.offset(a.unwrap(), -r)
      if (b.isErr()) return Err(b.unwrapErr())
      opened.set(r, b.unwrap())
      return Ok(b.unwrap())
    }
    /**
     * The peel at corner `c` for radius r: the stretch of T opened by r (its own lines and arcs,
     * in the loop's direction) whose points lie within reach of the corner round the nearest.
     */
    const peelAt = (c: { k: Vec2; turn: number }, r: number): AppResult<Seg[] | undefined> => {
      const o = openAt(r)
      if (o.isErr()) return Err(o.unwrapErr())
      const reach = r * Math.tan(c.turn / 2) + PEEL_LEAD * R
      let best: Seg[] | undefined
      let bestD = Infinity
      for (const pc of o.unwrap().pieces)
        for (const l of [pc.outer, ...pc.holes]) {
          const ring = loopRing(l, !climb)
          // points `step` / 2 apart along the ring: its piece and the fraction on it
          const at: { i: number; u: number; p: Vec2 }[] = []
          ring.forEach((sg, i) => {
            const n = Math.max(1, Math.ceil(segLength(sg) / (step / 2)))
            for (let k = 0; k < n; k++) at.push({ i, u: k / n, p: segPoint(sg, k / n) })
          })
          const m = at.length
          const dist = (x: number) => {
            const q = at[((x % m) + m) % m]!.p
            return Math.hypot(q[0] - c.k[0], q[1] - c.k[1])
          }
          let near = 0
          for (let x = 1; x < m; x++) if (dist(x) < dist(near)) near = x
          if (m === 0 || dist(near) >= bestD) continue
          let a = near
          let b = near
          while (b - a < m - 2 && dist(a - 1) <= reach) a--
          while (b - a < m - 2 && dist(b + 1) <= reach) b++
          if (b === a) continue
          const pa = at[((a % m) + m) % m]!
          const pb = at[((b % m) + m) % m]!
          const out: Seg[] = []
          if (pa.i === pb.i && pa.u < pb.u) out.push(segSlice(ring[pa.i]!, pa.u, pb.u))
          else {
            out.push(segSlice(ring[pa.i]!, pa.u, 1))
            for (let i = (pa.i + 1) % ring.length; i !== pb.i; i = (i + 1) % ring.length)
              out.push(ring[i]!)
            if (pb.u > 0) out.push(segSlice(ring[pb.i]!, 0, pb.u))
          }
          bestD = dist(near)
          best = out.filter((x) => segLength(x) > 1e-6)
        }
      return Ok(best !== undefined && best.length > 0 ? best : undefined)
    }
    /** A peel's points `step` / 2 apart (its start first), for the dry run. */
    const peelPoints = (segs: readonly Seg[]): Vec2[] => {
      const out: Vec2[] = [segPoint(segs[0]!, 0)]
      for (const sg of segs) {
        const n = Math.max(1, Math.ceil(segLength(sg) / (step / 2)))
        for (let k = 1; k <= n; k++) out.push(segPoint(sg, k / n))
      }
      return out
    }
    const holds = (segs: Seg[] | undefined): segs is Seg[] =>
      segs !== undefined && dryRun(peelPoints(segs)) <= limit
    /**
     * DF261 air-cut trimming: the peel without its ends in the air by the passes' own rule (a dry
     * run's steps reading under `AIR_DEG` or clearing under `AIR_SHARE` of a_e per mm: T's edges
     * either side of the arc, which the passes cleared up to a sliver the loop takes on the same
     * edges), the point before the first that cuts kept as its start; undefined when none cuts.
     */
    const trimPeel = (segs: readonly Seg[]): Seg[] | undefined => {
      const at: { s: number; p: Vec2 }[] = [{ s: 0, p: segPoint(segs[0]!, 0) }]
      let s0 = 0
      for (const sg of segs) {
        const L = segLength(sg)
        const n = Math.max(1, Math.ceil(L / (step / 2)))
        for (let k = 1; k <= n; k++) at.push({ s: s0 + (L * k) / n, p: segPoint(sg, k / n) })
        s0 += L
      }
      f.logging = true
      f.mark()
      let first = -1
      let last = -1
      let prev: { s: number; p: Vec2 } | undefined
      for (const [i, q] of at.entries()) {
        const e = f.engagement(q.p[0], q.p[1])
        const removed = f.stamp(q.p[0], q.p[1], prev?.p) * cell * cell
        // the start is judged by the step from it (it reads the disc's whole front)
        const air = prev === undefined || e < AIR_DEG || removed < AIR_SHARE * ae * (q.s - prev.s)
        prev = q
        if (!air) {
          if (first < 0) first = i
          last = i
        }
      }
      f.rollback()
      f.logging = false
      if (first < 0) return undefined
      const a = at[Math.max(0, first - 1)]!.s
      const b = at[last]!.s
      return a <= 1e-9 && b >= s0 - 1e-9 ? [...segs] : sliceSegs(segs, a, b)
    }
    let last = 0
    for (const c of sharp) {
      let r = rho
      let ok: { r: number; segs: Seg[] } | undefined
      // up from the minimum cutting radius until a peel holds the limit
      for (let up = 0; up <= PEEL_UP && ok === undefined; up++, r *= 2) {
        const got = peelAt(c, r)
        if (got.isErr()) return Err(got.unwrapErr())
        const segs = got.unwrap()
        if (holds(segs)) ok = { r, segs }
      }
      if (ok === undefined) return Ok(piece)
      for (;;) {
        // cut the peel that held, then look for a smaller one
        const t = tick()
        if (t.isErr()) return Err(t.unwrapErr())
        // DF261: only the stretch that cuts is run (none: the peel is left out, the loop takes
        // the slivers on T's edges)
        const cut = trimPeel(ok.segs)
        if (cut !== undefined) {
          const p0 = segPoint(cut[0]!, 0)
          const link = started ? linkTo(here, p0) : ({ kind: 'retract' } as const)
          started = true
          let prev: Vec2 = p0
          f.stamp(prev[0], prev[1])
          const segDeg: number[] = []
          for (const sg of cut) {
            const n = Math.max(1, Math.ceil(segLength(sg) / (step / 2)))
            let segMax = 0
            for (let k = 1; k <= n; k++) {
              const p = segPoint(sg, k / n)
              const e = f.engagement(p[0], p[1])
              if (e > passMax) passMax = e
              if (e > segMax) segMax = e
              f.stamp(p[0], p[1], prev)
              touch(p[0], p[1])
              prev = p
            }
            segDeg.push(segMax)
          }
          links.changed()
          here = prev
          cuts.push({ kind: 'loop', ring: cut, segDeg, link, free: free(here) })
        }
        let next: { r: number; segs: Seg[] } | undefined
        for (const k of [0.5, 0.7, 0.85]) {
          const rr = ok.r * k
          if (rr < PEEL_FLOOR * D) break
          const got = peelAt(c, rr)
          if (got.isErr()) return Err(got.unwrapErr())
          const segs = got.unwrap()
          if (holds(segs)) {
            next = { r: rr, segs }
            break
          }
        }
        if (next === undefined) break
        ok = next
      }
      last = Math.max(last, ok.r)
    }
    const o = openAt(last)
    if (o.isErr()) return Err(o.unwrapErr())
    const pcs = o.unwrap().pieces
    // the opened piece stands for T only if opening kept it whole
    if (pcs.length !== 1 || pcs[0]!.holes.length !== piece.holes.length) return Ok(piece)
    // what the rounded loop reaches (the corner cusps outside it are the finishing's)
    const reachR = port.offset(o.unwrap(), -(R - 2 * cell))
    if (reachR.isErr()) return Err(reachR.unwrapErr())
    loopReach = new Uint8Array(g.nu * g.nv)
    rasterize(regionPolys(reachR.unwrap(), tol), g, loopReach)
    return Ok(pcs[0]!)
  }
  /** AC5: the cells the rounded loop's tool reaches (undefined: T's own reach, `target`). */
  let loopReach: Uint8Array | undefined

  /**
   * DF261 air-cut trimming: the stretches of a loop (from its start, arc lengths `a`..`b` of
   * `total`) that clear something, by a dry run cut as the loop is (`step` / 2 apart): a stretch
   * runs from the sample before its first that clears a cell to its last (and, for a retract,
   * out to the samples whose discs are clear, `clearAt`, as the loop's start); stretches
   * apart by under `LOOP_GAP` R of air are one, and so is a stretch with the loop's end that
   * close. The air clears no cell, so the field after the stretches is the field after the whole
   * loop. None: the loop has nothing to cut.
   */
  interface Stretch {
    a: number
    b: number
    /** Its ends moved out to where the disc is clear (`clearAt`). */
    aClear: number
    bClear: number
  }
  const loopStretches = (ring: readonly Seg[]): { stretches: Stretch[]; total: number } => {
    const at: { s: number; cut: boolean; clear: boolean }[] = []
    let s0 = 0
    let prev: Vec2 | undefined
    f.logging = true
    f.mark()
    for (const sg of ring) {
      const L = segLength(sg)
      const n = Math.max(1, Math.ceil(L / (step / 2)))
      for (let k = 1; k <= n; k++) {
        const p = segPoint(sg, k / n)
        const clear = f.clearAt(p[0], p[1])
        at.push({ s: s0 + (L * k) / n, cut: f.stamp(p[0], p[1], prev) > 0, clear })
        prev = p
      }
      s0 += L
    }
    f.rollback()
    f.logging = false
    const out: Stretch[] = []
    for (const [i, x] of at.entries()) {
      if (!x.cut) continue
      const a = i === 0 ? 0 : at[i - 1]!.s
      // where the disc is clear before and after it (a retract comes down and lifts there)
      let h = i - 1
      while (h >= 0 && !at[h]!.clear) h--
      const aClear = h < 0 ? 0 : at[h]!.s
      let e = i
      while (e < at.length - 1 && !at[e]!.clear) e++
      const bClear = e === at.length - 1 ? s0 : at[e]!.s
      const last = out.at(-1)
      if (last !== undefined && a - last.b < LOOP_GAP * R) {
        last.b = x.s
        last.bClear = Math.max(last.b, bClear)
      } else
        out.push(
          a < LOOP_GAP * R
            ? { a: 0, aClear: 0, b: x.s, bClear: Math.max(x.s, bClear) }
            : { a, aClear, b: x.s, bClear: Math.max(x.s, bClear) },
        )
    }
    const tail = out.at(-1)
    if (tail !== undefined && s0 - tail.b < LOOP_GAP * R) {
      tail.b = s0
      tail.bClear = s0
    }
    return { stretches: out, total: s0 }
  }
  // SM-8b: what a seeded level's passes left inside the tool-centre region (shrunk by a cell, as
  // `allowed`): the passes clear it all when they work; left there, they stalled (the frontier
  // ran out of starts), and the loop would bite it at full width
  const stalledArea = seeded ? f.uncut(f.allowed) * cell * cell : 0
  // AC5 corner peeling: T's sharp convex corners (the walls' corners tighter than R + the
  // allowance) are peeled first by engagement-limited arcs at falling radii, and the loop rounds
  // them at the last radius peeled (`peelCorners`); without such corners, as before
  const peeled = peelCorners()
  if (peeled.isErr()) return Err(peeled.unwrapErr())
  const loopPiece = peeled.unwrap()
  // the boundary loop round every loop of the piece, from a point whose disc is clear (in T's
  // rounded corners it may read over the limit: the corner material the passes' minimum radius
  // left, AC1's exception up to `LOOP_MAX_DEG`)
  let loopMax = 0
  for (const l of [loopPiece.outer, ...loopPiece.holes]) {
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
    // DF261 air-cut trimming: only the stretches of the loop that clear something are cut (a
    // seeded level's loop on walls the seed cleared, SM-8, is left out whole); air between them
    // of at least `LOOP_GAP` R is linked over, shorter air is cut through
    const { stretches, total } = loopStretches(from)
    for (const [k, st] of stretches.entries()) {
      // the last stretch lifts where its disc is clear (what follows may be a retract)
      const b = k === stretches.length - 1 ? st.bClear : st.b
      let a = st.a
      let link: AdaptiveLink = started
        ? linkTo(here, segPoint(sliceSegs(from, a, b)[0] ?? from[0]!, 0))
        : { kind: 'retract' }
      if (link.kind === 'retract') {
        if (k > 0) {
          // no stay-down way over the air: cut through it, as before the trimming
          a = stretches[k - 1]!.b
          link = { kind: 'stay', path: [here] }
        } else {
          // a retract comes down where the disc is clear
          a = st.aClear
        }
      }
      const whole = a <= 1e-9 && b >= total - 1e-9
      const segs = whole ? [...from] : sliceSegs(from, a, b)
      if (segs.length === 0) continue
      started = true
      let prev: Vec2 | undefined
      if (!whole) {
        prev = segPoint(segs[0]!, 0)
        f.stamp(prev[0], prev[1])
      }
      const loop: LoopStretch[] = []
      for (const sg of segs) {
        const n = Math.max(1, Math.ceil(segLength(sg) / (step / 2)))
        const degs: number[] = []
        for (let j = 1; j <= n; j++) {
          const t = tick()
          if (t.isErr()) return Err(t.unwrapErr())
          const p = segPoint(sg, j / n)
          const e = f.engagement(p[0], p[1])
          if (e > loopMax) loopMax = e
          degs.push(e)
          f.stamp(p[0], p[1], prev)
          prev = p
        }
        pushAll(loop, cornerStretches(sg, degs, limit + MOVE_GUARD_DEG))
      }
      links.changed()
      here = whole || prev === undefined ? best.p : prev
      cuts.push({
        kind: 'loop',
        ring: loop.map((x) => x.seg),
        segDeg: loop.map((x) => x.deg),
        link,
        free: free(here),
      })
    }
  }
  // AC2: to the next level's helix through this level, whatever its length (no lift at all);
  // a seeded level's next one starts where its own seed meets material (SM-8)
  const toNextLevel = seeded ? undefined : links.way(here, start, Infinity)
  return Ok({
    helix: bored ? { center: hc, radius: helix.radius, angle } : undefined,
    cuts,
    limitDeg,
    probeLimitDeg: limit,
    passMaxDeg: passMax,
    loopMaxDeg: loopMax,
    leftArea: f.left * cell * cell,
    uncutArea: f.uncut(loopReach) * cell * cell,
    stalledArea,
    toNextLevel,
    cells: g.nu * g.nv,
    stepCount,
  })
}

// ------------------------------------------------------------------ pieces of a pocket

/**
 * The sharpest convex corner of a tool-centre region (its interior angle, degrees; 180 when it
 * has none): where its boundary turns towards the inside at a tangent break, with the arcs
 * tighter than `rho` next to it counted into the turn (a pass turns no tighter than `rho`).
 * Loops run with the region on their left (outer counter-clockwise, holes clockwise).
 */
export function sharpestCorner(piece: RegionPiece, rho: number): number {
  let best = 180
  for (const l of [piece.outer, ...piece.holes]) {
    const ring = loopRing(l)
    const n = ring.length
    if (n === 0) continue
    // the turn at the start of each piece (from the end of the one before), plus its own sweep
    // if it is an arc tighter than rho
    const joint = (k: number): number => {
      const a = tangentEnd(ring[(k - 1 + n) % n]!)
      const b = tangentAt(ring[k]!)
      return Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1])
    }
    const tight = (k: number): number => {
      const sg = ring[k]!
      return sg.kind === 'arc' && sg.radius < rho ? sg.sweep : 0
    }
    // groups of joints and tight arcs in a row (turns of under 1° between them break a group)
    for (let k = 0; k < n; k++) {
      let turn = joint(k)
      if (Math.abs(turn) < Math.PI / 180 && tight(k) === 0) continue
      // only start a group where the one before is not part of it
      const prev = (k - 1 + n) % n
      if (tight(prev) !== 0 && n > 1) continue
      let j = k
      while (tight(j % n) !== 0 && j < k + n) {
        turn += tight(j % n)
        j++
        turn += joint(j % n)
      }
      if (turn > 0) best = Math.min(best, 180 - (turn * 180) / Math.PI)
    }
  }
  return best
}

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
/**
 * AC2's early exit: a piece whose tool-centre region has a convex corner sharper than this
 * (degrees, `sharpestCorner`) keeps offset rings without generating its passes: its boundary loop
 * reads over `LOOP_MAX_DEG` there (measured: 60° corners read 121–153° at optimal loads of
 * 0.05–0.2 D, 45° ones 147–171°, 90° ones 63–83°; `region-adaptive.test.ts`). Other pieces are
 * generated and checked after (the bracket's loop fails away from any corner).
 */
export const EARLY_CORNER_DEG = 65
/** DF261: the stretch of an open path `segs` from arc length `a` to `b` (mm, a < b). */
export function sliceSegs(segs: readonly Seg[], a: number, b: number): Seg[] {
  const out: Seg[] = []
  let s0 = 0
  for (const sg of segs) {
    const L = segLength(sg)
    const u0 = L > 0 ? Math.max(0, (a - s0) / L) : 0
    const u1 = L > 0 ? Math.min(1, (b - s0) / L) : 0
    if (u1 > u0 + 1e-12 && L > 0) out.push(u0 <= 0 && u1 >= 1 ? sg : segSlice(sg, u0, u1))
    s0 += L
  }
  return out.filter((x) => segLength(x) > 1e-6)
}

/**
 * DF261: air along the boundary loop shorter than this (in R) is cut through; longer air is
 * linked over (a stay-down link's rise and fall need room, and saves little on less).
 */
const LOOP_GAP = 2

/** AC5: a tangent break of T turning inwards by more than this (rad) is a corner to peel. */
const PEEL_TURN = Math.PI / 18
/** AC5: a peel runs this many R along T's edges either side of its arc. */
const PEEL_LEAD = 0.5
/** AC5: doublings of the first peel's radius tried when the minimum cutting radius is over the limit. */
const PEEL_UP = 3
/** AC5: the smallest peel radius (a share of D). */
const PEEL_FLOOR = 0.01
/** The minimum cutting radius as a share of D (ACQ6: 0.1 D, fixed). */
export const MIN_CUTTING_RADIUS = 0.1
/** Fitting tolerance of a pass's polyline to lines and arcs (mm; the proposal's `smoothing`). */
export const FIT_TOLERANCE = 0.01
/** A pass vertex turning more than this (rad) may stay a corner of the fit. */
const FIT_CORNER = 0.6

/**
 * A pass's polyline as lines and tangent arcs within `FIT_TOLERANCE` (G2/G3, fewer blocks). AC4:
 * an arc whose sagitta is at most half the tolerance is its chord (a line within 1.5 × the
 * tolerance of the points): the fit made arcs of kilometres' radius on nearly straight stretches,
 * whose centres lie far outside the stock (the material check's removal region, sized by each
 * arc's whole circle, then could not be allocated: `plan.warning.list` threw). DF260: the fit
 * holds the pass as a path (`PolylineFitOptions.path`): every segment within the tolerance of the
 * polyline's chords, the flat arcs' chords measured too (they were 1.5 × the tolerance, and a
 * biarc from a long straight chord into a tight turn bulged up to 0.07 mm off the chord).
 */
export function fitPass(points: readonly Vec2[]): Seg[] {
  if (points.length < 2) return []
  const fit = fitOpenPolyline(points, {
    tolerance: FIT_TOLERANCE,
    cornerAngle: FIT_CORNER,
    path: { flatSagitta: FIT_TOLERANCE / 2 },
  })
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
    /** AC4b: passes cut both ways (`AdaptiveInput.bothWays`). */
    readonly bothWays?: boolean
    readonly helixRadius: number
    readonly steps?: Steps
    /** SM-8: the area cleared down to the level before the pass (`AdaptiveInput.seed`). */
    readonly seed?: Region
    /** PF7: where the tool stands before the passes (`AdaptiveInput.from`; with a seed). */
    readonly from?: Vec2
    /** PF7: the heading of the first pass from `from` (`AdaptiveInput.fromHeading`). */
    readonly fromHeading?: number
    /** PF7: no early exit at sharp corners (the loop's limit still decides). */
    readonly anyCorner?: boolean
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
    // AC2 early exit: a corner of T this sharp leaves its loop over the limit whatever the
    // passes do, so they are not generated
    if (
      o.anyCorner !== true &&
      sharpestCorner(n.piece, MIN_CUTTING_RADIUS * 2 * o.radius) < EARLY_CORNER_DEG
    ) {
      fallbacks.push({ node: n, reason: 'boundary' })
      continue
    }
    const plan = adaptivePiece(
      port,
      {
        piece: n.piece,
        radius: o.radius,
        optimalLoad: o.optimalLoad,
        climb: o.climb,
        ...(o.bothWays === true ? { bothWays: true } : {}),
        helix: { center: point, radius: Math.min(o.helixRadius, radius) },
        ...(o.seed === undefined ? {} : { seed: o.seed }),
        ...(o.seed === undefined || o.from === undefined ? {} : { from: o.from }),
        ...(o.fromHeading === undefined ? {} : { fromHeading: o.fromHeading }),
      },
      o.steps,
    )
    if (plan.isErr()) return Err(plan.unwrapErr())
    const p = plan.unwrap()
    // SM-8b: a level that left material (a seeded one inside the tool-centre region after the
    // passes; any after the loop) never ships
    if (levelStalled(p)) {
      fallbacks.push({ node: n, reason: 'stalled' })
      continue
    }
    if (p.loopMaxDeg > LOOP_MAX_DEG) {
      fallbacks.push({ node: n, reason: 'boundary' })
      continue
    }
    const passes: Seg[][] = []
    for (const c of p.cuts) {
      if (c.kind !== 'pass') continue
      // a step per pass: fitting them all was the longest stretch that saw no abort (DF1349)
      const step = o.steps?.step()
      if (step?.isErr() === true) return Err(step.unwrapErr())
      passes.push(fitPass(c.points))
    }
    plans.set(n, { plan: p, passes })
  }
  return Ok({ plans, fallbacks })
}

// ------------------------------------------------------------------ feed per move (AC3)

/**
 * Margin (degrees) on a move's measured engagement before its feed is raised: the generator
 * measures at step ends, the oracle finds up to this much more between them (AC1 notes).
 */
export const MOVE_GUARD_DEG = 4
/** A move's feed is raised at most this much over the pass's (proposal § Feed optimisation). */
export const FEED_RAISE_MAX = 1.5
/** Feed factors are rounded down to this step, so neighbouring moves share an `F` word. */
export const FEED_FACTOR_STEP = 0.05
/** Below half the pass's feed a step of 0.05 would cost up to a third of it: finer there. */
const SLOW_FACTOR_STEP = 0.01

/**
 * The feed factor of a cutting move whose measured engagement peaks at `deg` (probe degrees)
 * when the pass's feed is rated at the limit `limitDeg` (AC3, F3 at the actual engagement). Below
 * the limit by more than `MOVE_GUARD_DEG` the feed rises (at most ×1.5), the chip `fz_prog · sin φ`
 * held at the limit's; so it falls up to `MOVE_GUARD_DEG` over it, what a reading may be off. Past
 * that (corners of the boundary loop and of side passes) it falls until the mean force
 * `a_e · a_p · fz_prog` (F14) is the limit's, a_e as `1 − cos φ` (DF1090); the chip alone would let
 * it reach 3 times that at 90°. Else 1.
 * Rounded down to `FEED_FACTOR_STEP`, below a half to `SLOW_FACTOR_STEP`.
 * Doc: docs/plans/proposal-adaptive-clearing.md#ac3-implementation-notes
 */
export function engagementFeedFactor(deg: number, limitDeg: number): number {
  const sin = (d: number) => Math.sin((Math.min(90, Math.max(0, d)) * Math.PI) / 180)
  const lim = sin(limitDeg)
  let k = 1
  if (deg + MOVE_GUARD_DEG < limitDeg) {
    const at = sin(deg + MOVE_GUARD_DEG)
    k = at > 0 ? Math.min(FEED_RAISE_MAX, lim / at) : FEED_RAISE_MAX
  } else if (deg > limitDeg + MOVE_GUARD_DEG) {
    const width = (d: number) => 1 - Math.cos((Math.min(180, d) * Math.PI) / 180)
    k = width(limitDeg) / width(deg)
  } else if (deg > limitDeg + 0.5) k = lim / sin(deg)
  const step = k < 0.5 ? SLOW_FACTOR_STEP : FEED_FACTOR_STEP
  const stepped = Math.floor(k / step + 1e-9) * step
  return Math.max(step, Number(stepped.toFixed(6)))
}

/**
 * DF1306: a pass step's engagement (probe degrees) with its turn towards the material counted. The
 * raster reads it along the step's chord; the tool leaves the step half its turn further round, and
 * the arc fitted through the steps cuts that much more: up to 9.5° where a pass turns at its least
 * radius (passes breaking out through the stock's edge). Counted only where it passes the limit,
 * for the feed: the search holds the limit on the chord, elsewhere the reading stays.
 * Doc: docs/plans/proposal-adaptive-clearing.md#workholding-and-open-recuts-df933
 */
export function turnedDeg(read: number, turn: number, limitDeg: number): number {
  if (!(read > 0) || !(turn > 0)) return read
  const turned = read + (turn / 2) * DEG
  return turned > limitDeg ? turned : read
}

/** A stretch of the boundary loop and the largest engagement along it (probe degrees). */
interface LoopStretch {
  readonly seg: Seg
  readonly deg: number
}

/** A stretch of the loop fed on its own is at least this long (mm). */
const MIN_CORNER_STRETCH = 0.5

/**
 * DF1090: a loop's segment `sg`, read at even steps (`degs`), split where the readings pass
 * `over`: only the corner at its end is slowed, not the whole side. A step each way goes with the
 * corner; pieces shorter than `MIN_CORNER_STRETCH` join it.
 */
export function cornerStretches(sg: Seg, degs: readonly number[], over: number): LoopStretch[] {
  const n = degs.length
  const max = (a: number, b: number) => maxOf(degs.slice(a, b))
  const whole = [{ seg: sg, deg: max(0, n) }]
  if (!(whole[0]!.deg > over)) return whole
  const length = segLength(sg)
  const least = Math.ceil((MIN_CORNER_STRETCH * n) / length)
  const corner = degs.map((_, i) => max(Math.max(0, i - 1), i + 2) > over)
  // runs [a, b) of the steps, a calm one too short joins the corners beside it
  const runs: { a: number; b: number; corner: boolean }[] = []
  for (let i = 0; i < n;) {
    let j = i
    while (j < n && corner[j] === corner[i]) j++
    const slow = corner[i]! || j - i < least
    const last = runs.at(-1)
    if (last !== undefined && last.corner && slow) last.b = j
    else runs.push({ a: i, b: j, corner: slow })
    i = j
  }
  if (runs.length === 1) return whole
  return runs.flatMap((r) =>
    sliceSegs([sg], (r.a / n) * length, (r.b / n) * length).map((seg) => ({
      seg,
      deg: max(r.a, r.b),
    })),
  )
}

/**
 * The largest engagement measured along each fitted segment of a pass (`segs`, fitted to
 * `points`, whose `deg` the generator measured at each point): the points within the segment's
 * stretch of the polyline, widened by one step each way (a point's reading covers the step
 * before it). Lengths are matched by their share of the whole (the fit stays within 0.01 mm).
 */
export function passSegDegrees(
  points: readonly Vec2[],
  deg: readonly number[],
  segs: readonly Seg[],
): number[] {
  const cum: number[] = [0]
  let w = 0
  for (let i = 1; i < points.length; i++) {
    const d = Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1])
    cum.push(cum[i - 1]! + d)
    if (d > w) w = d
  }
  const total = cum.at(-1) ?? 0
  const fitted = segs.reduce((a, sg) => a + segLength(sg), 0)
  const scale = fitted > 0 ? total / fitted : 1
  const out: number[] = []
  let s0 = 0
  let j0 = 0
  for (const sg of segs) {
    const s1 = s0 + segLength(sg) * scale
    while (j0 < cum.length && cum[j0]! < s0 - w) j0++
    let m = 0
    for (let j = j0; j < cum.length && cum[j]! <= s1 + w; j++) m = Math.max(m, deg[j] ?? 0)
    out.push(m)
    s0 = s1
  }
  return out
}
