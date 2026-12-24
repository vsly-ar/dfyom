/**
 * The simulated stock (hardening DF227 SM3): the column map laid on the virtual bed at a pose, cut
 * by the virtual machine's executed motion (the SM2 motion tap) through the tool in the virtual
 * spindle, with the findings a real cut would have shown. Lives in the machine host beside the
 * emulator. Doc: docs/modes/run-simulation.md#model, #findings, #implementation-sm3
 * SM6: a setup change lays the same cut stock for the next setup (`lay`, `turnOver`),
 * docs/modes/run-simulation.md#implementation-sm6
 * SM8: practice errors (a seeded misplacement and twist per lay, a length per tool), "Lay stock at
 * work zero" and the start state (`setStart`), docs/modes/run-simulation.md#implementation-sm8
 * STQ10: a tilted setup is laid live (`layTilted`): the cut stock goes into the stock model's
 * truth on its fixture (`PosedStockRun`) until the next setup change carries it back into the
 * column map, docs/architecture/stock-model.md#tilted-playback-and-run-live-stq10
 *
 * Pure and headless: the host hands it segments and the executing line; it never stops the run.
 */
import { z } from 'zod'
import {
  CLEARANCE_TOL,
  HOLDER_STOCK_MARGIN,
  lowestPart,
  pathHit,
  type ClearanceHit,
  type ClearancePart,
  type ClearanceSegment,
} from '../../stock/clearance'
import { ToolpathToolSchema } from '../../toolpath/schemas'
import { SIM_ZERO_ON, type SimZeroOn } from './tiles'
import { cutGridSize, SIMULATE_CELL_MIN, SIMULATE_CELLS_MAX } from '../../toolpath/simulate'
import { toolProfile, type ToolProfile } from '../../toolpath/tool-profile'
import type { ToolpathTool, Vec3 } from '../../toolpath/model'
import { resolveSetupFrame } from '../../toolpath/setup-frame'
import { dexelMesh } from '../../stock/dexel-mesh'
import type { InProcessStockMesh } from '../../stock/mesh'
import type { TriDexel } from '../../stock/tri-dexel'
import { PosedStockRun } from './posed-run'
import { columnsToTruth, truthToColumns } from './posed-columns'
import { poseFromStock, poseMatrix, poseToStock, posedBox, type StockPose } from './stock-pose'
import {
  MOTION_KINDS,
  spindleTurns,
  type MotionKind,
  type MotionSegment,
} from '../grbl/emulator/motion-tap'
import { seededRandom, type ProbeSurface } from '../grbl/emulator/probe-scene'
import {
  ColumnMap,
  type SimStart,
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
/**
 * DF227 SM8: the practice errors' sizes (SMQ5, docs/modes/run-simulation.md#implementation-sm8):
 * each lay misplaces the stock by `shift` mm per axis (either sign) and twists it by up to
 * `twist`° about its centre; every tool but the plan's first reaches `toolLength` mm further down
 * or less far (either sign) than the first one.
 */
export const PRACTICE_ERRORS = { shift: [1, 3], twist: 0.5, toolLength: [2, 10] } as const

/** DF227 SM8: practice errors on, from this seed (the same seed lays the same errors). */
export const SimPracticeSchema = z.object({ seed: z.number().int().min(0).max(0xffffffff) })
export type SimPractice = z.output<typeof SimPracticeSchema>

/** Findings listed in the summary; the rest are counted in `more`. */
export const FINDINGS_LISTED = 20

export const FINDING_KINDS = [
  'rapidInMaterial',
  'spindleOff',
  'outsideStock',
  'throughBottom',
  // SM-9: the collet nut, spindle body or a wider shank in material
  'holder',
] as const
export type FindingKind = (typeof FINDING_KINDS)[number]

const Num = z.number().refine(Number.isFinite, 'must be finite')
const Pos = z.number().positive().max(10_000)
const Vec3Schema = z.tuple([Num, Num, Num]).readonly()
const PARTS = ['shank', 'nut', 'body'] as const satisfies readonly ClearancePart[]
const ClearanceSegmentSchema = z.object({
  part: z.enum(PARTS),
  radius: Pos,
  zFrom: z.number().min(0).max(10_000),
  zTo: z.number().min(0).max(10_000).exactOptional(),
})

/**
 * DF227 SM6: how the virtual operator lays the stock for one setup (main builds it from the plan,
 * `simulationLayoutOf`): its orientation, where, the setup's tools and its work zero. The first
 * setup's is part of `SimulationSetup`; a setup change lays the next one (`StockSimulation.lay`)
 * on the same cut stock (docs/modes/run-simulation.md#setup-changes-carry-the-stock).
 */
export const SimulationLayoutSchema = z.object({
  /** The plan setup laid; a setup laid already is not laid again. */
  setupId: z.string().max(200).exactOptional(),
  /** The setup laid: top (`+z`) or bottom (`-z`) up; side setups wait for tri-dexel (SMQ2). */
  direction: z.enum(['+z', '-z']),
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  /**
   * The pose: where the setup frame's origin (the up face's front-left corner, as `setupFrame`
   * turns it, on the up face) lies in the physical machine frame (MPos, mm). At a setup change
   * its X/Y count only when `placed` (else the stock turns in place or is pushed); its Z always.
   */
  corner: Vec3Schema,
  /** DF227 SM6: X/Y come from the setup's stock placement (DF198). */
  placed: z.literal(true).exactOptional(),
  /**
   * DF227 SM6: a tile setup (DF184): the next tile of the same `group` (an unplaced one) is the
   * stock pushed by `step` per tile towards −`axis`, not turned.
   */
  tile: z
    .object({
      group: z.string().max(400),
      index: z.number().int().min(0).max(1000),
      axis: z.enum(['x', 'y']),
      step: Pos,
    })
    .exactOptional(),
  /** The program's tools by `T` number (a plan setup numbers them 1, 2, … in order of use). */
  tools: z
    .array(
      z.object({
        n: z.number().int().min(1).max(255),
        tool: ToolpathToolSchema,
        /**
         * SM-9: the parts above the flutes the stock must not touch (`stockEnvelope`: a wider
         * shank, the collet nut, the spindle body), at the tool's stickout; absent: none known.
         */
        envelope: z.array(ClearanceSegmentSchema).max(3).exactOptional(),
      }),
    )
    .max(255),
  /** The `T` in the spindle at the start (the setup's first tool); absent: none known. */
  spindle: z.number().int().min(1).max(255).exactOptional(),
  /**
   * DF227 SM4b: the setup's work zero on the laid stock (MPos, mm): `corner` plus the setup's
   * zero, as `prepareWorkZero` gives it; "Zero at …" (DF915: named by `zeroOn`) sets G54 there.
   * Absent: unknown.
   */
  workZero: Vec3Schema.exactOptional(),
  /** DF915: what `workZero` is on (`SimZeroOn`), so the action setting it names it. */
  zeroOn: z.enum(SIM_ZERO_ON).exactOptional(),
})
export type SimulationLayout = z.output<typeof SimulationLayoutSchema>

const UnitSchema = z
  .tuple([Num, Num, Num])
  .readonly()
  .refine((v) => Math.abs(Math.hypot(...v) - 1) < 1e-6, 'a unit vector')
const FrameSchema = z.object({
  origin: Vec3Schema,
  u: UnitSchema,
  v: UnitSchema,
  n: UnitSchema,
})

/**
 * STQ10: how the virtual operator lays a tilted setup's stock on its fixture (main builds it from
 * the plan, `tiltedLayoutOf` over `tiltedRunOf`): the pose as its two factors (the flat lay and the
 * fixture's turn about the hinge edge), the work zero (G54 MPos) where the setup frame's origin
 * lies, the setup's tools, the fixture's height under the stock and the truth's cell (the display
 * cell: the view draws the truth's surface). The cut stock is carried onto it as it is.
 */
export const TiltedLayoutSchema = z.object({
  setupId: z.string().max(200).exactOptional(),
  pose: z.object({
    lay: FrameSchema,
    fixture: z
      .object({ axis: UnitSchema, angle: z.number().min(-Math.PI).max(Math.PI), pivot: Vec3Schema })
      .exactOptional(),
  }),
  workZero: Vec3Schema,
  /** DF915: what `workZero` is on. */
  zeroOn: z.enum(SIM_ZERO_ON).exactOptional(),
  tools: SimulationLayoutSchema.shape.tools,
  spindle: z.number().int().min(1).max(255).exactOptional(),
  fixtureHeight: z.number().min(0).max(10_000).exactOptional(),
  /** mm: the truth's cell (`inProcessCell`). */
  cell: z.number().min(SIMULATE_CELL_MIN).max(100),
})
export type TiltedLayout = z.output<typeof TiltedLayoutSchema>

/**
 * What the host needs to simulate the stock (main builds it from the plan,
 * `simulationSetupOf`): the stock, the first setup's layout, the cell and its preset.
 */
export const SimulationSetupSchema = SimulationLayoutSchema.extend({
  stock: z.object({ length: Pos, width: Pos, thickness: Pos }),
  /** mm (`simulationCell`). */
  cell: z.number().min(SIMULATE_CELL_MIN).max(100),
  /**
   * DF227 SM4b: the quality preset `cell` came from (the app's remembered one, laid by the
   * client); absent: Balanced.
   */
  preset: z.enum(Object.keys(SIM_PRESETS) as [SimPreset, ...SimPreset[]]).exactOptional(),
  /** DF227 SM7: the plan simulated (its part is the design the stock is compared with). */
  planId: z.string().max(200).exactOptional(),
  /** DF227 SM8: practice errors (the setting "Practice errors"); absent: an exact operator. */
  practice: SimPracticeSchema.exactOptional(),
}).refine((s) => {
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
  /** SM-9 (`holder`): the part in material. */
  part: z.enum(PARTS).exactOptional(),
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
  /** STQ10: a tilted setup is laid: the stock stands on its fixture, `cell` is the truth's. */
  tilted: z.literal(true).exactOptional(),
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

/** DF227 SM6: the operator's turn when the plan can't say (a side setup): about which machine axis. */
export const SIM_TURNS = ['leftRight', 'frontBack'] as const
export type SimTurn = (typeof SIM_TURNS)[number]

/** The tool in the virtual spindle: its `T` in the laid setup's table (absent: not in it). */
interface Installed {
  readonly n: number | undefined
  readonly key: string
  readonly profile: ToolProfile
  /** SM-9: the parts above the flutes checked against the stock (empty: none known). */
  readonly envelope: readonly ClearanceSegment[]
  /** The plan-wide index the column map's `tool` byte records (1, 2, … by first use). */
  readonly mark: number
}

const toolKey = (tool: ToolpathTool): string => tool.id

/** DF227 SM8: one lay's misplacement: turned by `theta` (rad) about `centre`, then moved by `d`. */
interface Misplacement {
  readonly d: readonly [number, number]
  readonly theta: number
  readonly centre: readonly [number, number]
}

/** A seeded draw in ±[lo, hi]. */
function signed(r: () => number, [lo, hi]: readonly [number, number]): number {
  const sign = r() < 0.5 ? -1 : 1
  return sign * (lo + r() * (hi - lo))
}

export class StockSimulation implements ProbeSurface {
  private grid: ColumnMap
  /** The quality preset the cell came from (SM4: the Simulation tab's select; the setup's is Balanced). */
  private quality: SimPreset = 'balanced'
  /** The laid setup (SM6: the next one after a setup change); `stock`, `cell`, `preset` stay. */
  private laid: SimulationSetup
  /** The laid setup's tools by `T` number. */
  private table = new Map<
    number,
    {
      readonly key: string
      readonly profile: ToolProfile
      readonly envelope: readonly ClearanceSegment[]
    }
  >()
  /** DF227 SM6: the tools' plan-wide indexes for the map's `tool` byte, so setups don't mix them. */
  private readonly marks = new Map<string, number>()
  private installed: Installed | undefined
  /**
   * Physical machine frame → stock frame: `stock[i] = o[i] + Σ m[i][j]·(p[j] − corner[j])` as
   * the setup lays it (`laid.corner`); `em`, `ec` the same with the practice error (`err`) on top.
   * This is the pose's **lay** only (`stockPose`): a fixture's turn (a tilted setup, later a
   * rotary's A) stays a factor of its own (`StockPose.fixture`, SM-10d), never multiplied into
   * `m`; the column map takes none (a tilted setup is refused as a side setup, STQ10).
   */
  private o: Vec3 = [0, 0, 0]
  private m: readonly Vec3[] = []
  private em: readonly Vec3[] = []
  private ec: Vec3 = [0, 0, 0]
  /** DF227 SM8: the practice errors' seed (absent: off), the lays drawn so far, this lay's error. */
  private seed: number | undefined
  private lays = 0
  private err: Misplacement | undefined
  /** DF227 SM8: the start state Reset stock lays (absent: raw). */
  private start: SimStart | undefined
  private readonly listed: SimulationFinding[] = []
  private total = 0
  /** The findings the previous segment made, by kind: the next one's of the same run merge in. */
  private open = new Map<FindingKind, OpenFinding>()
  /**
   * DF227 SM5: the last probe's contact and where its overtravel ended (reported MPos): the move
   * back out along it is not cut either.
   */
  private dent: { readonly contact: Vec3; end: Vec3 } | undefined

  /**
   * STQ10: a tilted setup laid live: the cut stock is the truth on its fixture, cut by the motion
   * (the column map waits under it until the next setup change carries the truth back).
   */
  private posed: { readonly run: PosedStockRun; readonly layout: TiltedLayout } | undefined
  /** STQ10: the posed run's findings already listed. */
  private posedSeen = 0
  /** STQ10: mm³ the posed runs before this one removed (since the last reset). */
  private posedBefore = 0

  /** DF227 SM7: the plan simulated (absent: none known). */
  readonly planId: string | undefined

  constructor(setup: SimulationSetup) {
    this.planId = setup.planId
    this.laid = setup
    this.quality = setup.preset ?? 'balanced'
    this.grid = new ColumnMap(setup.stock, setup.cell)
    this.seed = setup.practice?.seed
    this.orient(setup.direction, setup.rotation)
    this.draw()
    this.place()
    this.useTools(setup.tools)
    this.installed = setup.spindle === undefined ? undefined : this.fromTable(setup.spindle)
  }

  /** The setup laid now (SM6: a setup change lays the next one). */
  get setup(): SimulationSetup {
    return this.laid
  }

  /** The tool sweeps from below in the stock frame (the bottom up: physical +Z is stock −Z). */
  get fromBelow(): boolean {
    return this.posed === undefined && this.m[2]![2]! < 0
  }

  /** STQ10: a tilted setup is laid (the stock lies on its fixture; `mesh` draws it). */
  get tilted(): boolean {
    return this.posed !== undefined
  }

  /** STQ10: the posed truth's surface (part frame: the stock top at z = 0); undefined: not tilted. */
  mesh(): InProcessStockMesh | undefined {
    const p = this.posed
    return p === undefined ? undefined : dexelMesh(p.run.truth())
  }

  /** STQ10: the fixture's height under the tilted stock (mm); undefined: not tilted or unknown. */
  get fixtureHeight(): number | undefined {
    return this.posed?.layout.fixtureHeight
  }

  /** STQ10: mm³ removed by tilted setups since the last reset (seen along machine Z). */
  private get posedRemoved(): number {
    return this.posedBefore + (this.posed?.run.removedVolume ?? 0)
  }

  /**
   * The pose's rotation from a setup's orientation (its resolved frame, SM-10r: the WCS at the
   * default zero, in the stock frame); the corner is the laid one's.
   */
  private orient(direction: SimulationLayout['direction'], rotation: SimulationLayout['rotation']) {
    const f = resolveSetupFrame({ direction, rotation }, this.laid.stock).wcs
    this.o = [f.origin[0], f.origin[1], f.origin[2]]
    this.m = [0, 1, 2].map((i): Vec3 => [f.u[i]!, f.v[i]!, f.n[i]!])
  }

  /** The nominal pose's physical point of a stock-frame point (`m` orthonormal). */
  private nominal(s: Vec3): Vec3 {
    const { o, m } = this
    const c = this.laid.corner
    const at = (i: number) =>
      m[0]![i]! * (s[0] - o[0]) + m[1]![i]! * (s[1] - o[1]) + m[2]![i]! * (s[2] - o[2]) + c[i]!
    return [at(0), at(1), at(2)]
  }

  /** DF227 SM8: a physical point laid nominally, where the practice error puts it. */
  private misplace(p: Vec3): Vec3 {
    const e = this.err
    if (e === undefined) return p
    const cs = Math.cos(e.theta)
    const sn = Math.sin(e.theta)
    const x = p[0] - e.centre[0]
    const y = p[1] - e.centre[1]
    return [e.centre[0] + cs * x - sn * y + e.d[0], e.centre[1] + sn * x + cs * y + e.d[1], p[2]]
  }

  /** DF227 SM8: the next lay's error from the seed (none with practice errors off). */
  private draw(): void {
    if (this.seed === undefined) {
      this.err = undefined
      return
    }
    this.lays++
    const r = seededRandom((this.seed ^ Math.imul(this.lays, 0x9e3779b1)) >>> 0)
    const d: [number, number] = [signed(r, PRACTICE_ERRORS.shift), signed(r, PRACTICE_ERRORS.shift)]
    const theta = (r() * 2 - 1) * PRACTICE_ERRORS.twist * (Math.PI / 180)
    const { length: L, width: W, thickness: T } = this.laid.stock
    const centre = this.nominal([L / 2, W / 2, T / 2])
    this.err = { d, theta, centre: [centre[0], centre[1]] }
  }

  /** The effective pose: the nominal one (`m`, `laid.corner`) with the practice error on top. */
  private place(): void {
    const e = this.err
    if (e === undefined) {
      this.em = this.m
      this.ec = this.laid.corner
      return
    }
    // em = m · Rᵀ, R the turn about Z by theta: the same stock point lies at misplace(p)
    const cs = Math.cos(e.theta)
    const sn = Math.sin(e.theta)
    this.em = this.m.map((row): Vec3 => [
      row[0]! * cs - row[1]! * sn,
      row[0]! * sn + row[1]! * cs,
      row[2]!,
    ])
    this.ec = this.misplace(this.laid.corner)
  }

  private useTools(tools: SimulationLayout['tools']): void {
    this.table = new Map()
    for (const { n, tool, envelope } of tools) {
      const key = toolKey(tool)
      this.table.set(n, { key, profile: toolProfile(tool), envelope: envelope ?? [] })
      if (!this.marks.has(key)) this.marks.set(key, Math.min(255, this.marks.size + 1))
    }
  }

  private fromTable(n: number): Installed | undefined {
    const t = this.table.get(n)
    return t === undefined ? undefined : { n, ...t, mark: this.marks.get(t.key)! }
  }

  /**
   * DF227 SM7: the tool ids by the map's plan-wide `tool` byte (index 0 is byte 1), so the Tool
   * colours and the compare name each index's tool.
   */
  toolMarks(): string[] {
    const out: string[] = []
    for (const [key, mark] of this.marks) if (out[mark - 1] === undefined) out[mark - 1] = key
    return out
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
    // SM8: the start state belongs to the old grid
    this.start = undefined
    this.clearFindings()
    // STQ10: a tilted stock is raw again on its fixture
    this.relayPosed()
  }

  /**
   * STQ10: the virtual operator lays a tilted setup's stock on its fixture
   * (docs/architecture/stock-model.md#tilted-playback-and-run-live-stq10): the cut stock so far
   * (the column map, or the truth of a tilted setup before) becomes the truth the motion cuts in
   * the fixture's pose; the work zero and the tools are the setup's; the physical tool stays in the
   * spindle. Practice errors do not move a tilted stock. False when `layout.setupId` is laid already.
   */
  layTilted(layout: TiltedLayout): boolean {
    if (layout.setupId !== undefined && layout.setupId === this.laid.setupId) return false
    const start = this.posed?.run.truth() ?? columnsToTruth(this.grid, layout.cell)
    const { setupId: _id, workZero: _zero, zeroOn: _on, spindle: _spindle, ...rest } = this.laid
    this.laid = {
      ...rest,
      ...(layout.setupId === undefined ? {} : { setupId: layout.setupId }),
      workZero: layout.workZero,
      ...(layout.zeroOn === undefined ? {} : { zeroOn: layout.zeroOn }),
      tools: layout.tools,
      ...(layout.spindle === undefined ? {} : { spindle: layout.spindle }),
    }
    this.useTools(layout.tools)
    const kept = this.installed
    if (kept === undefined)
      this.installed = layout.spindle === undefined ? undefined : this.fromTable(layout.spindle)
    else {
      const n = [...this.table].find(([, t]) => t.key === kept.key)?.[0]
      this.installed = { ...kept, n }
    }
    this.err = undefined
    this.place()
    this.posePosed(layout, start)
    this.open.clear()
    this.dent = undefined
    this.grid.revision++
    return true
  }

  /** STQ10: a posed run of `layout` from `start` (the spindle's tool installed). */
  private posePosed(layout: TiltedLayout, start: TriDexel): void {
    this.posedBefore += this.posed?.run.removedVolume ?? 0
    const made = PosedStockRun.create({
      stock: this.laid.stock,
      cell: layout.cell,
      pose: layout.pose,
      ref: layout.workZero,
      tools: layout.tools,
      spindle: this.installed?.n,
      start,
      ...(layout.fixtureHeight === undefined ? {} : { fixtureHeight: layout.fixtureHeight }),
    })
    // the plan's pose is rigid (`tiltedPose`); a frame that is not stays on the column map
    this.posed = made.isOk() ? { run: made.unwrap(), layout } : undefined
    this.posedSeen = 0
  }

  /** STQ10: the tilted stock laid again from the column map (reset, re-gridded): raw or as cut. */
  private relayPosed(): void {
    const p = this.posed
    if (p === undefined) return
    this.posed = undefined
    this.posedBefore = 0
    this.posePosed(p.layout, columnsToTruth(this.grid, p.layout.cell))
  }

  /** STQ10: a tilted stock taken off its fixture: its cut carried back into the column map. */
  private unposeTilted(): void {
    const p = this.posed
    if (p === undefined) return
    truthToColumns(p.run.truth(), this.grid)
    this.posedBefore += p.run.removedVolume
    this.posed = undefined
    this.posedSeen = 0
  }

  /**
   * DF227 SM6: the virtual operator takes the stock off and lays it for another setup
   * (docs/modes/run-simulation.md#setup-changes-carry-the-stock): turned to its orientation; at
   * its placement when `placed`, pushed by the tile steps from the previous tile of its group,
   * else turned in place (the footprint's centre kept); Z from its corner. The cut stays, and so
   * do the findings and the physical tool in the spindle (its `T` from the new table, when it has
   * it). False when `layout.setupId` is laid already (nothing changes).
   */
  lay(layout: SimulationLayout): boolean {
    const prev = this.laid
    if (layout.setupId !== undefined && layout.setupId === prev.setupId) return false
    // STQ10: off the fixture, the tilted cut carried into the columns; turned in place from where
    // the posed stock stood
    const before = this.box()
    this.unposeTilted()
    const pushed =
      layout.placed !== true &&
      layout.tile !== undefined &&
      prev.tile?.group === layout.tile.group &&
      prev.direction === layout.direction &&
      prev.rotation === layout.rotation
    this.laid = {
      stock: prev.stock,
      cell: prev.cell,
      ...(prev.preset === undefined ? {} : { preset: prev.preset }),
      ...layout,
    }
    this.orient(layout.direction, layout.rotation)
    // SM8: the nominal pose first; this lay's practice error comes on top at the end
    this.err = undefined
    this.place()
    let dx = 0
    let dy = 0
    if (pushed) {
      // the push moves the stock back by a step per tile (tiling.md#run-t5)
      const along = -(layout.tile!.index - prev.tile!.index) * layout.tile!.step
      const i = layout.tile!.axis === 'x' ? 0 : 1
      const target = prev.corner[i]! + along
      if (i === 0) dx = target - layout.corner[0]
      else dy = target - layout.corner[1]
      const other = 1 - i
      if (other === 0) dx = prev.corner[0] - layout.corner[0]
      else dy = prev.corner[1] - layout.corner[1]
    } else if (layout.placed !== true) {
      // turned in place: the footprint's centre where it was
      const after = this.box()
      dx = (before.min[0] + before.max[0] - after.min[0] - after.max[0]) / 2
      dy = (before.min[1] + before.max[1] - after.min[1] - after.max[1]) / 2
    }
    const shift = (p: Vec3): Vec3 => [p[0] + dx, p[1] + dy, p[2]]
    this.laid = {
      ...this.laid,
      corner: shift(layout.corner),
      ...(layout.workZero === undefined ? {} : { workZero: shift(layout.workZero) }),
    }
    this.useTools(layout.tools)
    // the physical tool stays in the spindle; with none, the setup's first goes in
    const kept = this.installed
    if (kept === undefined)
      this.installed = layout.spindle === undefined ? undefined : this.fromTable(layout.spindle)
    else {
      const n = [...this.table].find(([, t]) => t.key === kept.key)?.[0]
      this.installed = { ...kept, n }
    }
    this.draw()
    this.place()
    this.open.clear()
    this.dent = undefined
    this.grid.revision++
    return true
  }

  /**
   * DF227 SM6: the operator turned the stock over by hand (the plan can't say: a side setup): 180°
   * about the machine's Y axis (`leftRight`) or X axis (`frontBack`) through the stock's centre,
   * so it lies on the bed as before. The work zero on it is unknown then, and the next setup's lay
   * applies whatever setup was laid.
   */
  turnOver(turn: SimTurn): void {
    this.unposeTilted()
    const r: Vec3 = turn === 'leftRight' ? [-1, 1, -1] : [1, -1, -1]
    const { length: L, width: W, thickness: T } = this.laid.stock
    const centre = this.nominal([L / 2, W / 2, T / 2])
    // M' = M·R, c' = C + R(c − C): the same stock point lies at C + R(p − C)
    this.m = this.m.map((row): Vec3 => [row[0]! * r[0], row[1]! * r[1], row[2]! * r[2]])
    const c = this.laid.corner
    const corner: Vec3 = [0, 1, 2].map(
      (i) => centre[i]! + r[i]! * (c[i]! - centre[i]!) || 0,
    ) as unknown as Vec3
    const { setupId: _id, workZero: _zero, zeroOn: _on, ...rest } = this.laid
    this.laid = { ...rest, corner }
    this.place()
    this.open.clear()
    this.dent = undefined
    this.grid.revision++
  }

  /**
   * SM-10d: the pose as its factors (`StockPose`): the lay (`m`, the corner and the practice
   * error) as a frame from the machine into the stock frame, no fixture turn.
   */
  stockPose(): StockPose {
    if (this.posed !== undefined) return this.posed.layout.pose
    const { o, em: m, ec: c } = this
    const col = (j: number): Vec3 => [m[0]![j]!, m[1]![j]!, m[2]![j]!]
    const at = (i: number) => o[i]! - (m[i]![0] * c[0] + m[i]![1] * c[1] + m[i]![2] * c[2])
    return { lay: { origin: [at(0), at(1), at(2)], u: col(0), v: col(1), n: col(2) } }
  }

  /**
   * DF227 SM4: the pose as a 3 × 4 matrix row by row, stock frame → physical machine frame
   * (`p = R · s + t`; the inverse of `toStock`), for the view.
   */
  pose(): number[] {
    if (this.posed !== undefined) return poseMatrix(this.posed.layout.pose)
    const { o, em: m, ec: c } = this
    // toStock: s = o + M (p − c), M orthonormal → p = Mᵀ s + (c − Mᵀ o)
    const out: number[] = []
    for (let i = 0; i < 3; i++) {
      const r: [number, number, number] = [m[0]![i]!, m[1]![i]!, m[2]![i]!]
      const t = c[i]! - (r[0] * o[0] + r[1] * o[1] + r[2] * o[2])
      out.push(r[0] || 0, r[1] || 0, r[2] || 0, t || 0)
    }
    return out
  }

  /**
   * The tool in the virtual spindle (`T` number of the laid setup); undefined: none known (nothing
   * cuts), or after a setup change a tool the new setup doesn't list (it still cuts).
   */
  get spindleTool(): number | undefined {
    return this.installed?.n
  }

  /**
   * The virtual operator installs tool `n` (a tool change's Continue): true when the program's
   * tools have it; otherwise the spindle keeps its tool (which tool went in is asked in the UI).
   */
  install(n: number): boolean {
    const t = this.fromTable(n)
    if (t === undefined) return false
    this.installed = t
    this.open.clear()
    this.dent = undefined
    return true
  }

  /** The tool is taken out (the stop before the laser, DF234 LZ4): nothing cuts until the next `install`. */
  takeOut(): void {
    this.installed = undefined
    this.open.clear()
    this.dent = undefined
  }

  /** A physical machine position (MPos + tip offset) in the stock frame. */
  toStock(p: Vec3): Vec3 {
    if (this.posed !== undefined) return poseToStock(this.posed.layout.pose, p)
    const { o, em: m, ec: c } = this
    const x = p[0] - c[0]
    const y = p[1] - c[1]
    const z = p[2] - c[2]
    const at = (i: number) => o[i]! + m[i]![0] * x + m[i]![1] * y + m[i]![2] * z
    return [at(0), at(1), at(2)]
  }

  /** A stock-frame point in the physical machine frame (`toStock`'s inverse). */
  fromStock(s: Vec3): Vec3 {
    if (this.posed !== undefined) return poseFromStock(this.posed.layout.pose, s)
    const p = this.pose()
    const at = (i: number) =>
      p[4 * i]! * s[0] + p[4 * i + 1]! * s[1] + p[4 * i + 2]! * s[2] + p[4 * i + 3]!
    return [at(0), at(1), at(2)]
  }

  /** DF227 SM5: the shape of the tool in the virtual spindle; undefined: none known. */
  get spindleProfile(): ToolProfile | undefined {
    return this.installed?.profile
  }

  /**
   * DF227 SM5 (`ProbeSurface`): whether a tool of `profile` with its tip at the physical point `p`
   * touches the stock as cut (docs/modes/run-simulation.md#implementation-sm5).
   */
  touches(profile: ToolProfile, p: Vec3): boolean {
    if (this.posed !== undefined) return this.posed.run.touches(profile, p)
    return this.map.touches(this.toStock(p), profile, this.fromBelow)
  }

  /**
   * DF227 SM5: the physical Z of the highest material under a disc of radius `r` about the
   * physical point `p` (where a touch plate laid under the tool rests); undefined when none lies
   * under it (beside the stock, over a through hole).
   */
  surfaceUnder(p: Vec3, r: number): number | undefined {
    if (this.posed !== undefined) return this.posed.run.surfaceUnder(p, r)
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
    // STQ10: a tilted stock stands on its fixture
    if (this.posed !== undefined) return this.posed.run.bed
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
    if (this.posed !== undefined) return posedBox(this.posed.layout.pose, this.setup.stock)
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
    if (this.posed !== undefined) return this.posedSegment(this.posed.run, seg, wco, lineOf)
    const tool = this.installed
    // findings name the laid setup's T (0: a tool it does not list, kept from the setup before)
    const n = tool === undefined ? undefined : (tool.n ?? 0)
    const profile = tool?.profile
    // DF227 SM5: a probe's overtravel past its contact is absorbed, not cut (else the slow
    // re-probe would read the seek's dent), and so is the way back out along it
    if (seg.overtravel === true) {
      this.dent = { contact: this.dent?.contact ?? seg.from, end: seg.to }
      return
    }
    const from = this.outOfDent(seg)
    if (tool === undefined || n === undefined || profile === undefined || from === undefined) return
    const off = seg.tipOffset
    const a = this.toStock([from[0] + off[0], from[1] + off[1], from[2] + off[2]])
    const b = this.toStock([seg.to[0] + off[0], seg.to[1] + off[1], seg.to[2] + off[2]])
    // a probe touches by design: no spindle-off finding for its overtravel
    const spindleOff = !spindleTurns(seg) && seg.kind !== 'probe'
    const mark = (seg.rapid ? MARK_RAPID : 0) | (spindleOff ? MARK_SPINDLE_OFF : 0)
    // SM-9: the nut, body and a wider shank against the stock before the segment cuts it
    const holder = this.holderHit(tool.envelope, a, b)
    const r = this.map.sweep(a, b, this.fromBelow, profile, tool.mark, mark)
    // [kind, depth, the material level entered (removal findings), the part]
    const found: [FindingKind, number, number | undefined, ClearancePart?][] = []
    if (holder !== undefined) found.push(['holder', holder.depth, undefined, holder.part])
    if (r.depth >= FINDING_DEPTH) {
      const entry = r.tipLow + r.depth
      if (seg.rapid) found.push(['rapidInMaterial', r.depth, entry])
      if (spindleOff) found.push(['spindleOff', r.depth, entry])
    }
    // the point's length: the surface's height at the full radius
    if (r.pastFar > THROUGH_ALLOWANCE + profile.surface(profile.radius))
      found.push(['throughBottom', r.pastFar, undefined])
    if (seg.kind === 'feed' && !r.overlap && this.expectedOver(from, seg.to, off, wco, profile)) {
      // below the up face (from below: above the bottom face, z > 0) beside the stock
      // (a brush: its ferrule, the bristles bend over the edge)
      const below =
        (this.fromBelow
          ? Math.max(a[2], b[2])
          : this.setup.stock.thickness - Math.min(a[2], b[2])) - profile.surface(0)
      if (below > FINDING_DEPTH) found.push(['outsideStock', below, undefined])
    }
    const before = this.open
    this.open = new Map()
    if (found.length === 0) return
    const program = seg.kind === 'feed' || seg.kind === 'rapid'
    const line = program ? lineOf?.() : undefined
    const at: Vec3 = [r3(seg.to[0] - wco[0]), r3(seg.to[1] - wco[1]), r3(seg.to[2] - wco[2])]
    for (const [kind, own, entry, part] of found) {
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
        ...(part === undefined ? {} : { part }),
      }
      this.total++
      if (this.listed.length < FINDINGS_LISTED) this.listed.push(finding)
      this.open.set(kind, { finding, motion: seg.kind, line, entry })
    }
  }

  /**
   * STQ10: one executed segment into the tilted truth; its new findings (`rapidInMaterial`,
   * `spindleOff`) listed as the column map's, in work coordinates. A probe's overtravel is not cut.
   */
  /**
   * `outsideStock`: whether the program expected the stock under a feed that runs beside it. With
   * a known work zero the program's own air moves beside the stock (a One way facing row's entry
   * and run-out, a side entry: DF1003, DF985) are no finding: the segment is moved by what G54 is
   * off from that zero (X/Y) and counts only when it then reaches the footprint, an air cut where
   * the material should be (docs/modes/run-simulation.md#findings). Unknown zero: every feed
   * beside the stock counts.
   */
  private expectedOver(
    from: Vec3,
    to: Vec3,
    off: Vec3,
    wco: Vec3,
    profile: { readonly radius: number },
  ): boolean {
    const zero = this.workZero
    if (zero === undefined) return true
    const dx = zero[0] - wco[0] + off[0]
    const dy = zero[1] - wco[1] + off[1]
    const a = this.toStock([from[0] + dx, from[1] + dy, from[2] + off[2]])
    const b = this.toStock([to[0] + dx, to[1] + dy, to[2] + off[2]])
    return this.map.reaches(a, b, profile.radius)
  }

  private posedSegment(
    run: PosedStockRun,
    seg: MotionSegment,
    wco: Vec3,
    lineOf: (() => number | undefined) | undefined,
  ): void {
    const before = run.removedVolume
    run.segment(seg)
    if (run.removedVolume > before) this.grid.revision++
    const all = run.findings
    const program = seg.kind === 'feed' || seg.kind === 'rapid'
    for (; this.posedSeen < all.length; this.posedSeen++) {
      const f = all[this.posedSeen]!
      const line = program ? lineOf?.() : undefined
      const at: Vec3 = [r3(f.at[0] - wco[0]), r3(f.at[1] - wco[1]), r3(f.at[2] - wco[2])]
      const finding = {
        kind: f.kind,
        motion: f.motion,
        ...(line === undefined ? {} : { line }),
        at,
        tool: f.tool,
        depth: r3(f.depth),
      }
      this.total++
      if (this.listed.length < FINDINGS_LISTED) this.listed.push(finding)
    }
  }

  /**
   * SM-9: the worst part of `envelope` in the material before the segment a → b (tip, stock
   * frame), read in the sweep's own frame (from below: z′ = −z) on the column map's surface.
   */
  private holderHit(
    envelope: readonly ClearanceSegment[],
    a: Vec3,
    b: Vec3,
  ): ClearanceHit | undefined {
    if (envelope.length === 0) return undefined
    const below = this.fromBelow
    const face = below ? 0 : this.setup.stock.thickness
    const az = below ? -a[2] : a[2]
    const bz = below ? -b[2] : b[2]
    const low = Math.min(az, bz)
    if (low + lowestPart(envelope) >= face - CLEARANCE_TOL) return undefined
    return pathHit(
      {
        surface: this.map.surface(below),
        face,
        floor: face - this.setup.stock.thickness,
        margin: HOLDER_STOCK_MARGIN,
      },
      [a[0], a[1], b[0], b[1]],
      low,
      envelope,
    )
  }

  /** DF227 SM8: practice errors are on. */
  get practice(): boolean {
    return this.seed !== undefined
  }

  /**
   * DF227 SM8: practice errors on (from `seed`) or off: the operator lays the stock again where
   * the setup says, with a new error or exactly; the cut and the findings stay. The tool in the
   * spindle gets its length (`toolLength`) from the seed.
   */
  setPractice(seed: number | undefined): void {
    this.seed = seed
    this.draw()
    this.place()
    this.open.clear()
    this.dent = undefined
    this.grid.revision++
  }

  /**
   * DF227 SM8: how much further down (mm) the tool in the spindle reaches than the plan's first
   * tool (`setToolLength`); 0 without practice errors or for that first tool.
   */
  get toolLength(): number {
    const t = this.installed
    if (t === undefined || this.seed === undefined || t.mark <= 1) return 0
    const r = seededRandom((this.seed ^ Math.imul(t.mark, 0x85ebca6b)) >>> 0)
    return r3(signed(r, PRACTICE_ERRORS.toolLength))
  }

  /**
   * DF227 SM4b/SM8: the laid setup's work zero on the stock as it really lies (the practice error
   * moves it with the stock), MPos; undefined: unknown.
   */
  get workZero(): Vec3 | undefined {
    const w = this.laid.workZero
    return w === undefined ? undefined : this.misplace(w)
  }

  /** DF915: what the laid setup's work zero is on; undefined with no known work zero. */
  get zeroOn(): SimZeroOn | undefined {
    return this.laid.workZero === undefined ? undefined : this.laid.zeroOn
  }

  /**
   * DF227 SM8: "Lay stock at work zero": the operator moves the stock, square and exact, so the
   * laid setup's work zero lies at `zero` (G54's origin, MPos) in X and Y; it stays on the bed.
   * The cut and the findings stay. False without a known work zero (a hand-turned stock).
   */
  layAtZero(zero: Vec3): boolean {
    const w = this.laid.workZero
    if (w === undefined) return false
    const p = this.posed
    if (p !== undefined) {
      // STQ10: the fixture with the stock moved in X and Y, the cut kept
      const add = (a: Vec3): Vec3 => [a[0] + zero[0] - w[0], a[1] + zero[1] - w[1], a[2]]
      const { lay, fixture } = p.layout.pose
      // the lay maps the machine into the stock frame: the stock moved, its origin moves with it
      const pose: StockPose = {
        lay: { ...lay, origin: add(lay.origin) },
        ...(fixture === undefined ? {} : { fixture: { ...fixture, pivot: add(fixture.pivot) } }),
      }
      const layout: TiltedLayout = {
        ...p.layout,
        pose: { lay: pose.lay, ...(pose.fixture === undefined ? {} : { fixture: pose.fixture }) },
        workZero: add(p.layout.workZero),
      }
      this.laid = { ...this.laid, workZero: layout.workZero }
      this.posePosed(layout, p.run.truth())
      this.open.clear()
      this.dent = undefined
      this.grid.revision++
      return true
    }
    const dx = zero[0] - w[0]
    const dy = zero[1] - w[1]
    const c = this.laid.corner
    this.laid = {
      ...this.laid,
      corner: [c[0] + dx, c[1] + dy, c[2]],
      workZero: [zero[0], zero[1], w[2]],
    }
    this.err = undefined
    this.place()
    this.open.clear()
    this.dent = undefined
    this.grid.revision++
    return true
  }

  /**
   * DF227 SM8: the start state Reset stock lays from now on (`start`: the stock as cut so far on
   * this grid; undefined: raw), laid at once. False when `start` is not this grid's size.
   */
  setStart(start: SimStart | undefined): boolean {
    const n = this.grid.nu * this.grid.nv
    if (start !== undefined && (start.top.length !== n || start.under.length !== n)) return false
    this.start = start
    this.reset()
    return true
  }

  /** DF227 SM8: Reset stock lays the stock as cut so far (not raw). */
  get asCut(): boolean {
    return this.start !== undefined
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

  /**
   * Raw stock again (SM8: or the start state), findings cleared; the pose and the tool in the
   * spindle stay.
   */
  reset(): void {
    this.grid.reset(this.start)
    this.dent = undefined
    this.clearFindings()
    this.relayPosed()
  }

  private clearFindings(): void {
    this.listed.length = 0
    this.total = 0
    this.open.clear()
  }

  summary(): SimulationSummary {
    const more = this.total - this.listed.length
    return {
      cell: this.posed?.layout.cell ?? this.grid.cell,
      removedVolume: r3(this.map.removedVolume + this.posedRemoved),
      ...(this.installed?.n === undefined ? {} : { tool: this.installed.n }),
      // STQ10: a tilted setup laid on its fixture
      ...(this.posed === undefined ? {} : { tilted: true as const }),
      findings: this.listed.map((f) => ({ ...f, at: [f.at[0], f.at[1], f.at[2]] })),
      ...(more > 0 ? { more } : {}),
      revision: this.map.revision,
    }
  }
}
