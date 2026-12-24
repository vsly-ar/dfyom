/**
 * The simulated cut (v0.4 follow-up V2): per setup direction a height map of the material left
 * by the plan's toolpaths, the stock top swept by every feed move with the tool's real profile
 * (flat, bull nose, ball, drill point, chamfer cone), in machining order. Point sampled at cell
 * centres on the face-frame grid of the reference map (`compareHeightmap`), so the two maps
 * subtract cell by cell. Pure, headless, float64 inside.
 * Doc: docs/modes/deviation.md#height-map-method, #implementation-s9-v2
 *
 * Exact up to float rounding for straight moves (any slope) of a flat end and for level moves,
 * level arcs and drill cycles of every tool; a helix is cut into chords within `CHORD_TOL`, and a
 * sloped move of a shaped tool into pieces of at most `Z_STEP` height (the map is then at most
 * `Z_STEP` high, never too deep).
 */
import { fail, Ok, type AppResult } from '../../shared/result'
import { localStock, type Direction, type StockSize } from '../geometry/face'
import type { Placement } from '../geometry/model'
import type { RigidTurn } from '../stock/frames'
import { noSteps, type Steps } from '../workers/steps'
import type { Move, Toolpath, ToolpathTool, Vec2, Vec3 } from './model'
import { arcExtremes } from './span'
import { arcSweep, expandDrill } from './stats'
import { toolProfile, type ToolProfile } from './tool-profile'
import { fromWcs, setupWcs, type WcsRotation } from './wcs'

/** Default cell (mm): deviation.md § The command. */
export const SIMULATE_CELL = 0.5
/** Smallest cell (mm). */
export const SIMULATE_CELL_MIN = 0.1
/** Largest map per direction (cells). */
export const SIMULATE_CELLS_MAX = 4_000_000
/** Largest sagitta of a helix's chord (mm). */
export const CHORD_TOL = 0.002
/** Largest Z change of one piece of a sloped move of a shaped (not flat) tool (mm). */
export const Z_STEP = 0.01
/** Feed moves between two progress steps (one step stays well under 50 ms). */
const MOVES_PER_STEP = 2000

const EPS = 1e-9

/** One setup's toolpaths in machining order, in its WCS (as the plan stores them). */
export interface SimulateSetup {
  readonly direction: Direction
  readonly rotation: WcsRotation
  /** The setup's work zero (alignment DF78), as for `setupWcs`. */
  readonly zero?: Vec2 | undefined
  /**
   * Stock model SM-10c: a tilted setup's frame (part frame, `tiltGeometry`) and its footprint
   * (`[length, width]`, what `frameWcs` turns); the toolpaths are in the WCS over it. Absent = the
   * face frame of `direction`. The face-frame cut maps leave such a setup out (the truth,
   * `simulateStock`, sweeps it). Doc: docs/architecture/stock-model.md#sm-10c-implemented
   */
  readonly tilt?: SetupTilt | undefined
  readonly toolpaths: readonly { readonly tool: ToolpathTool; readonly toolpath: Toolpath }[]
}

/**
 * A tilted setup's frame and footprint (`SimulateSetup.tilt`); `turn` (SM-10r, part frame) the
 * rigid turn that tilts the base face to it (the hinge edge's; later a rotary index's).
 */
export interface SetupTilt {
  readonly frame: Placement
  readonly size: Vec2
  readonly turn?: RigidTurn | undefined
}

/** `SimulateSetup.tilt` of a tilted setup's geometry (`tiltGeometry`). */
export const simulateTilt = (t: {
  readonly frame: Placement
  readonly stock: { readonly length: number; readonly width: number }
  readonly turn?: RigidTurn | undefined
}): SetupTilt => ({
  frame: t.frame,
  size: [t.stock.length, t.stock.width],
  ...(t.turn === undefined ? {} : { turn: t.turn }),
})

export interface SimulateInput {
  readonly stock: StockSize
  /** mm, default `SIMULATE_CELL`. */
  readonly cell?: number | undefined
  /** In machining order; setups of one direction cut one map. */
  readonly setups: readonly SimulateSetup[]
}

/**
 * The cut map of one direction: cell (i, j) is centred at ((i + ½)·cell, (j + ½)·cell) of the
 * direction's face frame (`faceFrame`), row by row (`j·nu + i`); `h` is the material's top in
 * that frame: 0 = the stock face (uncut), −thickness = cut through.
 */
export interface CutMap {
  readonly direction: Direction
  readonly cell: number
  readonly nu: number
  readonly nv: number
  readonly h: Float32Array
  /**
   * Which toolpath last lowered each cell: its 1-based index over every setup's toolpaths in
   * input order; 0 = never cut (V3 names the operation of a region, deviation.md#result).
   */
  readonly by: Uint16Array
}

/** The cells along u and v of a map of `length` × `width` at `cell` (as `CutGrid` lays them). */
export function cutGridSize(length: number, width: number, cell: number): [number, number] {
  return [Math.max(1, Math.ceil(length / cell - EPS)), Math.max(1, Math.ceil(width / cell - EPS))]
}

/**
 * Storage and options of a `CutGrid` other than the offline map's (hardening DF227 SM3, the
 * simulated stock's column map, docs/modes/run-simulation.md#the-sweep): its own arrays, and the
 * opposite surface that bounds the material from the other side.
 */
export interface CutGridStorage {
  /** The heights (default: a float64 map at 0, the stock face). */
  readonly h?: Float64Array | Float32Array
  /** The last owner per cell (default: a `Uint16Array`). */
  readonly by?: Uint16Array | Uint8Array
  /**
   * The opposite surface, mirrored (−its height in this grid's frame): the material of a cell
   * spans `[−opposite[k], h[k]]`, so a cut removes only what lies above `−opposite[k]` (a column
   * map's top against its bottom). Absent: no bound (the offline map).
   */
  readonly opposite?: Float32Array
  /** Bits per cell, OR-ed with `mark` wherever a cut removes material. */
  readonly marks?: Uint8Array
  /**
   * Stock model SM-5: the grid's corner in its frame (default [0, 0]): cell (i, j) is centred at
   * `origin + ((i + ½)·cell, (j + ½)·cell)`. The Z-dexel's `−z` grid is shifted so its cells sit on
   * the stock rays (docs/architecture/stock-model.md#one-grid-for-z).
   */
  readonly origin?: readonly [number, number]
}

/**
 * A height map being cut: float64, starting at the stock face (0). A sweep lowers `h` under the
 * tool; `stats` says what the last calls removed since `resetStats` (SM3's incremental entry).
 */
export class CutGrid {
  readonly nu: number
  readonly nv: number
  readonly h: Float64Array | Float32Array
  /** The `by` of `CutMap`; `owner` is written into every cell a move cuts material from. */
  readonly by: Uint16Array | Uint8Array
  owner = 0
  /** OR-ed into `marks` wherever material is removed. */
  mark = 0
  readonly opposite: Float32Array | undefined
  readonly marks: Uint8Array | undefined
  /** The grid's corner (`CutGridStorage.origin`). */
  readonly ou: number
  readonly ov: number
  /**
   * Since `resetStats`: cells material was removed from, the deepest removal (mm), the removed
   * height summed over cells (mm; × cell² = volume) and the cell rectangle removed from
   * (`i0 > i1`: none).
   */
  readonly stats = {
    removed: 0,
    depth: 0,
    height: 0,
    i0: 0,
    i1: -1,
    j0: 0,
    j1: -1,
  }

  constructor(
    readonly length: number,
    readonly width: number,
    readonly cell: number,
    storage: CutGridStorage = {},
  ) {
    ;[this.nu, this.nv] = cutGridSize(length, width, cell)
    const n = this.nu * this.nv
    this.h = storage.h ?? new Float64Array(n)
    this.by = storage.by ?? new Uint16Array(n)
    this.opposite = storage.opposite
    this.marks = storage.marks
    this.ou = storage.origin?.[0] ?? 0
    this.ov = storage.origin?.[1] ?? 0
    this.resetStats()
  }

  resetStats(): void {
    const s = this.stats
    s.removed = 0
    s.depth = 0
    s.height = 0
    s.i0 = this.nu
    s.i1 = -1
    s.j0 = this.nv
    s.j1 = -1
  }

  /** Books one piece's removals into `stats`. */
  private book(
    removed: number,
    depth: number,
    height: number,
    i0: number,
    i1: number,
    j0: number,
    j1: number,
  ): void {
    const s = this.stats
    if (removed === 0) return
    s.removed += removed
    s.height += height
    if (depth > s.depth) s.depth = depth
    if (i0 < s.i0) s.i0 = i0
    if (i1 > s.i1) s.i1 = i1
    if (j0 < s.j0) s.j0 = j0
    if (j1 > s.j1) s.j1 = j1
  }

  /** Lowers the map under every feed move of `moves` from `from`; returns the end position. */
  cut(p: ToolProfile, from: Vec3 | undefined, moves: readonly Move[]): Vec3 | undefined {
    let at = from
    for (const m of moves) at = this.move(p, at, m)
    return at
  }

  private move(p: ToolProfile, from: Vec3 | undefined, m: Move): Vec3 | undefined {
    if (m.kind === 'drill') {
      let at: Vec3 = from ?? [m.at[0], m.at[1], m.retract]
      for (const f of expandDrill(m)) at = this.move(p, at, f) ?? at
      return [m.at[0], m.at[1], m.retract]
    }
    if (m.kind === 'rapid' || m.kind === 'dwell' || from === undefined) return m.to
    if (m.kind === 'line') {
      this.segment(p, from, m.to)
      return m.to
    }
    const a = from
    const b = m.to
    const sweep = arcSweep(a, m)
    const [cx, cy] = m.center
    const r = Math.hypot(a[0] - cx, a[1] - cy)
    const a0 = Math.atan2(a[1] - cy, a[0] - cx)
    if (Math.abs(b[2] - a[2]) < EPS) {
      // a level arc, exact: in pieces of at most a half turn
      const n = Math.max(1, Math.ceil(Math.abs(sweep) / Math.PI - EPS))
      for (let k = 0; k < n; k++)
        this.arc(p, cx, cy, r, a0 + (sweep * k) / n, a0 + (sweep * (k + 1)) / n, a[2])
      return b
    }
    // a helix: chords within CHORD_TOL
    const maxAngle = r <= CHORD_TOL ? Math.PI : 2 * Math.acos(Math.max(-1, 1 - CHORD_TOL / r))
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / maxAngle))
    let prev: Vec3 = a
    for (let k = 1; k <= n; k++) {
      const t = k / n
      const q: Vec3 =
        k === n
          ? b
          : [
              cx + r * Math.cos(a0 + sweep * t),
              cy + r * Math.sin(a0 + sweep * t),
              a[2] + (b[2] - a[2]) * t,
            ]
      this.segment(p, prev, q)
      prev = q
    }
    return b
  }

  /** Cell index range covering `[lo, hi]` along one axis whose grid starts at `o`. */
  private range(lo: number, hi: number, n: number, o: number): [number, number] {
    const c = this.cell
    // `o` is 0 but on a shifted grid: `lo - 0` is `lo`, bit for bit
    return [
      Math.max(0, Math.ceil((lo - o) / c - 0.5)),
      Math.min(n - 1, Math.floor((hi - o) / c - 0.5)),
    ]
  }

  /** A straight feed move a → b. */
  segment(p: ToolProfile, a: Vec3, b: Vec3): void {
    const dz = b[2] - a[2]
    if (!p.flat && Math.abs(dz) > Z_STEP) {
      // a shaped tool on a slope: pieces of at most Z_STEP, each evaluated at its closest point
      const n = Math.ceil(Math.abs(dz) / Z_STEP)
      let prev = a
      for (let k = 1; k <= n; k++) {
        const t = k / n
        const q: Vec3 =
          k === n ? b : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + dz * t]
        this.piece(p, prev, q)
        prev = q
      }
      return
    }
    this.piece(p, a, b)
  }

  private piece(p: ToolProfile, a: Vec3, b: Vec3): void {
    const R = p.radius
    const reach2 = (R + EPS) * (R + EPS)
    const c = this.cell
    const { nu, h, by, owner, mark, marks } = this
    const opp = this.opposite
    const { ou, ov } = this
    const [i0, i1] = this.range(Math.min(a[0], b[0]) - R, Math.max(a[0], b[0]) + R, nu, ou)
    const [j0, j1] = this.range(Math.min(a[1], b[1]) - R, Math.max(a[1], b[1]) + R, this.nv, ov)
    if (i1 < i0 || j1 < j0) return
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const dz = b[2] - a[2]
    const l2 = dx * dx + dy * dy
    const za = a[2]
    const vertical = l2 < EPS * EPS
    const level = Math.abs(dz) < EPS
    const zLow = Math.min(a[2], b[2])
    const surface = p.surface
    let removed = 0
    let depth = 0
    let height = 0
    for (let j = j0; j <= j1; j++) {
      const py = (j + 0.5) * c + ov - a[1]
      const row = j * nu
      for (let i = i0; i <= i1; i++) {
        const k = row + i
        // no tool surface lies below the piece's lowest tip: a cell already there stays (the
        // overlapping chords of an arc, a pocket's next pass)
        const hk = h[k]!
        if (hk <= zLow) continue
        const px = (i + 0.5) * c + ou - a[0]
        let v: number
        if (vertical) {
          const d2 = px * px + py * py
          if (d2 > reach2) continue
          v = p.flat ? zLow : zLow + surface(Math.sqrt(d2))
        } else {
          const tp = (px * dx + py * dy) / l2
          const t = tp < 0 ? 0 : tp > 1 ? 1 : tp
          const ex = px - t * dx
          const ey = py - t * dy
          const d2 = ex * ex + ey * ey
          if (d2 > reach2) continue
          if (!p.flat) v = za + dz * t + surface(Math.sqrt(d2))
          else if (level) v = za
          else {
            // a flat end on a slope: the lowest tip Z where the point is under the tool
            const h2 = Math.max(0, px * px + py * py - tp * tp * l2)
            const w = Math.sqrt(Math.max(0, (R * R - h2) / l2))
            const t1 = Math.max(0, tp - w)
            const t2 = Math.min(1, tp + w)
            v = za + dz * (dz > 0 ? t1 : t2)
          }
        }
        // the cell's material is [−opposite, h]: lower h, book what lay above the opposite
        if (v < hk) {
          h[k] = v
          const floor = opp === undefined ? Number.NEGATIVE_INFINITY : -opp[k]!
          if (hk > floor) {
            by[k] = owner
            if (marks !== undefined) marks[k] = marks[k]! | mark
            const d = hk - (v > floor ? v : floor)
            removed++
            height += d
            if (d > depth) depth = d
          }
        }
      }
    }
    this.book(removed, depth, height, i0, i1, j0, j1)
  }

  /** A level arc of at most a half turn about (cx, cy) from angle `s` to `e` at Z `z`. */
  private arc(p: ToolProfile, cx: number, cy: number, r: number, s: number, e: number, z: number) {
    const R = p.radius
    const reach2 = (R + EPS) * (R + EPS)
    const c = this.cell
    const { nu, h, owner, mark, marks } = this
    const cutBy = this.by
    const opp = this.opposite
    // start and end directions; ccw from `lo` to `hi`
    const [lo, hi] = e >= s ? [s, e] : [e, s]
    const lx = Math.cos(lo)
    const ly = Math.sin(lo)
    const hx = Math.cos(hi)
    const hy = Math.sin(hi)
    // the arc's bounds: its ends and the axis extremes it passes
    let minX = cx + r * Math.min(lx, hx)
    let maxX = cx + r * Math.max(lx, hx)
    let minY = cy + r * Math.min(ly, hy)
    let maxY = cy + r * Math.max(ly, hy)
    arcExtremes(cx, cy, r, lo, hi - lo, (x, y) => {
      minX = Math.min(minX, x)
      maxX = Math.max(maxX, x)
      minY = Math.min(minY, y)
      maxY = Math.max(maxY, y)
    })
    const { ou, ov } = this
    const [i0, i1] = this.range(minX - R, maxX + R, nu, ou)
    const [j0, j1] = this.range(minY - R, maxY + R, this.nv, ov)
    if (i1 < i0 || j1 < j0) return
    const ax = cx + r * lx
    const ay = cy + r * ly
    const bx = cx + r * hx
    const by = cy + r * hy
    const surface = p.surface
    let removed = 0
    let depth = 0
    let height = 0
    for (let j = j0; j <= j1; j++) {
      const y = (j + 0.5) * c + ov
      const vy = y - cy
      const row = j * nu
      for (let i = i0; i <= i1; i++) {
        const k = row + i
        const hk = h[k]!
        if (hk <= z) continue
        const x = (i + 0.5) * c + ou
        const vx = x - cx
        let d2: number
        // inside the sector (≤ a half turn): ccw of `lo` and cw of `hi`
        if (lx * vy - ly * vx >= 0 && vx * hy - vy * hx >= 0) {
          const d = Math.sqrt(vx * vx + vy * vy) - r
          d2 = d * d
        } else {
          const da = (x - ax) * (x - ax) + (y - ay) * (y - ay)
          const db = (x - bx) * (x - bx) + (y - by) * (y - by)
          d2 = da < db ? da : db
        }
        if (d2 > reach2) continue
        const v = p.flat ? z : z + surface(Math.sqrt(d2))
        // the cell's material is [−opposite, h]: lower h, book what lay above the opposite
        if (v < hk) {
          h[k] = v
          const floor = opp === undefined ? Number.NEGATIVE_INFINITY : -opp[k]!
          if (hk > floor) {
            cutBy[k] = owner
            if (marks !== undefined) marks[k] = marks[k]! | mark
            const d = hk - (v > floor ? v : floor)
            removed++
            height += d
            if (d > depth) depth = d
          }
        }
      }
    }
    this.book(removed, depth, height, i0, i1, j0, j1)
  }
}

/** A toolpath from the setup's WCS back in the direction's face frame (`fromWcs`). */
export function toFace(moves: readonly Move[], back: (q: Vec2) => Vec2): Move[] {
  const xyz = (p: Vec3): Vec3 => {
    const [u, v] = back([p[0], p[1]])
    return [u, v, p[2]]
  }
  return moves.map((m): Move => {
    switch (m.kind) {
      case 'rapid':
      case 'line':
      case 'dwell':
        return { ...m, to: xyz(m.to) }
      case 'arc':
        return { ...m, to: xyz(m.to), center: back(m.center) }
      case 'drill':
        return { ...m, at: back(m.at) }
    }
  })
}

function tooLarge(cells: number, cell: number): AppResult<never> {
  return fail('input.malformed', `the cut map would have ${cells} cells`, {
    where: 'simulateHeightmap',
    issues: [
      {
        path: ['cell'],
        rule: 'tooLarge',
        message: `more than ${SIMULATE_CELLS_MAX} cells per direction at ${cell} mm`,
        params: { limit: SIMULATE_CELLS_MAX, actual: cells },
      },
    ],
  })
}

/**
 * The cut maps of a plan's setups, one per direction in order of first use: each setup's feed
 * moves swept over the stock top of its direction (setups of other directions do not lower it:
 * no in-process stock across directions yet), clamped at the stock bottom. One step per
 * toolpath and per `MOVES_PER_STEP` moves.
 */
export function simulateHeightmap(
  input: SimulateInput,
  steps: Steps = noSteps,
): AppResult<CutMap[]> {
  const cell = input.cell ?? SIMULATE_CELL
  if (!(cell >= SIMULATE_CELL_MIN))
    return fail('input.malformed', `cell ${cell} mm is below ${SIMULATE_CELL_MIN} mm`, {
      where: 'simulateHeightmap',
      issues: [{ path: ['cell'], rule: 'tooSmall', message: `at least ${SIMULATE_CELL_MIN} mm` }],
    })
  const grids = new Map<Direction, CutGrid>()
  // SM-10c: a tilted setup cuts no face-frame map (the truth sweeps it)
  const setups = input.setups.filter((s) => s.tilt === undefined)
  for (const s of setups) {
    if (grids.has(s.direction)) continue
    const face = localStock(s.direction, input.stock)
    const grid = new CutGrid(face.length, face.width, cell)
    if (grid.nu * grid.nv > SIMULATE_CELLS_MAX) return tooLarge(grid.nu * grid.nv, cell)
    grids.set(s.direction, grid)
  }
  const total = input.setups.reduce((n, s) => n + s.toolpaths.length, 0)
  let done = 0
  for (const s of input.setups) {
    // owners stay 1-based over every setup's toolpaths
    if (s.tilt !== undefined) {
      done += s.toolpaths.length
      continue
    }
    const grid = grids.get(s.direction)!
    const wcs = setupWcs(s.direction, s.rotation, input.stock, s.zero)
    for (const { tool, toolpath } of s.toolpaths) {
      const label = `Simulating ${s.direction}: ${toolpath.planOperationId}`
      const step = steps.step({ done, total, label })
      if (step.isErr()) return step
      const profile = toolProfile(tool)
      grid.owner = Math.min(done + 1, 0xffff)
      let at: Vec3 | undefined
      let count = 0
      for (const pass of toolpath.passes) {
        const moves = wcs === undefined ? pass.moves : toFace(pass.moves, (q) => fromWcs(q, wcs))
        for (let k = 0; k < moves.length; k += MOVES_PER_STEP) {
          if (count > 0) {
            const more = steps.step({ done, total, label })
            if (more.isErr()) return more
          }
          at = grid.cut(profile, at, moves.slice(k, k + MOVES_PER_STEP))
          count += MOVES_PER_STEP
        }
      }
      done++
    }
  }
  return Ok(
    [...grids].map(([direction, g]) => {
      const floor = -localStock(direction, input.stock).thickness
      const h = new Float32Array(g.h.length)
      for (let k = 0; k < h.length; k++) h[k] = Math.max(floor, g.h[k]!)
      // the offline grid keeps its default `Uint16Array` owners
      return { direction, cell, nu: g.nu, nv: g.nv, h, by: g.by as Uint16Array }
    }),
  )
}
