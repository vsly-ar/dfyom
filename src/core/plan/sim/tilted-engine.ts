/**
 * Plan simulation of a tilted setup (stock model SM-10f, STQ10): the column map holds no tilted
 * cut, so a tilted job plays on the stock model's truth itself. The start stock is swept as the
 * in-process stock is (`simulateStock`, every family); the scope's segments are swept in the
 * setup's WCS (`sweepFrame`, deferred) up to a time, forward incrementally, back from the latest
 * keyframe (a snapshot every few segments) before it; the view draws the truth's surface
 * (`dexelMesh`) as often as the host asks for it. Rapids cut as feeds do (as the axis setups'
 * column map and Run's), and a rapid that removes material leaves a **rapid mark** (`marks`): the
 * material is followed along the tool axis on a height field of the truth in the setup's frame
 * (`seen`, as Run's `PosedStockRun` reads it), cut by every segment, so a rapid over what this
 * scope already cleared is no mark.
 * Doc: docs/architecture/stock-model.md#sm-10f-implemented, #tilted-playback-and-run-live-stq10
 *
 * Pure and headless (the Plan simulation's worker runs it, the caller's thread in tests).
 */
import { Err, Ok, type AppResult } from '../../../shared/result'
import { dexelMesh } from '../../stock/dexel-mesh'
import { rigidFrame } from '../../stock/frames'
import type { InProcessStockMesh } from '../../stock/mesh'
import type { SetupFrame } from '../../stock/query'
import { simulateStock } from '../../stock/simulate-stock'
import { TriDexel, type TriDexelSnapshot } from '../../stock/tri-dexel'
import type { Move, Vec3 } from '../../toolpath/model'
import { CutGrid } from '../../toolpath/simulate'
import { toolProfile, type ToolProfile } from '../../toolpath/tool-profile'
import { FINDING_DEPTH } from '../../run/sim/stock-simulation'
import { sweeps, type PlanSimJob } from './job'

/** Keyframes over the scope (a back seek sweeps at most 1/KEYFRAMES of it again). */
const KEYFRAMES = 8
/** The fewest segments between two keyframes. */
const KEYFRAME_MIN = 256
/** Segments per sweep call (and between two deadline checks). */
const BATCH = 256

/** How far segment `k` is done at `t` (0–1), as the column-map engine's. */
function fraction(job: PlanSimJob, k: number, t: number): number {
  const t0 = k === 0 ? 0 : job.ends[k - 1]!
  const t1 = job.ends[k]!
  if (t >= t1) return 1
  if (t <= t0 || t1 <= t0) return t1 <= t0 && t >= t1 ? 1 : 0
  return (t - t0) / (t1 - t0)
}

/** A rapid that removed material: its segment and where it ended (stock frame, as the job's). */
export interface RapidMark {
  readonly k: number
  readonly at: Vec3
}

export class TiltedPlanSimulation {
  private readonly model: TriDexel
  private readonly frame: SetupFrame
  private readonly profiles: (ToolProfile | undefined)[]
  /** The material seen along the tool axis in the frame (the truth's `sample` field, cut on). */
  private readonly seen: CutGrid
  /** The rapid marks by segment, ascending. */
  private readonly rapidMarks = new Map<number, Vec3>()
  /** Keyframes: the segments swept whole, the truth and the seen heights then, ascending. */
  private readonly keys: { done: number; snap: TriDexelSnapshot; seen: Float64Array }[] = []
  private readonly every: number
  /** Segments swept whole. */
  private done = 0
  /** The segment being swept and how far (its tip at `at`, frame coordinates). */
  private part: { k: number; at: Vec3; f: number } | undefined
  private shown = 0
  /** The truth changed since the last mesh. */
  private changed = true

  private constructor(
    readonly job: PlanSimJob,
    readonly id: number,
    model: TriDexel,
    frame: SetupFrame,
  ) {
    this.model = model
    this.frame = frame
    this.profiles = job.tools.map((t) => (sweeps(t) ? toolProfile(t) : undefined))
    this.every = Math.max(KEYFRAME_MIN, Math.ceil(job.ends.length / KEYFRAMES))
    // the material from the frame's +w side (as `PosedStockRun.seen`): a rapid's removal is read here
    const field = model.heightField(frame, { mode: 'sample' })!
    const n = field.nu * field.nv
    let floor = Infinity
    for (let k = 0; k < n; k++) floor = Math.min(floor, field.h[k]!)
    this.seen = new CutGrid(field.nu * field.cell, field.nv * field.cell, field.cell, {
      h: Float64Array.from(field.h),
      origin: field.origin,
      opposite: new Float32Array(n).fill(-floor),
    })
    this.keys.push({ done: 0, snap: model.snapshot(), seen: Float64Array.from(this.seen.h) })
  }

  /** Lays the start stock: the earlier units and the as-cut stamps swept into the truth. */
  static create(job: PlanSimJob, id: number): AppResult<TiltedPlanSimulation> {
    const frame = job.tilted
    if (frame === undefined) throw new Error('TiltedPlanSimulation: not a tilted job')
    const input = job.start ?? { stock: job.stock, cell: job.cell, setups: [] }
    const sim = simulateStock({ ...input, cell: job.cell }, { stamps: job.stamps, families: 'xyz' })
    if (sim.isErr()) return Err(sim.unwrapErr())
    const model = sim.unwrap().model
    // the frame is checked once (rigid): a sweep in it is never refused after
    const rigid = rigidFrame(frame, 'TiltedPlanSimulation')
    if (rigid.isErr()) return Err(rigid.unwrapErr())
    return Ok(new TiltedPlanSimulation(job, id, model, frame))
  }

  /** The time the truth shows (s). */
  get time(): number {
    return this.shown
  }

  /**
   * Sweeps the truth to time `t` (clamped to the job's duration): forward from where it is, or
   * from the latest keyframe before `t`. Stops once `deadline()` is true (checked every batch of
   * segments) and returns whether `t` was reached; call again to go on.
   */
  advance(t: number, deadline: () => boolean = () => false): boolean {
    const job = this.job
    const target = Math.max(0, Math.min(job.duration, t))
    if (target < this.shown) this.rewind(target)
    const n = job.ends.length
    while (this.done < n && job.ends[this.done]! <= target) {
      // a batch: whole segments of one tool, each starting where the one before it ends
      const k0 = this.done
      const byte = job.tool[k0]!
      const from: Vec3 = this.part?.k === k0 ? this.part.at : this.point(k0, 0)
      const moves: Move[] = []
      let k = k0
      while (
        k < n &&
        k - k0 < BATCH &&
        job.ends[k]! <= target &&
        job.tool[k] === byte &&
        (k === k0 || this.joins(k))
      ) {
        // rapids cut too (a line to the kernel, which skips rapid moves)
        moves.push({ kind: 'line', to: this.point(k, 1), feed: 1000, role: 'cut' })
        k++
      }
      this.follow(k0, from, moves)
      this.sweep(byte, from, moves)
      this.part = undefined
      this.done = k
      // a keyframe at each `every` segments swept whole
      const lastKey = this.keys.at(-1)!.done
      if (this.done - lastKey >= this.every)
        this.keys.push({
          done: this.done,
          snap: this.model.snapshot(),
          seen: Float64Array.from(this.seen.h),
        })
      if (deadline() && this.done < n && job.ends[this.done]! <= target) {
        this.shown = job.ends[this.done - 1] ?? 0
        return false
      }
    }
    // the segment the playhead is in: swept to its point at `target`
    if (this.done < n) {
      const k = this.done
      const f = fraction(job, k, target)
      if (f > 0 && !(this.part?.k === k && this.part.f >= f)) {
        const from = this.part?.k === k ? this.part.at : this.point(k, 0)
        const at = this.point(k, f)
        const moves: Move[] = [{ kind: 'line', to: at, feed: 1000, role: 'cut' }]
        this.follow(k, from, moves, f)
        this.sweep(job.tool[k]!, from, moves)
        this.part = { k, at, f }
      }
    }
    this.shown = target
    return true
  }

  /** The truth's surface now (part frame); undefined when unchanged since the last call. */
  mesh(): InProcessStockMesh | undefined {
    if (!this.changed) return undefined
    this.changed = false
    this.model.flush()
    return dexelMesh(this.model)
  }

  /**
   * The rapid marks swept so far (stock frame, as the job's segments): where each rapid that
   * removed material ended (a rapid cut short by the playhead: where it is now).
   */
  marks(): readonly RapidMark[] {
    return [...this.rapidMarks].map(([k, at]) => ({ k, at }))
  }

  /** The truth as at the latest keyframe at or before `t`. */
  private rewind(t: number): void {
    const job = this.job
    let key = this.keys[0]!
    for (const k of this.keys) if (k.done === 0 || job.ends[k.done - 1]! <= t) key = k
    // keyframes past it are kept: forward again they are passed by, not taken again
    this.model.restore(key.snap)
    this.seen.h.set(key.seen)
    for (const k of [...this.rapidMarks.keys()]) if (k >= key.done) this.rapidMarks.delete(k)
    this.done = key.done
    this.part = undefined
    this.shown = key.done === 0 ? 0 : job.ends[key.done - 1]!
    this.changed = true
  }

  /**
   * Cuts `moves` (segments `k0`, `k0 + 1`, …, frame coordinates, from `from`) into the seen
   * heights in order; a rapid that removes `FINDING_DEPTH` or more leaves its mark (`f`: the one
   * segment `k0` swept to `f`).
   */
  private follow(k0: number, from: Vec3, moves: readonly Move[], f = 1): void {
    const profile = this.profiles[this.job.tool[k0]! - 1]
    if (profile === undefined) return
    const g = this.seen
    let at = from
    for (const [i, m] of moves.entries()) {
      const k = k0 + i
      const rapid = this.job.rapid[k] === 1
      if (rapid) g.resetStats()
      g.cut(profile, at, [m])
      if (m.kind === 'line') at = m.to
      // a rapid marked part-way keeps its mark, moved to where it now ends
      const removed = g.stats.removed > 0 && g.stats.depth >= FINDING_DEPTH
      if (rapid && (removed || this.rapidMarks.has(k)))
        this.rapidMarks.set(k, this.stockPoint(k, i === moves.length - 1 ? f : 1))
    }
  }

  /** Segment `k`'s point at `f` in the stock frame (the job's own coordinates). */
  private stockPoint(k: number, f: number): Vec3 {
    const s = this.job.segments
    const o = 6 * k
    return [
      s[o]! + (s[o + 3]! - s[o]!) * f,
      s[o + 1]! + (s[o + 4]! - s[o + 1]!) * f,
      s[o + 2]! + (s[o + 5]! - s[o + 2]!) * f,
    ]
  }

  /** Segment `k`'s point at `f` (0 start, 1 end) in the setup's WCS. */
  private point(k: number, f: number): Vec3 {
    const s = this.job.segments
    const o = 6 * k
    const p: Vec3 = [
      s[o]! + (s[o + 3]! - s[o]!) * f,
      s[o + 1]! + (s[o + 4]! - s[o + 1]!) * f,
      s[o + 2]! + (s[o + 5]! - s[o + 2]!) * f,
    ]
    const { origin: q, u, v, n } = this.frame
    const d: Vec3 = [p[0] - q[0], p[1] - q[1], p[2] - q[2]]
    const dot = (a: Vec3) => d[0] * a[0] + d[1] * a[1] + d[2] * a[2]
    return [dot(u), dot(v), dot(n)]
  }

  /** Segment `k` starts where segment `k − 1` ends. */
  private joins(k: number): boolean {
    const s = this.job.segments
    const a = 6 * k
    const b = 6 * (k - 1) + 3
    return s[a] === s[b] && s[a + 1] === s[b + 1] && s[a + 2] === s[b + 2]
  }

  private sweep(byte: number, from: Vec3, moves: readonly Move[]): void {
    const profile = this.profiles[byte - 1]
    if (profile === undefined || moves.length === 0) return
    // the frame was checked rigid in `create`: the sweep is not refused
    void this.model.sweepFrame(this.frame, profile, from, moves, { defer: true })
    this.changed = true
  }
}
