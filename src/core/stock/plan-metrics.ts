/**
 * The truth metrics of a plan (stock model SM-11, proposal-stock-model.md § 5 "Metrics to show the
 * user"): per operation its air feed (`airFeed`), the air's time, the material it removes and its
 * load constancy, measured move by move on each face's own height field (a `CutGrid` in the face
 * frame at the metric cell) holding the earlier operations of that face, a tilted setup's on a
 * grid in its WCS from the truth before it (SM-10h, `frameCutGrid`); and the truth's volume
 * after the whole plan (`simulateStock`, the leftover's). The path metrics are
 * `toolpath/metrics.ts`'s. Runs in the compute worker (`plan.metrics`).
 * Doc: docs/architecture/stock-model.md#optimisation-metrics-sm-11
 *
 * Pure, headless.
 */
import { isBar, seedRawSurface } from '../geometry/stock-shape'
import { Ok, type AppResult } from '../../shared/result'
import { localStock, type Direction, type StockSize } from '../geometry/face'
import type { ArcMove, LineMove, Move, Toolpath, ToolpathTool, Vec3 } from '../toolpath/model'
import {
  CutGrid,
  cutGridSize,
  SIMULATE_CELL_MIN,
  toFace,
  type SimulateInput,
} from '../toolpath/simulate'
import { frameNumbers, resolveSetupFrame } from '../toolpath/setup-frame'
import { toolProfile, type ToolProfile } from '../toolpath/tool-profile'
import { fromWcs } from '../toolpath/wcs'
import { noSteps, type Steps } from '../workers/steps'
import { addAirFeed, AIR_REMOVAL, airFeed, cuttingAir, NO_AIR_FEED } from './air-feed'
import { ContentHash, hashStock, toolpathContent } from './keys'
import { gridAt, gridState, type GridState, type MetricsKept, type Tally } from './kept-metrics'
import type { SetupFrame, StockQuery } from './query'
import { simulateStock, type SnapshotCache } from './simulate-stock'
import type { ZStamp } from './z-dexel'

/** The largest face's grid at most (cells): the metric cell's bound. */
export const METRICS_CELLS_MAX = 1_500_000

/**
 * The metric cell (mm): the finest from `SIMULATE_CELL_MIN` (0.1) up in 0.05 mm steps that keeps
 * the largest face's grid within `METRICS_CELLS_MAX` cells.
 */
export function metricsCell(stock: {
  readonly length: number
  readonly width: number
  readonly thickness: number
}): number {
  const { length: L, width: W, thickness: T } = stock
  const face = Math.max(L * W, L * T, W * T)
  const fit = Math.ceil(Math.sqrt(face / METRICS_CELLS_MAX) * 20 - 1e-9) / 20
  return Math.max(SIMULATE_CELL_MIN, fit)
}

export interface StockMetricsInput {
  /** Every setup's toolpaths in machining order (already-cut operations' too), at the metric cell. */
  readonly simulate: SimulateInput
  /**
   * Per toolpath (the setups' toolpaths in order): the plan operation it is measured for, or null
   * for material before (an already-cut operation's: swept, not measured).
   */
  readonly measure: readonly (string | null)[]
  /** The as-cut stamps, lowered into the leftover's truth (`simulateStock`). */
  readonly stamps: readonly ZStamp[]
}

/** An operation's air feed with its time at the programmed feeds. */
export interface AirMetric {
  /** Feed length (mm). */
  readonly feed: number
  /** Of it, the air (mm). */
  readonly air: number
  /** The air without the stay-down links' (`cuttingAir`, mm). */
  readonly cuttingAir: number
  /** The air's time at the programmed feeds (s, no acceleration). */
  readonly seconds: number
}

/** Load constancy: the removal rate over the cutting moves that are not air (time-weighted). */
export interface LoadMetric {
  /** mm³/min. */
  readonly mean: number
  /** Coefficient of variation (standard deviation ÷ mean). */
  readonly cv: number
}

export interface OperationTruth {
  readonly planOperationId: string
  readonly air: AirMetric
  /** mm³. */
  readonly removed: number
  readonly load: LoadMetric | null
}

export interface StockMetrics {
  readonly cell: number
  /** Measured operations in machining order. */
  readonly operations: readonly OperationTruth[]
  /** The truth's volume after every toolpath and the stamps (mm³). */
  readonly volume: number
}

/** One toolpath to cut into a face's grid. */
interface Cut {
  readonly profile: ToolProfile
  readonly moves: readonly (readonly Move[])[]
  /** Measured: a pass goes on from where the one before it ended; else each starts afresh. */
  readonly joined: boolean
}

/**
 * The grid of one face (or tilted setup) at `key`, made only when a toolpath has to be measured:
 * toolpaths whose sums are kept wait in `ahead`, and a kept state skips those it already holds.
 */
class FaceGrid {
  private grid: CutGrid | undefined
  private last: GridState | undefined
  /** The toolpaths since `grid` (from the start without one), each with the key after it. */
  private ahead: { readonly key: string; readonly cut: Cut }[] = []

  constructor(
    public key: string,
    private readonly start: () => AppResult<CutGrid | undefined>,
    private readonly kept: MetricsKept | undefined,
  ) {
    this.first = key
  }
  private readonly first: string

  /** Goes past a toolpath without measuring it. */
  pass(key: string, cut: Cut): void {
    this.ahead.push({ key, cut })
    this.key = key
  }

  /** The grid at `key`; undefined: this frame has none. */
  now(step: () => AppResult<void>): AppResult<CutGrid | undefined> {
    let from = 0
    for (let k = this.ahead.length; k > 0; k--) {
      const s = this.kept?.state(this.ahead[k - 1]!.key)
      if (s === undefined) continue
      this.set(s)
      from = k
      break
    }
    if (this.grid === undefined) {
      const s = this.kept?.state(this.first)
      if (s !== undefined) this.set(s)
      else {
        const made = this.start()
        if (made.isErr()) return made
        this.grid = made.unwrap()
        if (this.grid === undefined) return made
        this.keep(this.first)
      }
    }
    for (const { key, cut } of this.ahead.slice(from)) {
      const go = step()
      if (go.isErr()) return go
      let at: Vec3 | undefined
      for (const moves of cut.moves)
        at = this.grid!.cut(cut.profile, cut.joined ? at : undefined, moves)
      this.keep(key)
    }
    this.ahead = []
    return Ok(this.grid)
  }

  /** The grid was cut by the next toolpath. */
  cut(key: string): void {
    this.key = key
    this.keep(key)
  }

  private set(s: GridState): void {
    this.grid = gridAt(s)
    this.last = s
  }

  private keep(key: string): void {
    if (this.kept === undefined || this.grid === undefined) return
    this.last = gridState(this.grid, this.last)
    this.kept.keepState(key, this.last)
  }
}

/** The raw stock from a face: what a cut may remove there (a round bar's own depth, DF1532). */
function rawFaceGrid(d: Direction, stock: StockSize, cell: number): CutGrid {
  const local = localStock(d, stock)
  if (!isBar(stock)) return new CutGrid(local.length, local.width, cell)
  const [nu, nv] = cutGridSize(local.length, local.width, cell)
  const h = new Float64Array(nu * nv)
  seedRawSurface(d, stock, { nu, nv, cell, ou: 0, ov: 0 }, h)
  // the far side mirrors the near one; beside the bar's end face nothing stands
  const opposite = Float32Array.from(h, (v) => local.thickness + (d[1] === 'x' ? 0 : v))
  return new CutGrid(local.length, local.width, cell, { h, opposite })
}

const NO_TALLY: Tally = { air: NO_AIR_FEED, seconds: 0, t: 0, rt: 0, rrt: 0 }

/** `before` with a toolpath cut into `grid` and measured move by move. */
function measured(before: Tally, grid: CutGrid, { profile, moves: passes }: Cut): Tally {
  const t = { ...before }
  const each = (m: LineMove | ArcMove, length: number, removed: number) => {
    const minutes = m.feed > 0 ? length / m.feed : 0
    if (removed < AIR_REMOVAL * length) {
      t.seconds += minutes * 60
      return
    }
    if (m.role !== 'cut' || minutes <= 0) return
    const rate = removed / minutes
    t.t += minutes
    t.rt += rate * minutes
    t.rrt += rate * rate * minutes
  }
  let from: Vec3 | undefined
  for (const moves of passes) {
    t.air = addAirFeed(t.air, airFeed(grid, profile, from, moves, each))
    const last = moves.at(-1)
    if (last !== undefined)
      from = last.kind === 'drill' ? [last.at[0], last.at[1], last.retract] : last.to
  }
  return t
}

/** The key of the sums after a toolpath: the heights and the sums before it, its frame and itself. */
function tallyKey(heights: string, frame: string, toolpath: string, t: Tally): string {
  const h = new ContentHash().string('tally').string(heights).string(frame).string(toolpath)
  h.number(t.air.feed).number(t.air.air).number(t.air.removed)
  // of the roles only the links are read, but all are kept
  for (const [role, mm] of Object.entries(t.air.byRole).sort(([a], [b]) => (a < b ? -1 : 1)))
    h.string(role).number(mm)
  return h.number(t.seconds).number(t.t).number(t.rt).number(t.rrt).digest()
}

/**
 * The operations' truth metrics and the truth's volume (SM-11 § Definitions, § Rules). `kept`: what
 * is taken from an earlier sweep and left for the next one (DF1504); the numbers are the same.
 */
export function stockMetrics(
  input: StockMetricsInput,
  opts: {
    readonly cache?: SnapshotCache
    readonly steps?: Steps
    readonly kept?: MetricsKept
  } = {},
): AppResult<StockMetrics> {
  const steps = opts.steps ?? noSteps
  const { stock } = input.simulate
  const cell = input.simulate.cell ?? metricsCell(stock)
  const base = new ContentHash().string('metrics').number(cell)
  hashStock(base, stock)
  const uncut = base.digest()
  /** Everything cut before, on any face, and the stamps: what a tilted setup starts from. */
  let truth = new ContentHash().string(uncut).string(JSON.stringify(input.stamps)).digest()
  const faces = new Map<Direction, FaceGrid>()
  const faceOf = (d: Direction) => {
    let g = faces.get(d)
    if (g === undefined) {
      const key = new ContentHash().string(uncut).string(d).digest()
      g = new FaceGrid(key, () => Ok(rawFaceGrid(d, stock, cell)), opts.kept)
      faces.set(d, g)
    }
    return g
  }
  const tallies = new Map<string, Tally>()
  let index = 0
  const total = input.simulate.setups.reduce((n, s) => n + s.toolpaths.length, 0)
  for (const [k, setup] of input.simulate.setups.entries()) {
    const frame = resolveSetupFrame(setup, stock)
    const turn = new ContentHash().string(frame.tilted ? 'tilted' : frame.direction)
    for (const v of frameNumbers(frame.wcs)) turn.number(v)
    const turned = turn.digest()
    // SM-10h: a tilted setup's moves on a grid in its WCS, from the truth after the setups
    // before it (every face: a tilted frame has no face of its own to keep apart)
    const face = frame.tilted
      ? new FaceGrid(
          new ContentHash().string(truth).string(turned).digest(),
          () =>
            simulateStock(
              { ...input.simulate, cell, setups: input.simulate.setups.slice(0, k) },
              {
                stamps: input.stamps,
                families: 'xyz',
                ...(opts.cache === undefined ? {} : { cache: opts.cache }),
              },
            ).map((before) => frameCutGrid(before.model, frame.wcs)),
          opts.kept,
        )
      : faceOf(frame.direction)
    truth = new ContentHash().string(truth).string(turned).digest()
    for (const { tool, toolpath } of setup.toolpaths) {
      const id = input.measure[index++] ?? null
      const step = () => steps.step({ done: index - 1, total, label: 'Measuring' })
      const go = step()
      if (go.isErr()) return go
      const wcs = frame.turn
      const cut: Cut = {
        profile: toolProfile(tool),
        // a tilted setup's moves are in its WCS, the grid's frame
        moves: toolpath.passes.map((p) =>
          wcs === undefined || frame.tilted ? p.moves : toFace(p.moves, (q) => fromWcs(q, wcs)),
        ),
        joined: id !== null,
      }
      const shape = metricsGeometryKey(tool, toolpath)
      const how = id === null ? 'cut' : 'measured'
      const after = new ContentHash()
        .string(face.key)
        .string(turned)
        .string(how)
        .string(shape)
        .digest()
      truth = new ContentHash().string(truth).string(turned).string(shape).digest()
      if (id === null) {
        face.pass(after, cut)
        continue
      }
      const before = tallies.get(id) ?? NO_TALLY
      const key = tallyKey(face.key, turned, metricsToolpathKey(tool, toolpath), before)
      let tally = opts.kept?.tally(key)
      if (tally === undefined) {
        const grid = face.now(step)
        if (grid.isErr()) return grid
        const g = grid.unwrap()
        // no height field in the tilted frame: not measured (as before SM-10h)
        tally = g === undefined ? null : measured(before, g, cut)
        opts.kept?.keepTally(key, tally)
        if (g === undefined) face.pass(after, cut)
        else face.cut(after)
      } else face.pass(after, cut)
      // (a Map keeps the place of an operation's first section)
      if (tally !== null) tallies.set(id, tally)
    }
  }
  const sim = simulateStock(input.simulate, {
    stamps: input.stamps,
    ...(opts.cache === undefined ? {} : { cache: opts.cache }),
    steps,
  })
  if (sim.isErr()) return sim
  const operations = [...tallies].map(([id, t]): OperationTruth => {
    const mean = t.t > 0 ? t.rt / t.t : 0
    const variance = t.t > 0 ? Math.max(0, t.rrt / t.t - mean * mean) : 0
    return {
      planOperationId: id,
      air: { feed: t.air.feed, air: t.air.air, cuttingAir: cuttingAir(t.air), seconds: t.seconds },
      removed: t.air.removed,
      load: t.t > 0 && mean > 0 ? { mean, cv: Math.sqrt(variance) / mean } : null,
    }
  })
  return Ok({ cell, operations, volume: sim.unwrap().model.volume() })
}

/**
 * SM-10h: a `CutGrid` in a rigid frame (`frame`: a tilted setup's WCS in the stock frame) whose
 * heights start at the truth's surface along its `n` (`heightField` `sample`: the first material
 * met from above; a cell over none at the stock's lowest w), so a move cut into it removes what
 * the truth holds there (an undercut reads as material: the height field's view). Undefined when
 * the model reads no height field in that frame.
 */
export function frameCutGrid(model: StockQuery, frame: SetupFrame): CutGrid | undefined {
  const f = model.heightField(frame, { mode: 'sample' })
  if (f === undefined) return undefined
  const [nu, nv] = cutGridSize(f.nu * f.cell, f.nv * f.cell, f.cell)
  if (nu !== f.nu || nv !== f.nv) return undefined
  return new CutGrid(f.nu * f.cell, f.nv * f.cell, f.cell, {
    h: Float64Array.from(f.h),
    origin: [f.origin[0], f.origin[1]],
  })
}

const shapeMemo = new WeakMap<Toolpath, string>()

/** A toolpath's geometry with its tool: what it cuts (`toolpathContent`). Memoised per object. */
function metricsGeometryKey(tool: ToolpathTool, tp: Toolpath): string {
  let k = shapeMemo.get(tp)
  if (k === undefined) {
    const h = new ContentHash()
    toolpathContent(h, tool, tp)
    k = h.digest()
    shapeMemo.set(tp, k)
  }
  return k
}

const keyMemo = new WeakMap<Toolpath, string>()

/**
 * A toolpath's content for the metrics' key: its geometry and every fed move's feed and role (the
 * air's time, the cutting air and the load read them). Memoised per toolpath object.
 */
export function metricsToolpathKey(tool: ToolpathTool, tp: Toolpath): string {
  let k = keyMemo.get(tp)
  if (k === undefined) {
    const h = new ContentHash().string(metricsGeometryKey(tool, tp))
    for (const p of tp.passes)
      for (const m of p.moves)
        if (m.kind === 'dwell') h.number(m.seconds)
        else if (m.kind === 'drill') h.number(m.feed)
        else if (m.kind !== 'rapid') h.number(m.feed).string(m.role)
    k = h.digest()
    keyMemo.set(tp, k)
  }
  return k
}
