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
import { Ok, type AppResult } from '../../shared/result'
import { localStock, type Direction } from '../geometry/face'
import type { ArcMove, LineMove, Toolpath, ToolpathTool, Vec3 } from '../toolpath/model'
import {
  CutGrid,
  cutGridSize,
  SIMULATE_CELL_MIN,
  toFace,
  type SimulateInput,
} from '../toolpath/simulate'
import { resolveSetupFrame } from '../toolpath/setup-frame'
import { toolProfile } from '../toolpath/tool-profile'
import { fromWcs } from '../toolpath/wcs'
import { noSteps, type Steps } from '../workers/steps'
import { addAirFeed, AIR_REMOVAL, airFeed, cuttingAir, NO_AIR_FEED, type AirFeed } from './air-feed'
import { ContentHash, toolpathContent } from './keys'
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

/** Sums of one operation while it is swept (it may be cut in several sections). */
interface Tally {
  air: AirFeed
  seconds: number
  /** Σ t, Σ r·t, Σ r²·t over the loaded moves (t minutes, r mm³/min). */
  t: number
  rt: number
  rrt: number
}

const newTally = (): Tally => ({ air: NO_AIR_FEED, seconds: 0, t: 0, rt: 0, rrt: 0 })

/** The operations' truth metrics and the truth's volume (SM-11 § Definitions, § Rules). */
export function stockMetrics(
  input: StockMetricsInput,
  opts: { readonly cache?: SnapshotCache; readonly steps?: Steps } = {},
): AppResult<StockMetrics> {
  const steps = opts.steps ?? noSteps
  const { stock } = input.simulate
  const cell = input.simulate.cell ?? metricsCell(stock)
  const grids = new Map<Direction, CutGrid>()
  const gridOf = (d: Direction) => {
    let g = grids.get(d)
    if (g === undefined) {
      const local = localStock(d, stock)
      g = new CutGrid(local.length, local.width, cell)
      grids.set(d, g)
    }
    return g
  }
  const tallies = new Map<string, Tally>()
  const order: string[] = []
  let index = 0
  const total = input.simulate.setups.reduce((n, s) => n + s.toolpaths.length, 0)
  for (const [k, setup] of input.simulate.setups.entries()) {
    const frame = resolveSetupFrame(setup, stock)
    // SM-10h: a tilted setup's moves on a grid in its WCS, from the truth after the setups
    // before it (every face: a tilted frame has no face of its own to keep apart)
    let tilted: CutGrid | undefined
    if (frame.tilted && setup.toolpaths.length > 0) {
      const before = simulateStock(
        { ...input.simulate, cell, setups: input.simulate.setups.slice(0, k) },
        {
          stamps: input.stamps,
          families: 'xyz',
          ...(opts.cache === undefined ? {} : { cache: opts.cache }),
        },
      )
      if (before.isErr()) return before
      tilted = frameCutGrid(before.unwrap().model, frame.wcs)
    }
    for (const { tool, toolpath } of setup.toolpaths) {
      const id = input.measure[index++] ?? null
      const step = steps.step({ done: index - 1, total, label: 'Measuring' })
      if (step.isErr()) return step
      // no height field in the tilted frame: not measured (as before SM-10h)
      const grid = frame.tilted ? tilted : gridOf(frame.direction)
      if (grid === undefined) continue
      const profile = toolProfile(tool)
      const wcs = frame.turn
      // a tilted setup's moves are in its WCS, the grid's frame
      const faced = toolpath.passes.map((p) =>
        wcs === undefined || frame.tilted ? p.moves : toFace(p.moves, (q) => fromWcs(q, wcs)),
      )
      if (id === null) {
        for (const moves of faced) grid.cut(profile, undefined, moves)
        continue
      }
      let tally = tallies.get(id)
      if (tally === undefined) {
        tally = newTally()
        tallies.set(id, tally)
        order.push(id)
      }
      const t = tally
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
      for (const moves of faced) {
        t.air = addAirFeed(t.air, airFeed(grid, profile, from, moves, each))
        const last = moves.at(-1)
        if (last !== undefined)
          from = last.kind === 'drill' ? [last.at[0], last.at[1], last.retract] : last.to
      }
    }
  }
  const sim = simulateStock(input.simulate, {
    stamps: input.stamps,
    ...(opts.cache === undefined ? {} : { cache: opts.cache }),
    steps,
  })
  if (sim.isErr()) return sim
  const operations = order.map((id): OperationTruth => {
    const t = tallies.get(id)!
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

const keyMemo = new WeakMap<Toolpath, string>()

/**
 * A toolpath's content for the metrics' key: its geometry (`toolpathContent`) and every fed move's
 * feed (the air's time and the load read them). Memoised per toolpath object.
 */
export function metricsToolpathKey(tool: ToolpathTool, tp: Toolpath): string {
  let k = keyMemo.get(tp)
  if (k === undefined) {
    const h = new ContentHash()
    toolpathContent(h, tool, tp)
    for (const p of tp.passes)
      for (const m of p.moves)
        if (m.kind === 'dwell') h.number(m.seconds)
        else if (m.kind !== 'rapid') h.number(m.feed)
    k = h.digest()
    keyMemo.set(tp, k)
  }
  return k
}
