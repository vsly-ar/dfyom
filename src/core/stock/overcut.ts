/**
 * The overcut check: what a setup's program removes that the design keeps
 * (docs/architecture/stock-model.md#overcut-check). Everything is measured in the setup's own
 * frame, so a face, a side and a tilted plane are the same case: the program is swept into one
 * height field (`CutGrid`, exact at the cell centres), and the design's highest surface over the
 * same centres is what it may not go below. Runs in the compute worker (`plan.overcut`).
 *
 * Pure, headless.
 */
import { Ok, type AppResult } from '../../shared/result'
import { faceFrame, type Direction, type StockSize } from '../geometry/face'
import type { OperationGeometry, Placement, Vec2, Vec3 } from '../geometry/model'
import { faceWaste, type FaceWaste } from '../geometry/waste'
import { resolveSetupFrame } from '../toolpath/setup-frame'
import {
  CutGrid,
  SIMULATE_CELL_MIN,
  toFace,
  type SimulateInput,
  type SimulateSetup,
} from '../toolpath/simulate'
import { toolProfile, type ToolProfile } from '../toolpath/tool-profile'
import { fromWcs, toWcs } from '../toolpath/wcs'
import { noSteps, type Steps } from '../workers/steps'
import { frameCutGrid } from './plan-metrics'
import { simulateStock, type SnapshotCache } from './simulate-stock'
import type { ZStamp } from './z-dexel'

/** An overcut up to this depth (mm) is not told from the model's own noise (the doc says why). */
export const OVERCUT_DEPTH = 0.05
/** The same across a wall (mm): the swept tool is this much smaller all round. */
export const OVERCUT_SIDE = 0.05
/**
 * The share of a tab that must be cut away to count: at a bend the slot's round tool takes the
 * corner of a tab, which holds as before.
 */
export const OVERCUT_TAB_SHARE = 0.25
/** The largest grid (cells): the cell grows from 0.1 mm in 0.05 mm steps to stay within it. */
export const OVERCUT_CELLS_MAX = 1_500_000

export interface OvercutGive {
  readonly side: number
  readonly depth: number
  /**
   * Rings (part frame, mm) it may cut in: where a bottom bevel stops at a tab the design ends it
   * square, the cone in a taper (docs/modes/edge-chamfers.md E4b).
   */
  readonly rings?:
    readonly { readonly at: Vec3; readonly from: number; readonly to: number }[] | undefined
}

export interface OvercutInput {
  readonly stock: StockSize
  /** The setup with the program's toolpaths, as they are exported. */
  readonly setup: SimulateSetup
  /**
   * Per toolpath: how far it cuts into the design on purpose (mm): its walls (`side`, a fit) and
   * its floor (`depth`, a decorative pass).
   */
  readonly give: readonly OvercutGive[]
  /** What was cut before this program: already-cut operations and as-cut stamps. */
  readonly before?: { readonly setups: SimulateInput['setups']; readonly stamps: readonly ZStamp[] }
  /** The evaluated part (part frame), with the surface of each triangle. */
  readonly part: {
    readonly positions: ArrayLike<number>
    readonly indices: ArrayLike<number>
    /** The tab of each triangle, from 1 (0: none): kept although it lies beside the part. */
    readonly tab?: ArrayLike<number> | undefined
  }
  /** The parts of the plan on this stock, one by one: what none of them keeps is waste. */
  readonly parts: readonly OvercutPart[]
  /** The frames of the parts the plan leaves out: nothing of this program may cut in there. */
  readonly others: readonly OvercutFrame[]
}

/** A part's frame in the stock (x, y; the stock's whole thickness). */
export interface OvercutFrame {
  readonly min: Vec2
  readonly max: Vec2
}

export interface OvercutPart {
  /** Absent: the whole stock. */
  readonly frame?: OvercutFrame | undefined
  /** The through profiles that may bound it: what lies beyond them is waste. */
  readonly outlines: readonly OperationGeometry[]
}

/** One connected place where a toolpath cuts into the design. */
export interface Overcut {
  /** What is cut into when it is not the part: a tab, or the place of a part left out. */
  readonly into?: 'tab' | 'other'
  /** Index of the toolpath in `OvercutInput.setup.toolpaths`. */
  readonly toolpath: number
  /** The deepest point (the setup's WCS, mm): Z as cut. */
  readonly at: Vec3
  /** How far below the design's surface it is there (mm). */
  readonly depth: number
  /** How wide the place is across its narrow side (mm, to about a cell). */
  readonly width: number
  /** mm². */
  readonly area: number
}

export interface OvercutResult {
  readonly cell: number
  /** Deepest first per toolpath, toolpaths in program order. */
  readonly overcuts: readonly Overcut[]
}

/** The cell (mm) of a footprint: the finest from 0.1 mm that keeps the grid within its bound. */
export function overcutCell(size: readonly [number, number]): number {
  const fit = Math.ceil(Math.sqrt((size[0] * size[1]) / OVERCUT_CELLS_MAX) * 20 - 1e-9) / 20
  return Math.max(SIMULATE_CELL_MIN, fit)
}

/** The tool `by` smaller all round: what it removes is removed by more than `by` across a wall. */
export function shrunkProfile(p: ToolProfile, by: number): ToolProfile {
  const radius = Math.max(0, p.radius - by)
  return p.flat ? { ...p, radius } : { radius, flat: false, surface: (rho) => p.surface(rho + by) }
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

/** A part point in `f` (u, v, w). */
const into = (f: Placement, p: Vec3): Vec3 => {
  const d: Vec3 = [p[0] - f.origin[0], p[1] - f.origin[1], p[2] - f.origin[2]]
  return [dot(d, f.u), dot(d, f.v), dot(d, f.n)]
}
const outOf = (f: Placement, q: Vec3): Vec3 => [
  f.origin[0] + q[0] * f.u[0] + q[1] * f.v[0] + q[2] * f.n[0],
  f.origin[1] + q[0] * f.u[1] + q[1] * f.v[1] + q[2] * f.n[1],
  f.origin[2] + q[0] * f.u[2] + q[1] * f.v[2] + q[2] * f.n[2],
]

const within = (f: OvercutFrame, p: Vec3): boolean =>
  p[0] >= f.min[0] && p[0] <= f.max[0] && p[1] >= f.min[1] && p[1] <= f.max[1]

/**
 * Whether no part keeps a point: each part ends at its frame and at its through profiles, along any
 * of the three axes. Part by part: the outline of one says nothing about another.
 */
function wasteTest(
  parts: readonly OvercutPart[],
  stock: StockSize,
): ((p: Vec3) => boolean) | undefined {
  const tests = parts.map(({ frame, outlines }) => {
    const wastes = (['+z', '+x', '+y'] as const).flatMap(
      (d: Direction): { waste: FaceWaste; frame: Placement }[] => {
        const waste = faceWaste(outlines, d, stock)
        return waste === undefined ? [] : [{ waste, frame: faceFrame(d, stock) }]
      },
    )
    if (wastes.length === 0 && frame === undefined) return undefined
    return (p: Vec3): boolean =>
      (frame !== undefined && !within(frame, p)) ||
      wastes.some(({ waste, frame: f }) => {
        const [u, v] = into(f, p)
        return waste.covers([u, v], 0)
      })
  })
  // a part that keeps the whole stock
  if (tests.some((t) => t === undefined)) return undefined
  return (p) => tests.every((t) => t!(p))
}

/** `tabAt` of a place in the frame of a part left out. */
const OTHER = 0xffff

interface DesignTop {
  readonly h: Float64Array
  /** The tab of each cell from 1, 0 for the part, `OTHER` for a part left out. */
  readonly tabAt: Uint16Array
  readonly tabs: ReadonlyMap<number, number>
}

/**
 * The design's highest surface over each cell centre of `grid` (frame `f`), −∞ where it has none;
 * waste is not the design's, a tab is. Only where the cut goes below it: `tabs` counts each tab's
 * cells, cut or not, and `tabAt` names the tab of a cell. The place of a part left out is kept
 * whole: its design is not this plan's to know.
 */
function designTop(
  part: OvercutInput['part'],
  f: Placement,
  grid: CutGrid,
  waste: ((p: Vec3) => boolean) | undefined,
  others: readonly OvercutFrame[],
  steps: Steps,
): AppResult<DesignTop> {
  const { nu, nv, cell, ou, ov } = grid
  const h = new Float64Array(nu * nv).fill(-Infinity)
  const tabAt = new Uint16Array(nu * nv)
  const tabs = new Map<number, number>()
  const { positions: pos, indices, tab } = part
  const corner = (t: number, k: number): Vec3 => {
    const v = 3 * indices[3 * t + k]!
    return [pos[v]!, pos[v + 1]!, pos[v + 2]!]
  }
  for (let t = 0; t < indices.length / 3; t++) {
    if (t % 5000 === 4999) {
      const go = steps.step()
      if (go.isErr()) return go
    }
    const world = [corner(t, 0), corner(t, 1), corner(t, 2)] as const
    const [a, b, c] = [into(f, world[0]), into(f, world[1]), into(f, world[2])]
    const den = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
    // edge-on, or facing away: the design's highest surface faces the tool
    if (den < 1e-12) continue
    const ofTab = tab?.[t] ?? 0
    const ask = waste !== undefined && ofTab === 0
    const i0 = Math.max(0, Math.ceil((Math.min(a[0], b[0], c[0]) - ou) / cell - 0.5))
    const i1 = Math.min(nu - 1, Math.floor((Math.max(a[0], b[0], c[0]) - ou) / cell - 0.5))
    const j0 = Math.max(0, Math.ceil((Math.min(a[1], b[1], c[1]) - ov) / cell - 0.5))
    const j1 = Math.min(nv - 1, Math.floor((Math.max(a[1], b[1], c[1]) - ov) / cell - 0.5))
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const x = (i + 0.5) * cell + ou
        const y = (j + 0.5) * cell + ov
        const l0 = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / den
        const l1 = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / den
        const l2 = 1 - l0 - l1
        if (l0 < -1e-9 || l1 < -1e-9 || l2 < -1e-9) continue
        const w = l0 * a[2] + l1 * b[2] + l2 * c[2]
        const k = j * nu + i
        if (ofTab > 0) tabs.set(ofTab, (tabs.get(ofTab) ?? 0) + 1)
        // asked only where the cut goes below it: the waste's outlines are slow to ask
        if (w <= h[k]! || grid.by[k] === 0 || w <= grid.h[k]!) continue
        const p = outOf(f, [x, y, w])
        const other = others.some((o) => within(o, p))
        if (!other && ask && waste(p)) continue
        h[k] = w
        tabAt[k] = other ? OTHER : ofTab
      }
  }
  return Ok({ h, tabAt, tabs })
}

const MOVES_PER_STEP = 2000

/** What the program removes that the design keeps (see the module doc). */
export function measureOvercut(
  input: OvercutInput,
  opts: {
    readonly cache?: SnapshotCache
    readonly steps?: Steps
    /** Other limits (mm), to measure the noise by. */
    readonly limits?: { readonly side: number; readonly depth: number }
  } = {},
): AppResult<OvercutResult> {
  const steps = opts.steps ?? noSteps
  const limits = opts.limits ?? { side: OVERCUT_SIDE, depth: OVERCUT_DEPTH }
  const { stock, setup } = input
  const frame = resolveSetupFrame(setup, stock)
  const { base, size } = frame
  const cell = overcutCell(size)
  let grid: CutGrid | undefined
  if (input.before !== undefined) {
    const sim = simulateStock(
      { stock, cell, setups: input.before.setups },
      {
        stamps: input.before.stamps,
        families: 'xyz',
        steps,
        ...(opts.cache === undefined ? {} : { cache: opts.cache }),
      },
    )
    if (sim.isErr()) return sim
    const lifted = {
      ...base,
      origin: [base.origin[0], base.origin[1], base.origin[2] + stock.thickness] as Vec3,
    }
    grid = frameCutGrid(sim.unwrap().model, lifted)
  }
  grid ??= new CutGrid(size[0], size[1], cell)
  const wcs = frame.turn
  const total = setup.toolpaths.length
  for (const [k, { tool, toolpath }] of setup.toolpaths.entries()) {
    const profile = shrunkProfile(toolProfile(tool), limits.side + (input.give[k]?.side ?? 0))
    grid.owner = Math.min(k + 1, 0xffff)
    let at: Vec3 | undefined
    for (const pass of toolpath.passes) {
      const moves = wcs === undefined ? pass.moves : toFace(pass.moves, (q) => fromWcs(q, wcs))
      for (let m = 0; m < moves.length || m === 0; m += MOVES_PER_STEP) {
        const go = steps.step({ done: k, total, label: 'Comparing with the design' })
        if (go.isErr()) return go
        at = grid.cut(profile, at, moves.slice(m, m + MOVES_PER_STEP))
      }
    }
  }
  const top = designTop(input.part, base, grid, wasteTest(input.parts, stock), input.others, steps)
  if (top.isErr()) return top
  const rings = input.give.map((g) => (g.rings ?? []).map((x) => ({ ...x, at: into(base, x.at) })))
  const found = regions(grid, top.unwrap(), (t, u, v) =>
    rings[t]?.some(({ at, from, to }) => {
      const d = Math.hypot(u - at[0], v - at[1])
      return d >= from && d <= to
    }) === true
      ? Infinity
      : limits.depth + (input.give[t]?.depth ?? 0),
  )
  const back = (o: Overcut): Overcut => {
    if (wcs === undefined) return o
    const [x, y] = toWcs([o.at[0], o.at[1]], wcs)
    return { ...o, at: [x, y, o.at[2]] }
  }
  return Ok({ cell: grid.cell, overcuts: found.map(back) })
}

/** The connected places over the limit, by the toolpath that cut them (the grid's frame). */
function regions(
  grid: CutGrid,
  top: DesignTop,
  limit: (toolpath: number, u: number, v: number) => number,
): Overcut[] {
  const { nu, nv, cell, by, h } = grid
  const { tabAt, tabs } = top
  const over = (k: number): number => (by[k] === 0 ? 0 : top.h[k]! - h[k]!)
  const centre = (k: number): Vec2 => [
    ((k % nu) + 0.5) * cell + grid.ou,
    (Math.floor(k / nu) + 0.5) * cell + grid.ov,
  ]
  // the limit is asked only where something is over at all
  const counts = (k: number): boolean => over(k) > 0 && over(k) > limit(by[k]! - 1, ...centre(k))
  const out: Overcut[] = []
  const seen = new Uint8Array(nu * nv)
  for (let s = 0; s < seen.length; s++) {
    if (seen[s] === 1 || by[s] === 0 || !counts(s)) continue
    const owner = by[s]!
    const tab = tabAt[s]!
    const cells = [s]
    seen[s] = 1
    let worst = s
    for (let n = 0; n < cells.length; n++) {
      const k = cells[n]!
      if (over(k) > over(worst)) worst = k
      const i = k % nu
      const j = (k - i) / nu
      for (let y = Math.max(0, j - 1); y <= Math.min(nv - 1, j + 1); y++)
        for (let x = Math.max(0, i - 1); x <= Math.min(nu - 1, i + 1); x++) {
          const q = y * nu + x
          if (seen[q] === 1 || by[q] !== owner || tabAt[q] !== tab || !counts(q)) continue
          seen[q] = 1
          cells.push(q)
        }
    }
    if (tab > 0 && tab !== OTHER && cells.length < OVERCUT_TAB_SHARE * tabs.get(tab)!) continue
    out.push({
      toolpath: owner - 1,
      at: [...centre(worst), h[worst]!],
      depth: over(worst),
      width: widthOf(cells, nu) * cell,
      area: cells.length * cell * cell,
      ...(tab === 0 ? {} : { into: tab === OTHER ? ('other' as const) : ('tab' as const) }),
    })
  }
  return out.sort((p, q) => p.toolpath - q.toolpath || q.depth - p.depth)
}

/**
 * The width of a set of cells across its narrow side (cells): how often its rim can be taken off.
 * From about 30 cells on it is a floor, not a strip along a wall: no need to know more.
 */
function widthOf(cells: readonly number[], nu: number): number {
  let left = new Set(cells)
  for (let n = 1; ; n += 2) {
    const inner = new Set<number>()
    for (const k of left)
      if (left.has(k - 1) && left.has(k + 1) && left.has(k - nu) && left.has(k + nu)) inner.add(k)
    if (inner.size === 0 || n > 30) return n
    left = inner
  }
}
