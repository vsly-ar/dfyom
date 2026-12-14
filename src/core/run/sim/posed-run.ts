/**
 * A stock in any pose on the virtual machine (stock model SM-10d): the virtual machine's executed
 * motion (the SM2 motion tap) swept into the stock model's truth (a tri-dexel holding all three
 * families) through the inverse pose, so a tilted setup's program cuts what it would cut on the
 * fixture. Run's live column map cannot hold such cuts: this is the headless verification, its
 * truth compared with Plan's (`truthDifference`), the probe surface of the turned stock on its
 * fixture and, since STQ10's live view, the simulated stock while Run lays a tilted setup
 * (`StockSimulation.layTilted`). Doc: docs/architecture/stock-model.md#sm-10d-implemented,
 * #tilted-playback-and-run-live-stq10
 *
 * Pure and headless: the caller hands it segments; it never stops the run.
 */
import type { Vec3 } from '../../geometry/model'
import { rigidFrame } from '../../stock/frames'
import type { SetupFrame, StockBox, StockQuery } from '../../stock/query'
import { TriDexel } from '../../stock/tri-dexel'
import type { ToolpathTool } from '../../toolpath/model'
import { CutGrid } from '../../toolpath/simulate'
import { toolProfile, type ToolProfile } from '../../toolpath/tool-profile'
import type { AppResult } from '../../../shared/result'
import { spindleTurns, type MotionKind, type MotionSegment } from '../grbl/emulator/motion-tap'
import type { ProbeSurface } from '../grbl/emulator/probe-scene'
import { FINDING_DEPTH } from './stock-simulation'
import { machineFrame, posedBox, poseToStock, type StockPose } from './stock-pose'
import { truthDifference, type TruthDifference } from './truth-compare'

/** A long move is swept in pieces of at most this or 4 tool radii (mm), as the column map's. */
const PIECE_MIN = 2

export const POSED_FINDING_KINDS = ['rapidInMaterial', 'spindleOff'] as const
export type PosedFindingKind = (typeof POSED_FINDING_KINDS)[number]

/** A finding of the executed motion (as the column map's, `SimulationFinding`). */
export interface PosedFinding {
  readonly kind: PosedFindingKind
  readonly motion: MotionKind
  /** Where the segment ended, MPos (mm). */
  readonly at: Vec3
  /** The tool in the spindle (`T`). */
  readonly tool: number
  /** mm into material (seen along machine Z). */
  readonly depth: number
}

/**
 * The truth differs from Plan's by more than a cell somewhere: `depth` the largest difference along
 * one ray (mm), `volume` the differing volume (mm³), `at` the worst place (stock frame).
 */
export interface OffPlanFinding {
  readonly kind: 'offPlan'
  readonly depth: number
  readonly volume: number
  readonly at?: Vec3
}

/** `PosedStockRun.verify`'s answer. */
export interface PosedVerification {
  readonly difference: TruthDifference
  readonly findings: readonly (PosedFinding | OffPlanFinding)[]
}

export interface PosedRunSetup {
  readonly stock: StockBox
  /** The truth's cell (mm). */
  readonly cell: number
  readonly pose: StockPose
  /**
   * The machine point the sweep frame starts at (`machineFrame`): the setup's work zero (G54
   * MPos), so an exact lay sweeps in Plan's WCS frame.
   */
  readonly ref: Vec3
  /** The program's tools by `T` (`setupTools`). */
  readonly tools: readonly { readonly n: number; readonly tool: ToolpathTool }[]
  /** The `T` in the spindle at the start. */
  readonly spindle?: number | undefined
  /**
   * The stock as cut before ("As cut so far", the earlier setups' truth, all three families);
   * absent: raw. Copied, never changed.
   */
  readonly start?: TriDexel | undefined
  /**
   * mm: the fixture under the stock's lowest point (a probe surface below the stock over its
   * footprint, down to the bed); absent: 0 (the stock on the bed).
   */
  readonly fixtureHeight?: number | undefined
}

export class PosedStockRun implements ProbeSurface {
  /** The truth (three families), cut by the motion. */
  readonly model: TriDexel
  /** The sweep frame: machine X, Y, Z from `ref`, in the stock frame. */
  readonly frame: SetupFrame
  /** The material seen from above in the sweep frame (heights along machine Z): the findings' depth and the probe. */
  private readonly seen: CutGrid
  private readonly wMax: number
  private readonly tools = new Map<number, ToolProfile>()
  private spindle: { readonly n: number; readonly profile: ToolProfile } | undefined
  private readonly list: PosedFinding[] = []
  /** The lowest stock point and the bed (MPos Z); the stock's box in X, Y. */
  private readonly low: number
  /** The bed's top under the fixture (MPos Z). */
  readonly bed: number
  /** The posed stock box in the machine frame (MPos). */
  readonly box: { readonly min: Vec3; readonly max: Vec3 }
  /** mm³ removed so far, as seen along machine Z (the findings' surface). */
  private removed = 0

  private constructor(
    readonly setup: PosedRunSetup,
    frame: SetupFrame,
  ) {
    this.frame = frame
    const s = setup.start
    this.model =
      s === undefined
        ? new TriDexel(setup.stock, setup.cell, { families: 'xyz' })
        : TriDexel.from(s.snapshot())
    const field = this.model.heightField(frame, { mode: 'sample' })!
    const n = field.nu * field.nv
    let floor = Infinity
    for (let k = 0; k < n; k++) floor = Math.min(floor, field.h[k]!)
    this.wMax = -Infinity
    for (let k = 0; k < n; k++) this.wMax = Math.max(this.wMax, field.h[k]!)
    this.seen = new CutGrid(field.nu * field.cell, field.nv * field.cell, field.cell, {
      h: Float64Array.from(field.h),
      origin: field.origin,
      opposite: new Float32Array(n).fill(-floor),
    })
    for (const { n: t, tool } of setup.tools) this.tools.set(t, toolProfile(tool))
    this.install(setup.spindle)
    this.box = posedBox(setup.pose, setup.stock)
    this.low = this.box.min[2]
    this.bed = this.low - (setup.fixtureHeight ?? 0)
  }

  /** The run of `setup`; refused when the pose is not rigid (`frameNotRigid`). */
  static create(setup: PosedRunSetup): AppResult<PosedStockRun> {
    return rigidFrame(machineFrame(setup.pose, setup.ref), 'PosedStockRun').map(
      (f) => new PosedStockRun(setup, f),
    )
  }

  /** The operator installs tool `n` (absent or unknown: the spindle keeps its tool). */
  private install(n: number | undefined): void {
    if (n === undefined || n === this.spindle?.n) return
    const profile = this.tools.get(n)
    if (profile !== undefined) this.spindle = { n, profile }
  }

  /** A physical point (MPos + tip offset) in the sweep frame. */
  private local(p: Vec3): Vec3 {
    const r = this.setup.ref
    return [p[0] - r[0], p[1] - r[1], p[2] - r[2]]
  }

  /**
   * Sweeps one executed segment (the tool the program asked for goes in first) and records its
   * findings. A probe's overtravel is not cut.
   */
  segment(seg: MotionSegment): void {
    this.install(seg.tool)
    const tool = this.spindle
    if (tool === undefined || seg.overtravel === true) return
    const off = seg.tipOffset
    const a = this.local([seg.from[0] + off[0], seg.from[1] + off[1], seg.from[2] + off[2]])
    const b = this.local([seg.to[0] + off[0], seg.to[1] + off[1], seg.to[2] + off[2]])
    // above the stock's highest point: nothing to cut
    if (Math.min(a[2], b[2]) >= this.wMax) return
    const R = tool.profile.radius
    const g = this.seen
    g.resetStats()
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    const pieces = Math.max(1, Math.ceil(len / Math.max(4 * R, PIECE_MIN)))
    let prev = a
    for (let k = 1; k <= pieces; k++) {
      const t = k / pieces
      const q: Vec3 =
        k === pieces
          ? b
          : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
      g.segment(tool.profile, prev, q)
      prev = q
    }
    // the truth: rapids cut as feeds do (a rapid into material is a finding, not a skipped move)
    const swept = this.model.sweepFrame(
      this.frame,
      tool.profile,
      a,
      [{ kind: 'line', to: b, feed: 1, role: 'cut' }],
      { defer: true },
    )
    this.removed += g.stats.height * g.cell * g.cell
    const depth = g.stats.depth
    if (swept.isErr() || g.stats.removed === 0 || depth < FINDING_DEPTH) return
    const at: Vec3 = [seg.to[0], seg.to[1], seg.to[2]]
    if (seg.rapid) this.found('rapidInMaterial', seg.kind, at, tool.n, depth)
    if (!spindleTurns(seg) && seg.kind !== 'probe')
      this.found('spindleOff', seg.kind, at, tool.n, depth)
  }

  /** A finding, merged with the previous one of its kind when it continues the same motion. */
  private found(kind: PosedFindingKind, motion: MotionKind, at: Vec3, tool: number, depth: number) {
    const prev = this.list.at(-1)
    if (prev !== undefined && prev.kind === kind && prev.motion === motion && prev.tool === tool) {
      if (depth > prev.depth) this.list[this.list.length - 1] = { ...prev, at, depth }
      return
    }
    this.list.push({ kind, motion, at, tool, depth })
  }

  get findings(): readonly PosedFinding[] {
    return this.list
  }

  /** mm³ removed so far (seen along machine Z: an undercut's removal under material is not counted). */
  get removedVolume(): number {
    return this.removed
  }

  /** The tool in the spindle (`T`); undefined: none known. */
  get spindleTool(): number | undefined {
    return this.spindle?.n
  }

  /**
   * The physical Z of the highest material under a disc of radius `r` about the physical point
   * `p` (seen along machine Z); undefined when none lies under it.
   */
  surfaceUnder(p: Vec3, r: number): number | undefined {
    const q = this.local(p)
    const g = this.seen
    const c = g.cell
    const floor = -(g.opposite?.[0] ?? Infinity)
    const i0 = Math.max(0, Math.floor((q[0] - r - g.ou) / c))
    const i1 = Math.min(g.nu - 1, Math.floor((q[0] + r - g.ou) / c))
    const j0 = Math.max(0, Math.floor((q[1] - r - g.ov) / c))
    const j1 = Math.min(g.nv - 1, Math.floor((q[1] + r - g.ov) / c))
    let best = -Infinity
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const h = g.h[j * g.nu + i]!
        if (h <= floor) continue
        const d = Math.hypot(g.ou + (i + 0.5) * c - q[0], g.ov + (j + 0.5) * c - q[1])
        if (d <= r + c / 2 && h > best) best = h
      }
    return Number.isFinite(best) ? best + this.setup.ref[2] : undefined
  }

  /** The truth with every deferred cut carried into its families. */
  truth(): TriDexel {
    this.model.flush()
    return this.model
  }

  /**
   * The headless verification: the truth cut so far against Plan's (`plan`, the same stock and
   * cell) ray by ray (`truthDifference`): equal within a cell, or the finding `offPlan` (a wrong
   * angle, a wrong zero) with the motion's own findings.
   */
  verify(plan: StockQuery): PosedVerification {
    const difference = truthDifference(plan, this.truth())
    return {
      difference,
      findings: [
        ...this.list,
        ...(difference.equal
          ? []
          : [
              {
                kind: 'offPlan' as const,
                depth: difference.max,
                volume: difference.volume,
                ...(difference.at === undefined ? {} : { at: difference.at }),
              },
            ]),
      ],
    }
  }

  /** A physical machine point in the stock frame. */
  toStock(p: Vec3): Vec3 {
    return poseToStock(this.setup.pose, p)
  }

  /**
   * `ProbeSurface`: whether a tool of `profile` with its tip at the physical point `p` touches the
   * stock as cut (seen along machine Z, so the tilted faces and the cut probe as they lie) or the
   * fixture under it (a solid over the stock's box in X, Y from the bed to its lowest point).
   */
  touches(profile: ToolProfile, p: Vec3): boolean {
    const R = profile.radius
    const { min, max } = this.box
    const near =
      p[0] + R >= min[0] && p[0] - R <= max[0] && p[1] + R >= min[1] && p[1] - R <= max[1]
    if (!near) return false
    if (p[2] <= this.low && p[2] >= this.bed - 1e-9 && this.setup.fixtureHeight !== undefined)
      return true
    const q = this.local(p)
    const g = this.seen
    const c = g.cell
    const i0 = Math.max(0, Math.floor((q[0] - R - g.ou) / c))
    const i1 = Math.min(g.nu - 1, Math.floor((q[0] + R - g.ou) / c))
    const j0 = Math.max(0, Math.floor((q[1] - R - g.ov) / c))
    const j1 = Math.min(g.nv - 1, Math.floor((q[1] + R - g.ov) / c))
    const floor = -(g.opposite?.[0] ?? Infinity)
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const h = g.h[j * g.nu + i]!
        if (h <= floor) continue
        const dx = g.ou + (i + 0.5) * c - q[0]
        const dy = g.ov + (j + 0.5) * c - q[1]
        const d = Math.hypot(dx, dy)
        if (d > R + 1e-9) continue
        if (q[2] + profile.surface(Math.min(d, R)) <= h + 2e-5) return true
      }
    return false
  }
}
