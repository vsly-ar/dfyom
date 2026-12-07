/**
 * Plan simulation (v0.7 PW10): the column map of Run's simulated stock (DF227 SM3, `ColumnMap`)
 * laid with a job's start stock and swept along its segments up to a time, forward
 * incrementally, back by laying the start stock again. The changed tiles go to the view as Run's
 * tile messages (`takeTiles`), so the window draws them with Run's layer.
 * Doc: docs/plans/proposal-plan-workbench.md#simulation-in-plan, #implementation-pw10
 *
 * Pure and headless (a Web Worker runs it in the window, the caller's thread in tests).
 */
import { Err, Ok, type AppResult } from '../../../shared/result'
import { ColumnMap, MARK_RAPID, type SimStart } from '../../run/sim/column-map'
import { columnsOf } from '../../run/sim/columns'
import { takeTiles, type SimTiles, type SimTilesHeader } from '../../run/sim/tiles'
import type { Vec3 } from '../../toolpath/model'
import { simulateHeightmap } from '../../toolpath/simulate'
import { toolProfile, type ToolProfile } from '../../toolpath/tool-profile'
import { stampAsCut } from '../in-process-stock'
import { cutMapsStock } from '../../stock/z-dexel'
import type { PlanSimJob } from './job'

/** The index of the first segment whose end is past `t` (`ends.length` when none). */
export function segmentAt(ends: Float64Array, t: number): number {
  let lo = 0
  let hi = ends.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (ends[mid]! <= t) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** The tool tip at time `t` (stock frame) and its tool's byte; undefined without segments. */
export function tipAt(job: PlanSimJob, t: number): { at: Vec3; tool: number } | undefined {
  const n = job.ends.length
  if (n === 0) return undefined
  const k = Math.min(n - 1, segmentAt(job.ends, t))
  const f = fraction(job, k, t)
  const s = job.segments
  const o = 6 * k
  return {
    at: [
      s[o]! + (s[o + 3]! - s[o]!) * f,
      s[o + 1]! + (s[o + 4]! - s[o + 1]!) * f,
      s[o + 2]! + (s[o + 5]! - s[o + 2]!) * f,
    ],
    tool: job.tool[k]!,
  }
}

/** How far segment `k` is done at `t` (0–1). */
function fraction(job: PlanSimJob, k: number, t: number): number {
  const t0 = k === 0 ? 0 : job.ends[k - 1]!
  const t1 = job.ends[k]!
  if (t >= t1) return 1
  if (t <= t0 || t1 <= t0) return t1 <= t0 && t >= t1 ? 1 : 0
  return (t - t0) / (t1 - t0)
}

export class PlanSimulation {
  readonly map: ColumnMap
  readonly header: SimTilesHeader
  private readonly start: SimStart | undefined
  private readonly profiles: ToolProfile[]
  /** Segments swept whole. */
  private done = 0
  /** The segment being swept and how far (its tip at `partAt`). */
  private part: { k: number; at: Vec3 } | undefined
  /** The time the map shows. */
  private shown = 0

  private constructor(
    readonly job: PlanSimJob,
    id: number,
    start: SimStart | undefined,
  ) {
    this.map = new ColumnMap(job.stock, job.cell)
    this.start = start
    this.map.reset(start)
    this.profiles = job.tools.map(toolProfile)
    this.header = {
      id,
      nu: this.map.nu,
      nv: this.map.nv,
      cell: job.cell,
      preset: job.preset,
      stock: { ...job.stock },
      pose: [...job.pose],
      fromBelow: job.fromBelow,
      tools: job.tools.map((t) => t.id),
    }
  }

  /**
   * Lays the job's start stock: its earlier units swept offline (`simulateHeightmap`) with C4's
   * as-cut stamps, as the in-process stock, on this grid.
   */
  static create(job: PlanSimJob, id: number): AppResult<PlanSimulation> {
    if (job.start === undefined && job.stamps.length === 0)
      return Ok(new PlanSimulation(job, id, undefined))
    const input = job.start ?? { stock: job.stock, cell: job.cell, setups: [] }
    const maps = simulateHeightmap({ ...input, cell: job.cell })
    if (maps.isErr()) return Err(maps.unwrapErr())
    const stamped = stampAsCut(maps.unwrap(), job.stamps, job.stock)
    const probe = new ColumnMap(job.stock, job.cell)
    const start = columnsOf(
      cutMapsStock(stamped, job.stock, { cell: job.cell }),
      probe.nu,
      probe.nv,
      job.stock.thickness,
    )
    return Ok(new PlanSimulation(job, id, start))
  }

  /** The time the map shows (s). */
  get time(): number {
    return this.shown
  }

  /**
   * Sweeps the map to time `t` (clamped to the job's duration): forward from where it is, or
   * from the start stock when `t` is earlier. Stops once `deadline()` is true (checked every few
   * segments) and returns whether `t` was reached; call again to go on.
   */
  advance(t: number, deadline: () => boolean = () => false): boolean {
    const job = this.job
    const target = Math.max(0, Math.min(job.duration, t))
    if (target < this.shown) {
      this.map.reset(this.start)
      this.done = 0
      this.part = undefined
      this.shown = 0
    }
    const n = job.ends.length
    const s = job.segments
    let count = 0
    while (this.done < n) {
      const k = this.done
      const end = job.ends[k]!
      const from: Vec3 =
        this.part?.k === k ? this.part.at : [s[6 * k]!, s[6 * k + 1]!, s[6 * k + 2]!]
      if (end > target) {
        // the segment the playhead is in: swept to its point at `target`
        const f = fraction(job, k, target)
        if (f > 0) {
          const o = 6 * k
          const at: Vec3 = [
            s[o]! + (s[o + 3]! - s[o]!) * f,
            s[o + 1]! + (s[o + 4]! - s[o + 1]!) * f,
            s[o + 2]! + (s[o + 5]! - s[o + 2]!) * f,
          ]
          this.sweep(k, from, at)
          this.part = { k, at }
        }
        break
      }
      this.sweep(k, from, [s[6 * k + 3]!, s[6 * k + 4]!, s[6 * k + 5]!])
      this.part = undefined
      this.done++
      if (++count % 64 === 0 && deadline()) {
        this.shown = job.ends[this.done - 1] ?? 0
        return false
      }
    }
    this.shown = target
    return true
  }

  private sweep(k: number, a: Vec3, b: Vec3): void {
    const byte = this.job.tool[k]!
    const profile = this.profiles[byte - 1]
    if (profile === undefined) return
    const rapid = this.job.rapid[k] === 1
    this.map.sweep(a, b, this.job.fromBelow, profile, byte, rapid ? MARK_RAPID : 0)
  }

  /** The tiles changed since the last call (every tile when `full`); undefined when none. */
  tiles(full = false): SimTiles | undefined {
    return takeTiles(this.map, this.header, full, Number.POSITIVE_INFINITY)
  }
}
