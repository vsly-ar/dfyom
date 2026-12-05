/**
 * The simulated stock (hardening DF227 SM3): the column map laid on the virtual bed at a pose, cut
 * by the virtual machine's executed motion (the SM2 motion tap) through the tool in the virtual
 * spindle, with the findings a real cut would have shown. Lives in the machine host beside the
 * emulator. Doc: docs/modes/run-simulation.md#model, #findings, #implementation-sm3
 *
 * Pure and headless: the host hands it segments and the executing line; it never stops the run.
 */
import { z } from 'zod'
import { ToolpathToolSchema } from '../../toolpath/schemas'
import {
  cutGridSize,
  SIMULATE_CELL_MIN,
  SIMULATE_CELLS_MAX,
  toolProfile,
  type ToolProfile,
} from '../../toolpath/simulate'
import type { Vec3 } from '../../toolpath/model'
import { setupFrame } from '../../toolpath/wcs'
import { MOTION_KINDS, type MotionKind, type MotionSegment } from '../grbl/emulator/motion-tap'
import type { ProbeSurface } from '../grbl/emulator/probe-scene'
import {
  ColumnMap,
  MARK_RAPID,
  MARK_SPINDLE_OFF,
  SIM_PRESETS,
  simulationCell,
  type SimPreset,
} from './column-map'

/** A removal shallower than this (mm) is no finding: a probe's overtravel, float noise at a face. */
export const FINDING_DEPTH = 0.02
/**
 * How far past the stock's far face a tool's full diameter may go without a `throughBottom`
 * finding (mm): a through cut's breakthrough (0.5 mm by default, `DEFAULT_BREAKTHROUGH`) with room
 * to spare. A pointed tool's point (a drill's, a V-bit's, a ball's) goes deeper by its length.
 */
export const THROUGH_ALLOWANCE = 1
/** Findings listed in the summary; the rest are counted in `more`. */
export const FINDINGS_LISTED = 20

export const FINDING_KINDS = [
  'rapidInMaterial',
  'spindleOff',
  'outsideStock',
  'throughBottom',
] as const
export type FindingKind = (typeof FINDING_KINDS)[number]

const Num = z.number().refine(Number.isFinite, 'must be finite')
const Pos = z.number().positive().max(10_000)
const Vec3Schema = z.tuple([Num, Num, Num]).readonly()

/**
 * What the host needs to simulate the stock (main builds it from the plan,
 * `simulationSetupOf`): the stock, how the virtual operator laid it, the cell, and the program's
 * tools by `T` number with the one in the spindle at the start.
 */
export const SimulationSetupSchema = z
  .object({
    stock: z.object({ length: Pos, width: Pos, thickness: Pos }),
    /** The setup laid: top (`+z`) or bottom (`-z`) up; side setups wait for tri-dexel (SMQ2). */
    direction: z.enum(['+z', '-z']),
    rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
    /**
     * The pose: where the setup frame's origin (the up face's front-left corner, as `setupFrame`
     * turns it, on the up face) lies in the physical machine frame (MPos, mm).
     */
    corner: Vec3Schema,
    /** mm (`simulationCell`). */
    cell: z.number().min(SIMULATE_CELL_MIN).max(100),
    /** The program's tools by `T` number (a plan setup numbers them 1, 2, … in order of use). */
    tools: z
      .array(z.object({ n: z.number().int().min(1).max(255), tool: ToolpathToolSchema }))
      .max(255),
    /** The `T` in the spindle at the start (the setup's first tool); absent: none known. */
    spindle: z.number().int().min(1).max(255).exactOptional(),
    /**
     * DF227 SM4b: the quality preset `cell` came from (the app's remembered one, laid by the
     * client); absent: Balanced.
     */
    preset: z.enum(Object.keys(SIM_PRESETS) as [SimPreset, ...SimPreset[]]).exactOptional(),
    /**
     * DF227 SM4b: the setup's work zero on the laid stock (MPos, mm): `corner` plus the setup's
     * zero, as `prepareWorkZero` gives it; "Zero at stock corner" sets G54 there. Absent: unknown.
     */
    workZero: Vec3Schema.exactOptional(),
  })
  .refine((s) => {
    const [nu, nv] = cutGridSize(s.stock.length, s.stock.width, s.cell)
    return nu * nv <= SIMULATE_CELLS_MAX
  }, `at most ${SIMULATE_CELLS_MAX} cells`)
export type SimulationSetup = z.output<typeof SimulationSetupSchema>

export const SimulationFindingSchema = z.object({
  kind: z.enum(FINDING_KINDS),
  /** What moved: a program line (`feed`, `rapid`), a jog, a probe, homing. */
  motion: z.enum(MOTION_KINDS),
  /** The program line (1-based, the host's executing-line estimate) of a run's motion. */
  line: z.number().int().exactOptional(),
  /** Where the segment ended, in work coordinates (mm). */
  at: Vec3Schema,
  /** The tool in the spindle (`T` number). */
  tool: z.number().int(),
  /** mm: into material, below the up face (`outsideStock`) or past the far face (`throughBottom`). */
  depth: Num,
})
export type SimulationFinding = z.output<typeof SimulationFindingSchema>

/** `run.status.get`'s `simulation` (docs/modes/run-simulation.md#agent-api); never the map. */
export const SimulationSummarySchema = z.object({
  cell: Num,
  /** mm³ removed so far. */
  removedVolume: Num,
  /** The tool in the spindle (`T` number); absent: none known. */
  tool: z.number().int().exactOptional(),
  findings: z.array(SimulationFindingSchema).max(FINDINGS_LISTED),
  /** Findings past the listed ones. */
  more: z.number().int().exactOptional(),
  /** Counts the stock's changes. */
  revision: z.number().int(),
})
export type SimulationSummary = z.output<typeof SimulationSummarySchema>

const r3 = (v: number): number => Math.round(v * 1000) / 1000 || 0

interface OpenFinding {
  readonly finding: { -readonly [K in keyof SimulationFinding]: SimulationFinding[K] }
  readonly motion: MotionKind
  readonly line: number | undefined
  /**
   * Into material: the material level the run of segments entered at (the sweep's own frame,
   * its first removal's depth above its tip), so a plunge flushed in pieces counts whole.
   */
  readonly entry: number | undefined
}

export class StockSimulation implements ProbeSurface {
  private grid: ColumnMap
  /** The quality preset the cell came from (SM4: the Simulation tab's select; the setup's is Balanced). */
  private quality: SimPreset = 'balanced'
  /** The tool sweeps from below in the stock frame (a bottom setup). */
  readonly fromBelow: boolean
  private readonly profiles = new Map<number, ToolProfile>()
  private installed: number | undefined
  /** Physical machine frame → stock frame: `stock[i] = o[i] + Σ m[i][j]·(p[j] − corner[j])`. */
  private readonly o: Vec3
  private readonly m: readonly Vec3[]
  private readonly listed: SimulationFinding[] = []
  private total = 0
  /** The findings the previous segment made, by kind: the next one's of the same run merge in. */
  private open = new Map<FindingKind, OpenFinding>()
  /**
   * DF227 SM5: the last probe's contact and where its overtravel ended (reported MPos): the move
   * back out along it is not cut either.
   */
  private dent: { readonly contact: Vec3; end: Vec3 } | undefined

  constructor(readonly setup: SimulationSetup) {
    this.quality = setup.preset ?? 'balanced'
    this.grid = new ColumnMap(setup.stock, setup.cell)
    const f = setupFrame(setup.direction, setup.rotation, setup.stock)
    this.fromBelow = f.n[2] < 0
    // the part frame's stock spans z [−T, 0]; the stock frame's [0, T]
    this.o = [f.origin[0], f.origin[1], f.origin[2] + setup.stock.thickness]
    this.m = [0, 1, 2].map((i): Vec3 => [f.u[i]!, f.v[i]!, f.n[i]!])
    for (const { n, tool } of setup.tools) this.profiles.set(n, toolProfile(tool))
    this.installed =
      setup.spindle !== undefined && this.profiles.has(setup.spindle) ? setup.spindle : undefined
  }

  /** The column map (a new one after `setPreset`). */
  get map(): ColumnMap {
    return this.grid
  }

  get preset(): SimPreset {
    return this.quality
  }

  /** The cell now (mm): the setup's, or the chosen preset's. */
  get cell(): number {
    return this.grid.cell
  }

  /**
   * DF227 SM4: another quality preset: the cell for this stock (`simulationCell`) and a new map,
   * raw; findings cleared. The pose and the tool in the spindle stay.
   */
  setPreset(preset: SimPreset): void {
    this.quality = preset
    const revision = this.grid.revision
    this.grid = new ColumnMap(this.setup.stock, simulationCell(this.setup.stock, preset))
    // the revision keeps counting up across maps
    this.grid.revision = revision + 1
    this.clearFindings()
  }

  /**
   * DF227 SM4: the pose as a 3 × 4 matrix row by row, stock frame → physical machine frame
   * (`p = R · s + t`; the inverse of `toStock`), for the view.
   */
  pose(): number[] {
    const { o, m } = this
    const c = this.setup.corner
    // toStock: s = o + M (p − c), M orthonormal → p = Mᵀ s + (c − Mᵀ o)
    const out: number[] = []
    for (let i = 0; i < 3; i++) {
      const r: [number, number, number] = [m[0]![i]!, m[1]![i]!, m[2]![i]!]
      const t = c[i]! - (r[0] * o[0] + r[1] * o[1] + r[2] * o[2])
      out.push(r[0] || 0, r[1] || 0, r[2] || 0, t || 0)
    }
    return out
  }

  /** The tool in the virtual spindle (`T` number); undefined: none known, nothing cuts. */
  get spindleTool(): number | undefined {
    return this.installed
  }

  /**
   * The virtual operator installs tool `n` (a tool change's Continue): true when the program's
   * tools have it; otherwise the spindle keeps its tool (which tool went in is asked in the UI).
   */
  install(n: number): boolean {
    if (!this.profiles.has(n)) return false
    this.installed = n
    this.open.clear()
    this.dent = undefined
    return true
  }

  /** A physical machine position (MPos + tip offset) in the stock frame. */
  toStock(p: Vec3): Vec3 {
    const { o, m } = this
    const c = this.setup.corner
    const x = p[0] - c[0]
    const y = p[1] - c[1]
    const z = p[2] - c[2]
    const at = (i: number) => o[i]! + m[i]![0] * x + m[i]![1] * y + m[i]![2] * z
    return [at(0), at(1), at(2)]
  }

  /** A stock-frame point in the physical machine frame (`toStock`'s inverse). */
  fromStock(s: Vec3): Vec3 {
    const p = this.pose()
    const at = (i: number) =>
      p[4 * i]! * s[0] + p[4 * i + 1]! * s[1] + p[4 * i + 2]! * s[2] + p[4 * i + 3]!
    return [at(0), at(1), at(2)]
  }

  /** DF227 SM5: the shape of the tool in the virtual spindle; undefined: none known. */
  get spindleProfile(): ToolProfile | undefined {
    return this.installed === undefined ? undefined : this.profiles.get(this.installed)
  }

  /**
   * DF227 SM5 (`ProbeSurface`): whether a tool of `profile` with its tip at the physical point `p`
   * touches the stock as cut (docs/modes/run-simulation.md#implementation-sm5).
   */
  touches(profile: ToolProfile, p: Vec3): boolean {
    return this.map.touches(this.toStock(p), profile, this.fromBelow)
  }

  /**
   * DF227 SM5: the physical Z of the highest material under a disc of radius `r` about the
   * physical point `p` (where a touch plate laid under the tool rests); undefined when none lies
   * under it (beside the stock, over a through hole).
   */
  surfaceUnder(p: Vec3, r: number): number | undefined {
    const s = this.toStock(p)
    const h = this.map.highestUnder(s[0], s[1], r, this.fromBelow)
    if (h === undefined) return undefined
    return this.fromStock([s[0], s[1], this.fromBelow ? -h : h])[2]
  }

  /**
   * DF227 SM5b: the bed's (spoilboard's) top, physical Z: the virtual operator laid the stock on
   * it, so it is the stock's bottom (`box().min[2]`); a flat plane over the whole travel, its holes
   * ignored (docs/modes/run-simulation.md#implementation-sm5b).
   */
  get bed(): number {
    return this.box().min[2]
  }

  /**
   * DF227 SM5b: where a touch plate laid under the tool at the physical point `p` rests: on the
   * highest material under a disc of radius `r` (`surfaceUnder`), else on the bed (beside the
   * stock, over a through hole). Physical Z.
   */
  restUnder(p: Vec3, r: number): number {
    return this.surfaceUnder(p, r) ?? this.bed
  }

  /** DF227 SM5: the raw stock's box in the physical machine frame (quarter turns: exact), MPos. */
  box(): { readonly min: Vec3; readonly max: Vec3 } {
    const { length: L, width: W, thickness: T } = this.setup.stock
    const min: [number, number, number] = [Infinity, Infinity, Infinity]
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
    for (const x of [0, L])
      for (const y of [0, W])
        for (const z of [0, T]) {
          const q = this.fromStock([x, y, z])
          for (let i = 0; i < 3; i++) {
            min[i] = Math.min(min[i]!, q[i]!)
            max[i] = Math.max(max[i]!, q[i]!)
          }
        }
    const r = (v: number) => Math.round(v * 1e9) / 1e9 || 0
    return { min: [r(min[0]), r(min[1]), r(min[2])], max: [r(max[0]), r(max[1]), r(max[2])] }
  }

  /**
   * Sweeps one executed segment and records its findings. `wco` turns its end into work
   * coordinates; `lineOf` estimates the program line a run's segment belongs to (called only for
   * a finding of a program's motion).
   */
  segment(seg: MotionSegment, wco: Vec3, lineOf?: () => number | undefined): void {
    const n = this.installed
    const profile = n === undefined ? undefined : this.profiles.get(n)
    // DF227 SM5: a probe's overtravel past its contact is absorbed, not cut (else the slow
    // re-probe would read the seek's dent), and so is the way back out along it
    if (seg.overtravel === true) {
      this.dent = { contact: this.dent?.contact ?? seg.from, end: seg.to }
      return
    }
    const from = this.outOfDent(seg)
    if (n === undefined || profile === undefined || from === undefined) return
    const off = seg.tipOffset
    const a = this.toStock([from[0] + off[0], from[1] + off[1], from[2] + off[2]])
    const b = this.toStock([seg.to[0] + off[0], seg.to[1] + off[1], seg.to[2] + off[2]])
    // a probe touches by design: no spindle-off finding for its overtravel
    const spindleOff = !seg.spindleOn && seg.kind !== 'probe'
    const mark = (seg.rapid ? MARK_RAPID : 0) | (spindleOff ? MARK_SPINDLE_OFF : 0)
    const r = this.map.sweep(a, b, this.fromBelow, profile, n, mark)
    // [kind, depth, the material level entered (removal findings)]
    const found: [FindingKind, number, number | undefined][] = []
    if (r.depth >= FINDING_DEPTH) {
      const entry = r.tipLow + r.depth
      if (seg.rapid) found.push(['rapidInMaterial', r.depth, entry])
      if (spindleOff) found.push(['spindleOff', r.depth, entry])
    }
    // the point's length: the surface's height at the full radius
    if (r.pastFar > THROUGH_ALLOWANCE + profile.surface(profile.radius))
      found.push(['throughBottom', r.pastFar, undefined])
    if (seg.kind === 'feed' && !r.overlap) {
      // below the up face (from below: above the bottom face, z > 0) beside the stock
      const below = this.fromBelow
        ? Math.max(a[2], b[2])
        : this.setup.stock.thickness - Math.min(a[2], b[2])
      if (below > FINDING_DEPTH) found.push(['outsideStock', below, undefined])
    }
    const before = this.open
    this.open = new Map()
    if (found.length === 0) return
    const program = seg.kind === 'feed' || seg.kind === 'rapid'
    const line = program ? lineOf?.() : undefined
    const at: Vec3 = [r3(seg.to[0] - wco[0]), r3(seg.to[1] - wco[1]), r3(seg.to[2] - wco[2])]
    for (const [kind, own, entry] of found) {
      const prev = before.get(kind)
      if (prev !== undefined && prev.motion === seg.kind && prev.line === line) {
        const depth = Math.max(own, prev.entry === undefined ? 0 : prev.entry - r.tipLow)
        if (depth > prev.finding.depth) {
          prev.finding.depth = r3(depth)
          prev.finding.at = at
        }
        this.open.set(kind, prev)
        continue
      }
      const finding = {
        kind,
        motion: seg.kind,
        ...(line === undefined ? {} : { line }),
        at,
        tool: n,
        depth: r3(own),
      }
      this.total++
      if (this.listed.length < FINDINGS_LISTED) this.listed.push(finding)
      this.open.set(kind, { finding, motion: seg.kind, line, entry })
    }
  }

  /**
   * DF227 SM5: where `seg` starts cutting after a probe's overtravel: a move from the overtravel's
   * end back through the contact cuts from the contact on (undefined: it never leaves the dent);
   * any other move cuts all of it.
   */
  private outOfDent(seg: MotionSegment): Vec3 | undefined {
    const d = this.dent
    this.dent = undefined
    const a = seg.from
    if (d === undefined || Math.hypot(a[0] - d.end[0], a[1] - d.end[1], a[2] - d.end[2]) > 1e-9)
      return a
    const b = seg.to
    const u: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    const w: Vec3 = [d.contact[0] - a[0], d.contact[1] - a[1], d.contact[2] - a[2]]
    const l2 = u[0] * u[0] + u[1] * u[1] + u[2] * u[2]
    if (l2 <= 0) return undefined
    const t = (u[0] * w[0] + u[1] * w[1] + u[2] * w[2]) / l2
    const off = Math.hypot(w[0] - t * u[0], w[1] - t * u[1], w[2] - t * u[2])
    // not back along the probe's line: it drags the tool through the material
    if (t <= 0 || off > 1e-6) return a
    if (t >= 1) {
      // still inside the dent: the rest of the way out comes next
      this.dent = { contact: d.contact, end: b }
      return undefined
    }
    return [a[0] + t * u[0], a[1] + t * u[1], a[2] + t * u[2]]
  }

  /** Raw stock again, findings cleared; the pose and the tool in the spindle stay. */
  reset(): void {
    this.grid.reset()
    this.dent = undefined
    this.clearFindings()
  }

  private clearFindings(): void {
    this.listed.length = 0
    this.total = 0
    this.open.clear()
  }

  summary(): SimulationSummary {
    const more = this.total - this.listed.length
    return {
      cell: this.grid.cell,
      removedVolume: r3(this.map.removedVolume),
      ...(this.installed === undefined ? {} : { tool: this.installed }),
      findings: this.listed.map((f) => ({ ...f, at: [f.at[0], f.at[1], f.at[2]] })),
      ...(more > 0 ? { more } : {}),
      revision: this.map.revision,
    }
  }
}
