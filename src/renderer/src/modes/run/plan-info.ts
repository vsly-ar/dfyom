// What run mode reads from the replica's plans: runnable plans, a plan's setups, and one setup's
// machine copy and tools in machining order (pre-flight), its WCS on the part (run scene) and the
// stock's orientation on the machine (setup-change prompt), with the setup's work zero (DF78, N7).
// One program per setup (task E2). Pure.
// Doc: docs/modes/run-v0.1.md#run-job (decision 5), docs/modes/plan-v0.2.md#setup-change-in-run
import type { StockMaterial } from '../../../../core/library/stock'
import type { Direction } from '../../../../core/geometry/face'
import type { Placement, Vec2, Vec3 } from '../../../../core/geometry/model'
import type { SetupHeader } from '../../../../core/post/program'
import { planSetupHeader } from '../../../../core/plan/setup-header'
import { laserDrawn } from '../plan/model'
import { fixtureGlyph } from '../plan/plan-scene-fixture'
import {
  headerZero,
  setupAlignment,
  setupFrameRect,
  setupPartRect,
} from '../../../../core/plan/alignment'
import { drawnOperations, laseredPlanOperation } from '../../../../core/plan/passes/laser'
import {
  decoratedPlanOperation,
  machiningDTO,
  passPlanOperationId,
  ownerPlanOperation,
  machinedOperation,
} from '../../../../core/plan/passes/roughing'
import { isLaserMark } from '../../../../core/plan/aids'
import { cutPasses } from '../../../../core/plan/passes/cut-pass'
import { cutTest } from '../../../../core/plan/cut'
import { laserOnly, zeroToolOf } from '../../../../core/plan/laser-marks'
import { passVariant, planOpLabel } from '../../../../core/plan/labels'
import { programToolOrder, programToolRuns } from '../../../../core/plan/program-tools'
import { orderedPasses } from '../../../../core/plan/passes/persisted'
import { idlePasses, machiningSections, passName } from '../../../../core/plan/passes/sections'
import type { Toolpath } from '../../../../core/toolpath/model'
import { loadPlanDTO, type LoadedPlan } from '../../../../core/plan/plan'
import {
  HomingCornerSchema,
  PROBE_KINDS,
  type ProbeKind,
} from '../../../../core/library/machine.dto'
import { homingMaskOf } from '../../../../core/run/grbl/envelope'
import { bedFromDTO, bedHoles, type BedHole } from '../../../../core/library/bed'
import { BedDtoSchema } from '../../../../core/library/bed.dto'
import { Some } from '../../../../shared/result'
import { QuantityDtoSchema } from '../../../../core/quantity/quantity.dto'
import { Quantity } from '../../../../core/quantity/quantity'
import type { PassDTO, PlanDTO, PlanOperationDTO, SetupDTO } from '../../../../core/plan/plan.dto'
import { setupFrameOf } from '../../../../core/plan/setup-frame'
import { stockHeightLeft } from '../../../../core/plan/stock-left'
import { setupDirection, setupRotation } from '../../../../core/plan/setups'
import { setupWorkholding } from '../../../../core/plan/workholding/setup'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import { isRunPlan, runPlanHash } from '../../../../core/run/plan-hash'
import type { RunStatus } from '../../../../core/run/service'
import { holdsCopy, type ToolInSpindle } from '../../../../core/run/spindle-tool'
import type { PlanStock } from '../../../../core/run/xy-zero'
import {
  DEFAULT_WORK_AREA_MARGIN,
  WORK_AREA_AXES,
  type WorkAreaMarks,
} from '../../../../core/run/work-area'
import {
  setupFrame,
  setupOrientation,
  setupZeroCorner,
  type SetupOrientation,
} from '../../../../core/toolpath/wcs'

/** Plans that may run on the virtual machine: every status but `archived` (decision 5). */
export function runnablePlans(doc: ProjectDoc): PlanDTO[] {
  return Object.values(doc.plans).filter((p) => p.status !== 'archived')
}

const snapshotName = (plan: PlanDTO, id: string | undefined): string | undefined => {
  if (id === undefined) return undefined
  const s = plan.snapshots.find((x) => x.id === id)
  const name = (s?.values as { name?: unknown } | undefined)?.name
  return typeof name === 'string' ? name : undefined
}

/** The name of the laser on the plan's machine, '' without one. */
const laserName = (plan: PlanDTO): string => {
  const machine = plan.snapshots.find((x) => x.id === plan.machine)
  const name = (machine?.values as { laser?: { name?: unknown } } | undefined)?.laser?.name
  return typeof name === 'string' ? name : ''
}

/** DF1238: how many passes count as cut on the user's word: in the plan, or in one setup of it. */
export const cutPassMarks = (plan: PlanDTO, setupId?: string): number =>
  cutPasses(plan).valid.filter((c) => setupId === undefined || c.setup.id === setupId).length

/**
 * The setup run mode starts on: the first with a program, i.e. an operation not already cut
 * (DF137: a setup cut in full has none, docs/modes/cut-state.md#run-df137), else the first.
 */
export function firstRunSetup(plan: PlanDTO): SetupDTO | undefined {
  const isCut = cutTest(plan.design.part)
  // DF1187: as machined, so passes marked as cut count
  const at = machiningDTO(plan).setups.findIndex((s) => s.operations.some((o) => !isCut(o)))
  return plan.setups[Math.max(0, at)]
}

/** The setup run mode works on: the chosen one if the plan has it, else `firstRunSetup`. */
export function runSetup(plan: PlanDTO, setupId: string | undefined): SetupDTO {
  return plan.setups.find((s) => s.id === setupId) ?? firstRunSetup(plan)!
}

export interface PlanRunInfo {
  readonly name: string
  readonly machine: string | undefined
  /** The setup whose program runs. */
  readonly setup: { readonly id: string; readonly name: string; readonly direction: Direction }
  /** Every setup of the plan, in machining order. */
  readonly setups: readonly { readonly id: string; readonly name: string }[]
  /**
   * Tool names of the program in machining order, a tool repeated only when it comes back after
   * another; already-cut operations (DF135) have none, as they are not in the program.
   */
  readonly tools: readonly string[]
  /** DF831: the setup mills nothing and the laser's leg takes Z0: no tool at all. */
  readonly legZero?: true
  /**
   * The setup's machined operation ids in order, already-cut ones included: the links
   * between operations are computed over all of them (docs/modes/cut-state.md).
   */
  readonly operations: readonly string[]
  /**
   * DF137: the setup's already-cut operations (the plan's design copy, DF135): left out of the
   * program, so Run never draws, numbers or offers them (docs/modes/cut-state.md#run-df137).
   */
  readonly cut: ReadonlySet<string>
}

/**
 * DF831: what takes Z0 in a setup that mills nothing
 * (docs/modes/laser-passes.md#a-setup-that-mills-nothing-df831): `leg`, the laser's leg, no tool;
 * or the tool put in only for it, its program's tool 1. Undefined in any other setup.
 */
export function laserOnlyZero(
  plan: PlanDTO,
  setupId: string | undefined,
): 'leg' | RunTool | undefined {
  const setup = plan.setups.find((s) => s.id === setupId)
  if (setup === undefined || !laserOnly(setup)) return undefined
  const loaded = loadPlanDTO(plan, 'mm', 'run zeroing tool')
  if (loaded.isErr()) return undefined
  const tool = zeroToolOf(loaded.unwrap(), setup)?.tool
  if (tool === undefined) return undefined
  return tool.zeroing === 'leg' ? 'leg' : { id: tool.snapshotId, name: tool.name }
}

export function planRunInfo(plan: PlanDTO, setupId?: string): PlanRunInfo {
  const setup = runSetup(plan, setupId)
  // DF968: as the program is linked: a pass with its own tool is an operation of its own
  const machined = machinedSetup(plan, setup.id)
  const ops = machined.setup.operations
  const isCut = cutTest(machined.part)
  const tools: string[] = []
  for (const id of programToolRuns(plan, setup.id)) {
    const name = snapshotName(plan, id)
    if (name !== undefined && tools.at(-1) !== name) tools.push(name)
  }
  const zero = laserOnlyZero(plan, setup.id)
  if (zero !== undefined && zero !== 'leg') tools.push(zero.name)
  return {
    name: plan.name,
    machine: snapshotName(plan, plan.machine),
    setup: { id: setup.id, name: setup.name, direction: setupDirection(setup) },
    setups: plan.setups.map((s) => ({ id: s.id, name: s.name })),
    tools,
    ...(zero === 'leg' ? { legZero: true } : {}),
    operations: ops.map((o) => o.id),
    cut: new Set(ops.filter(isCut).map((o) => o.id)),
  }
}

/** A tool of the plan: its snapshot id and name. */
export interface RunTool {
  readonly id: string
  readonly name: string
}

/**
 * Hardening DF208: the tools at a setup change: the first tool of `setupId`'s program and the tool
 * in the spindle, the last tool of the setup before it in machining order (the one that just ran;
 * its already-cut marks are not read: the run just marked them). `change`: they differ or either
 * is unknown, so the run waits at its first tool's change (`toolChangeFirst`). `spindle`: what
 * main knows of it (DF712, `status.toolInSpindle`), which wins over the plan's order.
 * Doc: docs/modes/plan-v0.2.md#setup-change-in-run
 */
export function setupChangeTools(
  plan: PlanDTO,
  setupId: string,
  spindle?: ToolInSpindle,
): { readonly first?: RunTool; readonly inSpindle?: RunTool; readonly change: boolean } {
  const tool = (id: string | undefined): RunTool | undefined => {
    const name = snapshotName(plan, id)
    return id === undefined || name === undefined ? undefined : { id, name }
  }
  const i = plan.setups.findIndex((s) => s.id === setupId)
  const drawn = drawnOperations(plan.setups)
  // DF831: the leg puts no tool in; a setup before it that used the leg leaves the spindle unknown
  const own = laserOnlyZero(plan, setupId)
  const first = own === 'leg' ? undefined : (own ?? tool(programToolRuns(plan, setupId)[0]))
  const before = i > 0 ? plan.setups[i - 1] : undefined
  const holds = (t: RunTool | undefined): boolean => {
    const copy = plan.snapshots.find((s) => s.id === t?.id)
    return spindle === undefined || (copy !== undefined && holdsCopy(spindle, copy))
  }
  const left = laserOnlyZero(plan, before?.id)
  // DF1187: a pass marked by hand was not cut by the run that just ended: its tool is not in
  const marked = new Set(
    cutPasses(plan).valid.map((c) => passPlanOperationId(c.op.id, c.pass) ?? c.op.id),
  )
  const last =
    left === 'leg'
      ? undefined
      : (left ??
        tool(
          before?.operations
            .map((o) => machinedOperation(before, o))
            .findLast((o) => o.tool !== undefined && !drawn.has(o.id) && !marked.has(o.id))?.tool,
        ))
  const inSpindle = holds(last) ? last : undefined
  const same =
    first !== undefined &&
    inSpindle !== undefined &&
    (first.id === inSpindle.id || first.name === inSpindle.name) &&
    holds(first)
  return {
    ...(first === undefined ? {} : { first }),
    ...(inSpindle === undefined ? {} : { inSpindle }),
    change: !same,
  }
}

/** An operation start a stopped run may resume at (M5): the program's label and tool. */
export interface ResumePoint {
  readonly planOperationId: string
  /**
   * What `run.job.start { from }` resumes at: the operation (a pass with its own tool: the
   * operation it is machined as), or (Plan workbench PW7) one of its later passes
   * ("Pocket 1 · Walls").
   */
  readonly from: string
  /** The operation's label comment in the program; a later pass's: with the pass's name. */
  readonly label: string
  /** Tool number as in the program (by first use in the setup) and the tool's name. */
  readonly tool: number
  readonly toolName: string
  /** DF234 LZ4: the laser that makes it (its name, '' when unknown); no tool then. */
  readonly laser?: string
  /**
   * PW7: the setup's pass this point starts (absent: an operation without passes), its type, and
   * its name when the operation has several enabled passes (Run's Passes list shows it under the
   * operation's name).
   */
  readonly passId?: string
  readonly passType?: string
  readonly pass?: string
  /** DF1187: marked as cut in the plan (`marked` only): not in the program, no tool number. */
  readonly cut?: true
}

/**
 * The setup's operations and passes in the program's order, as "Resume at" and the list before a
 * run show them (run-machine.md#section-resume-m5). Read from the plan as it is machined, like the
 * tool numbers (run-layout.md#tools-of-the-setup-df972): a pass with its own tool (roughing,
 * decorative, skin) is an operation of its own there, with that tool and the id the program, the
 * run's record and `run.job.start { from }` know it by (DF968). Already-cut ones (DF135) are not
 * in the program, so neither offered nor numbered (DF137). `marked`: with the passes marked as cut
 * in the plan (DF1187), which the list before a run keeps, to see and undo them.
 */
export function resumePoints(
  plan: PlanDTO,
  setupId: string | undefined,
  { marked = false }: { marked?: boolean } = {},
): ResumePoint[] {
  const { part, setup } = machinedSetup(plan, setupId)
  const isCut = cutTest(part)
  const order = programToolOrder(plan, setup.id)
  const enabled = orderedPasses(setup).filter((p) => p.enabled)
  const byId = new Map(setup.operations.map((op: PlanOperationDTO) => [op.id, op]))
  const points: ResumePoint[] = []
  const begun = new Set<string>()
  for (const section of machiningSections(setup)) {
    const op = byId.get(section.planOperationId)
    if (op === undefined) continue
    const { cutPass, ...whole } = op
    const byHand = marked && cutPass === true && !isCut(whole)
    if (isCut(op) && !byHand) continue
    // LZ6: an operation the laser draws uses no tool number
    const drawn = isLaserMark(op)
    const kind =
      op.laser?.kind ?? part.operations.find((o) => o.id === op.designOperationIds[0])?.kind
    const variant = passVariant(part, op.designOperationIds)
    const nameOf = (p: PassDTO) => (kind === undefined ? p.type : passName(p.type, kind, variant))
    const passes = enabled.filter((p) => p.targets[0]?.op === op.id)
    // a pass with its own tool is one row, whatever passes it is machined by
    const own = ownerPlanOperation(op.id) === undefined ? passes : passes.slice(0, 1)
    const label = planOpLabel(part, op)
    const point = {
      planOperationId: op.id,
      tool: drawn || op.tool === undefined ? 0 : order.indexOf(op.tool) + 1,
      toolName: drawn ? '–' : (snapshotName(plan, op.tool) ?? '–'),
      ...(drawn ? { laser: laserName(plan) } : {}),
      ...(byHand ? { cut: true as const } : {}),
    }
    const named = (p: PassDTO) => ({
      passId: p.id,
      passType: p.type,
      ...(own.length > 1 ? { pass: nameOf(p) } : {}),
    })
    if (!begun.has(op.id)) {
      begun.add(op.id)
      const first = own[0]
      // a decorative pass or a fill beside the cut has its operation's label: the pass tells them
      // apart
      const beside = first !== undefined && BESIDE_THE_CUT.some((of) => of(op.id) !== undefined)
      points.push({
        ...point,
        from: op.id,
        label: beside ? `${label} · ${nameOf(first)}` : label,
        ...(first === undefined ? {} : named(first)),
      })
    }
    // PW7: its later passes may be resumed at too
    const here = new Set(section.passes.map((p) => p.id))
    for (const p of own.slice(1))
      if (here.has(p.id))
        points.push({ ...point, from: p.id, label: `${label} · ${nameOf(p)}`, ...named(p) })
  }
  return points
}

/**
 * `points` without the passes that cut nothing (DF1160, `idlePasses`), as the program leaves them
 * out: known only from the operations' current `toolpaths`. `keep`: a point shown all the same (the
 * one a resume was asked at).
 */
export function withoutIdle(
  points: readonly ResumePoint[],
  toolpaths: ReadonlyMap<string, Toolpath>,
  keep?: ResumePoint,
): ResumePoint[] {
  const idle = new Set<string>()
  for (const [id, tp] of toolpaths) {
    const own = points.flatMap((p) =>
      p.planOperationId === id && p.passId !== undefined && p.passType !== undefined
        ? [{ id: p.passId, type: p.passType }]
        : [],
    )
    for (const x of idlePasses(tp, own)) idle.add(`${id} ${x}`)
  }
  return points.filter((p) => p === keep || !idle.has(`${p.planOperationId} ${p.passId ?? ''}`))
}

/**
 * The point a run's `lastRun` or record names by `id`: an operation, or a pass (an operation cut
 * in sections; its first pass is the operation's own point, DF968).
 */
export const pointAt = (
  points: readonly ResumePoint[],
  id: string | undefined,
): ResumePoint | undefined =>
  id === undefined
    ? undefined
    : (points.find((x) => x.from === id) ?? points.find((x) => x.passId === id))

/** The passes machined as an operation of their own under their operation's label. */
const BESIDE_THE_CUT = [decoratedPlanOperation, laseredPlanOperation]

/** The setup run mode works on (`runSetup`) as it is machined, with the part it is cut from. */
function machinedSetup(
  plan: PlanDTO,
  setupId: string | undefined,
): { part: PlanDTO['design']['part']; setup: SetupDTO } {
  const stored = runSetup(plan, setupId)
  const view = machiningDTO(plan)
  return {
    part: view.design.part,
    setup: view.setups.find((s) => s.id === stored.id) ?? stored,
  }
}

/**
 * "Resume from…" is offered after a stopped or failed run of this plan and setup (M5), or of the
 * plan this one was duplicated from (DF85: an `inUse` plan is changed in a copy).
 */
export function canResume(
  lastRun: RunStatus['lastRun'],
  plan: PlanDTO | undefined,
  setupId: string | undefined,
): boolean {
  return (
    lastRun !== undefined &&
    plan !== undefined &&
    lastRun.outcome !== 'done' &&
    lastRun.planId !== undefined &&
    isRunPlan(plan, lastRun.planId) &&
    lastRun.setupId === runSetup(plan, setupId).id
  )
}

/** A setup on the part: its WCS in the part frame and the stock as it sits on the machine. */
export interface SetupPlacement {
  /** WCS → part frame (identity for an unrotated top setup), its origin at the work zero. */
  readonly frame: Placement
  readonly orientation: SetupOrientation
  /** DF78 (N7): the work zero in the setup frame (mm from the front-left corner of the top). */
  readonly zero: Vec2
  /** The alignment point the zero is on, by name; absent = an offset or the corner. */
  readonly zeroPoint?: string
  /** The part corner at the work zero, e.g. "back left" (M7). */
  readonly corner: string
  /**
   * Stock and part PF4: a framed part's frame on the up face, `[x0, y0, x1, y1]` in the setup
   * frame (mm); absent without a frame, or on a side or tilted setup.
   */
  readonly partRect?: readonly [number, number, number, number]
  /**
   * Hardening DF936: the other frames on the up face (setup frame, mm): a plan of several parts'
   * planned parts (`partRect` is then absent), and on a shared stock the parts the plan leaves out
   * (`left`, those with a frame). Absent when there is none, or on a side or tilted setup.
   */
  readonly partRects?: readonly PartRectOnStock[]
  /** DF227 SM4b: the stock's library Material (the simulated stock's look). */
  readonly material: StockMaterial
  /**
   * DF78: the setup's alignment points in cycle order, at their expected position in the setup
   * frame (mm from the front-left corner of the top); a point whose source is missing is left out.
   */
  readonly points: readonly {
    readonly id: string
    readonly name: string
    readonly n: number
    readonly at: Vec2
  }[]
}

/** DF936: a part's frame on the up face of a setup's picture (`SetupPlacement.partRects`). */
export interface PartRectOnStock {
  readonly id: string
  readonly name: string
  /** `[x0, y0, x1, y1]` in the setup frame (mm). */
  readonly rect: readonly [number, number, number, number]
  /** A part on the shared stock that the plan leaves out (drawn dashed, as Plan draws it). */
  readonly left?: true
}

/** DF936: the planned parts' frames (several parts) and the left-out parts' (with a frame). */
function partRectsOf(loaded: LoadedPlan, setup: SetupDTO): PartRectOnStock[] {
  const planned = (loaded.parts ?? []).flatMap((p): PartRectOnStock[] => {
    const rect = setupFrameRect(loaded, setup, p.frame)
    return rect === undefined ? [] : [{ id: p.id, name: p.name, rect }]
  })
  const left = (loaded.others ?? []).flatMap((p): PartRectOnStock[] => {
    const rect = p.frame === undefined ? undefined : setupFrameRect(loaded, setup, p.frame)
    return rect === undefined ? [] : [{ id: p.id, name: p.name, rect, left: true }]
  })
  return [...planned, ...left]
}

/** `undefined` when the plan's stock copy does not load. */
export function setupPlacement(
  plan: PlanDTO,
  setupId: string | undefined,
  units: UnitSystem,
): SetupPlacement | undefined {
  const loaded = loadPlanDTO(plan, units, 'run UI')
  if (loaded.isErr()) return undefined
  const s = loaded.unwrap().stock
  const stock = {
    length: s.length.canonical,
    width: s.width.canonical,
    thickness: s.thickness.canonical,
  }
  const setup = runSetup(plan, setupId)
  const direction = setupDirection(setup)
  const rotation = setupRotation(setup)
  const a = setupAlignment(loaded.unwrap(), setup)
  const point = a.points.find((p) => p.id === a.zeroPoint)
  const partRect =
    loaded.unwrap().part.frame === undefined ? undefined : setupPartRect(loaded.unwrap(), setup)
  const partRects = partRectsOf(loaded.unwrap(), setup)
  return {
    // SM-10e: a tilted setup's WCS is its plane's (the resolved frame)
    frame:
      setup.plane === undefined
        ? setupFrame(direction, rotation, stock, a.zero)
        : setupFrameOf(setup, loaded.unwrap(), a.zero).part,
    orientation: setupOrientation(direction, rotation, stock),
    zero: a.zero,
    ...(point === undefined ? {} : { zeroPoint: point.name }),
    corner: setupZeroCorner(direction, rotation, stock),
    ...(partRect === undefined ? {} : { partRect }),
    ...(partRects.length === 0 ? {} : { partRects }),
    material: s.material,
    points: a.points.flatMap((p, i) =>
      p.frame === undefined
        ? []
        : [{ id: p.id, name: p.name, n: i + 1, at: [p.frame[0], p.frame[1]] as const }],
    ),
  }
}

/** Hardening DF291: the stock posed on its fixture, in the WCS (mm, the work zero at 0). */
export interface PosedStock {
  /** The stock box's corners: bit 0 → +X of the part, bit 1 → +Y, bit 2 → the top (part frame). */
  readonly box: readonly Vec3[]
  /** The box's faces as corner indices in a loop, with their WCS outward normals. */
  readonly faces: readonly { readonly loop: readonly number[]; readonly n: Vec3 }[]
  /** The fixture glyph's triangles and edges (WCS points), as Plan's scene draws it. */
  readonly fixture?: {
    readonly triangles: readonly (readonly [Vec3, Vec3, Vec3])[]
    readonly edges: readonly (readonly [Vec3, Vec3])[]
    readonly known: boolean
  }
}

/** What the setup-change prompt says (DF291): the header the export writes and the pose. */
export interface SetupInstructions {
  /** The export's header for the setup (`planSetupHeader`): faces, corner, zero, tilt. */
  readonly header: SetupHeader
  /** A tilted setup's stock on its fixture; absent for an axis setup (the upright picture). */
  readonly posed?: PosedStock
  /**
   * DF586: the stock's height (mm) when a top or bottom setup starts, less the earlier setups'
   * whole-face facings (`stockHeightLeft`); absent for a side or tilted setup (its Z is the raw
   * extent).
   */
  readonly heightLeft?: number
}

const BOX_FACES: readonly { readonly loop: readonly number[]; readonly n: Vec3 }[] = [
  { loop: [0, 2, 3, 1], n: [0, 0, -1] },
  { loop: [4, 5, 7, 6], n: [0, 0, 1] },
  { loop: [0, 1, 5, 4], n: [0, -1, 0] },
  { loop: [2, 6, 7, 3], n: [0, 1, 0] },
  { loop: [0, 4, 6, 2], n: [-1, 0, 0] },
  { loop: [1, 3, 7, 5], n: [1, 0, 0] },
]

/**
 * Hardening DF291: the setup-change prompt's facts from the plan (single source with the export:
 * `planSetupHeader` over the same alignment zero) and, for a tilted setup, the stock and its
 * fixture glyph taken into the WCS through the resolved frame (SM-10r). `undefined` when the
 * plan's copy does not load.
 */
export function setupInstructions(
  plan: PlanDTO,
  setupId: string | undefined,
  units: UnitSystem,
): SetupInstructions | undefined {
  const loaded = loadPlanDTO(plan, units, 'run UI')
  if (loaded.isErr()) return undefined
  const lp = loaded.unwrap()
  const setup = runSetup(plan, setupId)
  const a = setupAlignment(lp, setup)
  const header = planSetupHeader(lp, setup, headerZero(lp, a))
  if (setup.plane === undefined || header.tilt === undefined) {
    const d = setupDirection(setup)
    return d === '+z' || d === '-z'
      ? { header, heightLeft: stockHeightLeft(lp, setup.id) }
      : { header }
  }
  const size = {
    length: lp.stock.length.canonical,
    width: lp.stock.width.canonical,
    thickness: lp.stock.thickness.canonical,
  }
  const f = setupFrameOf(setup, lp, a.zero).part
  const dot = (p: Vec3, q: Vec3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2]
  const toWcs = (p: Vec3): Vec3 => {
    const d: Vec3 = [p[0] - f.origin[0], p[1] - f.origin[1], p[2] - f.origin[2]]
    return [dot(d, f.u), dot(d, f.v), dot(d, f.n)]
  }
  const turn = (n: Vec3): Vec3 => [dot(n, f.u), dot(n, f.v), dot(n, f.n)]
  const box = Array.from({ length: 8 }, (_, i) =>
    toWcs([i & 1 ? size.length : 0, i & 2 ? size.width : 0, i & 4 ? 0 : -size.thickness]),
  )
  const glyph = fixtureGlyph(setup, plan.design.part.planes, size)
  const at = (xs: Float32Array, k: number): Vec3 => toWcs([xs[k]!, xs[k + 1]!, xs[k + 2]!])
  return {
    header,
    posed: {
      box,
      faces: BOX_FACES.map((x) => ({ loop: x.loop, n: turn(x.n) })),
      ...(glyph === undefined
        ? {}
        : {
            fixture: {
              triangles: Array.from(
                { length: glyph.triangles.length / 9 },
                (_, t) =>
                  [
                    at(glyph.triangles, 9 * t),
                    at(glyph.triangles, 9 * t + 3),
                    at(glyph.triangles, 9 * t + 6),
                  ] as const,
              ),
              edges: Array.from(
                { length: glyph.edges.length / 6 },
                (_, e) => [at(glyph.edges, 6 * e), at(glyph.edges, 6 * e + 3)] as const,
              ),
              known: glyph.known,
            },
          }),
    },
  }
}

/**
 * v0.5 RV5/RV6: the setup's stock as Set X/Y zero and Check alignment read it (seen from above in
 * the setup frame: length along X, width along Y, the work zero from its front-left corner).
 */
export function setupStock(placed: SetupPlacement | undefined): PlanStock | undefined {
  if (placed === undefined) return undefined
  const [length, width, thickness] = placed.orientation.size
  return { length, width, thickness, zero: placed.zero }
}

/**
 * The setup's clearance height (mm above the stock top) as its program uses it (it follows the
 * workholding, docs/modes/workholding.md#links-and-safe-heights), if it reads.
 */
export function setupClearance(plan: PlanDTO, setupId: string | undefined): number | undefined {
  const setup = runSetup(plan, setupId)
  const loaded = loadPlanDTO(plan, 'mm', 'run UI')
  if (loaded.isOk()) return setupWorkholding(setup, loaded.unwrap()).clearance
  const q = Quantity.fromDTO(setup.clearanceHeight)
  return q.isOk() && q.unwrap().kind === 'length' ? q.unwrap().canonical : undefined
}

/**
 * DF172 OT1: the largest tool diameter (mm) of the setup's program (operations not already cut),
 * for the trace's "the cut reaches one bit radius further"; undefined when no tool loads.
 */
export function setupLargestToolDiameter(
  plan: PlanDTO,
  setupId: string | undefined,
): number | undefined {
  const setup = runSetup(plan, setupId)
  const loaded = loadPlanDTO(plan, 'mm', 'run UI')
  if (loaded.isErr()) return undefined
  const isCut = cutTest(plan.design.part)
  let largest: number | undefined
  for (const stored of setup.operations) {
    const op = machinedOperation(setup, stored)
    if (op.tool === undefined || isCut(op) || laserDrawn(plan, stored)) continue
    const d = loaded.unwrap().tools.get(op.tool)?.diameter.canonical
    if (d !== undefined) largest = Math.max(largest ?? 0, d)
  }
  return largest
}

/** A `probePlateThickness` in mm, if the values carry a valid one. */
function plateOf(values: unknown): number | undefined {
  const dto = QuantityDtoSchema.safeParse(
    (values as { probePlateThickness?: unknown } | undefined)?.probePlateThickness,
  )
  if (!dto.success) return undefined
  const q = Quantity.fromDTO(dto.data)
  return q.isOk() && q.unwrap().kind === 'length' && q.unwrap().canonical > 0
    ? q.unwrap().canonical
    : undefined
}

/**
 * The touch plate thickness (mm) for a probe (docs/modes/run-machine.md#probing-and-re-zero-m4):
 * the library machine the plan's copy came from, else the copy (v0.5 RV2); without a plan the
 * chosen library machine. Undefined: no plate set (no probe control).
 */
export function plateThickness(
  plan: PlanDTO | undefined,
  machines: readonly { readonly id: string; readonly [field: string]: unknown }[] | undefined,
  machineId: string | undefined,
): number | undefined {
  const lib = (id: string | undefined) => plateOf(machines?.find((x) => x.id === id))
  if (plan === undefined) return lib(machineId)
  const copy = plan.snapshots.find((x) => x.id === plan.machine)
  if (copy === undefined) return undefined
  // v0.5 RV2: the plate is the shop's accessory, edited in Run's "Machine settings": the library
  // machine's first, the plan's copy when the library machine is gone or has none
  return lib(copy.libraryItemId) ?? plateOf(copy.values)
}

/** v0.5 RV4: the machine's probe as the Set X/Y zero dialog uses it (mm, mm/min). */
export interface MachineProbe {
  readonly kind: ProbeKind
  readonly wallOffset?: readonly [number, number]
  readonly tipDiameter?: number
  readonly fastFeed?: number
  readonly slowFeed?: number
  readonly retract?: number
  readonly plateThickness?: number
  readonly plateSize?: number
  /** Hardening DF172: an offset 3D probe on the Z carriage (retract it before a plate probe). */
  readonly carriage3d?: true
}

const lengthOf = (v: unknown, kind: 'length' | 'feedRate' = 'length'): number | undefined => {
  const dto = QuantityDtoSchema.safeParse(v)
  if (!dto.success) return undefined
  const q = Quantity.fromDTO(dto.data)
  return q.isOk() && q.unwrap().kind === kind && q.unwrap().canonical >= 0
    ? q.unwrap().canonical
    : undefined
}

/**
 * v0.5 RV4: the probe settings (run-probing.md#probe-settings-rv4), from the library machine first
 * and the plan's copy when it is gone (as `plateThickness`); unset: a Z plate.
 */
export function machineProbe(
  plan: PlanDTO | undefined,
  machines: readonly { readonly id: string; readonly [field: string]: unknown }[] | undefined,
  machineId: string | undefined,
): MachineProbe {
  const copy = plan?.snapshots.find((x) => x.id === plan.machine)
  const lib = machines?.find((x) => x.id === (plan === undefined ? machineId : copy?.libraryItemId))
  const v = (lib ?? copy?.values) as
    | { probe?: Record<string, unknown>; probePlateThickness?: unknown; probePlateSize?: unknown }
    | undefined
  const p = v?.probe
  const kind = PROBE_KINDS.find((k) => k === p?.['kind']) ?? 'zPlate'
  const wx = lengthOf(p?.['wallOffsetX'])
  const wy = lengthOf(p?.['wallOffsetY'])
  const opt = (k: keyof MachineProbe, value: number | undefined) =>
    value === undefined ? {} : { [k]: value }
  return {
    kind,
    ...(wx === undefined || wy === undefined ? {} : { wallOffset: [wx, wy] as const }),
    ...opt('tipDiameter', lengthOf(p?.['tipDiameter'])),
    ...opt('fastFeed', lengthOf(p?.['fastFeed'], 'feedRate')),
    ...opt('slowFeed', lengthOf(p?.['slowFeed'], 'feedRate')),
    ...opt('retract', lengthOf(p?.['retract'])),
    ...opt('plateThickness', lengthOf(v?.probePlateThickness)),
    ...opt('plateSize', lengthOf(v?.probePlateSize)),
    ...(p?.['carriage3d'] === true ? { carriage3d: true as const } : {}),
  }
}

/**
 * v0.5 RV11: the machine's spindle nose to table and spoilboard (mm), the library machine's when
 * known (the shop's measurement), else the plan's copy; for the floor's spoilboard estimate
 * (docs/modes/run-surface.md#uses).
 */
export function machineBed(
  plan: PlanDTO | undefined,
  machines: readonly { readonly id: string; readonly [field: string]: unknown }[] | undefined,
  machineId: string | undefined,
): { readonly noseToTable?: number; readonly spoilboard?: number } {
  const copy = plan?.snapshots.find((x) => x.id === plan.machine)
  const lib = machines?.find((x) => x.id === (plan === undefined ? machineId : copy?.libraryItemId))
  const v = (lib ?? copy?.values) as
    { noseToTable?: unknown; spoilboardThickness?: unknown } | undefined
  const nose = lengthOf(v?.noseToTable)
  const board = lengthOf(v?.spoilboardThickness)
  return {
    ...(nose === undefined ? {} : { noseToTable: nose }),
    ...(board === undefined ? {} : { spoilboard: board }),
  }
}

/** Hardening DF198 BH2: a machine's bed holes as the run scene draws them (mm, placement frame). */
export interface MachineBedHoles {
  readonly holes: readonly BedHole[]
  readonly diameter: number
}

/**
 * Hardening DF198 BH2: the bed's holes (docs/modes/bed-hole-pattern.md#2-see-the-bed), the library
 * machine's when known (the shop's pattern), else the plan's copy (as `machineBed`); undefined
 * without a pattern or one that does not read.
 */
export function machineBedHoles(
  plan: PlanDTO | undefined,
  machines: readonly { readonly id: string; readonly [field: string]: unknown }[] | undefined,
  machineId: string | undefined,
): MachineBedHoles | undefined {
  const copy = plan?.snapshots.find((x) => x.id === plan.machine)
  const lib = machines?.find((x) => x.id === (plan === undefined ? machineId : copy?.libraryItemId))
  const values = (lib ?? copy?.values) as { bed?: unknown } | undefined
  const dto = BedDtoSchema.safeParse(values?.bed)
  if (!dto.success) return undefined
  const bed = bedFromDTO(dto.data)
  if (bed.isErr()) return undefined
  const holes = bedHoles(Some(bed.unwrap()))
  return holes.length === 0 ? undefined : { holes, diameter: bed.unwrap().holeDiameter.canonical }
}

/** What the machine profile puts on the overrides (DF85, docs/modes/run-machine.md#overrides-m6). */
export interface MachineOverrideLimits {
  /** mm/min: the lower of the X and Y max feed rates (the axes a cut mostly moves). */
  readonly maxFeed?: number
  /** rpm. */
  readonly maxSpindle?: number
  /** rpm: the spindle's usable minimum (`spindle.minSpeed`), the spindle override's floor. */
  readonly minSpindle?: number
  /** `manual`: the spindle speed is set by hand, there is no spindle override. */
  readonly spindleControl?: 'gcode' | 'manual'
}

/** A quantity DTO's canonical value of `kind`, if positive. */
function positive(dto: unknown, kind: string): number | undefined {
  const parsed = QuantityDtoSchema.safeParse(dto)
  if (!parsed.success) return undefined
  const q = Quantity.fromDTO(parsed.data)
  return q.isOk() && q.unwrap().kind === kind && q.unwrap().canonical > 0
    ? q.unwrap().canonical
    : undefined
}

function limitsOf(values: unknown): MachineOverrideLimits | undefined {
  if (values === null || typeof values !== 'object') return undefined
  const v = values as {
    maxFeedRate?: { x?: unknown; y?: unknown }
    spindle?: { control?: unknown; maxSpeed?: unknown; minSpeed?: unknown }
  }
  const xy = [positive(v.maxFeedRate?.x, 'feedRate'), positive(v.maxFeedRate?.y, 'feedRate')]
  const feeds = xy.filter((x): x is number => x !== undefined)
  const maxSpindle = positive(v.spindle?.maxSpeed, 'spindleSpeed')
  const minSpindle = positive(v.spindle?.minSpeed, 'spindleSpeed')
  const control = v.spindle?.control
  return {
    ...(feeds.length === 0 ? {} : { maxFeed: Math.min(...feeds) }),
    ...(maxSpindle === undefined ? {} : { maxSpindle }),
    ...(minSpindle === undefined ? {} : { minSpindle }),
    ...(control === 'gcode' || control === 'manual' ? { spindleControl: control } : {}),
  }
}

/** Whether the plan's machine has a spindle switched by hand: no program line stops it. */
export function manualSpindle(plan: PlanDTO): boolean {
  const copy = plan.snapshots.find((x) => x.id === plan.machine)
  return limitsOf(copy?.values)?.spindleControl === 'manual'
}

/**
 * The override limits of the plan's machine copy, else of the chosen library machine (without a
 * plan); empty when neither is known.
 */
export function machineOverrideLimits(
  plan: PlanDTO | undefined,
  machines: readonly { readonly id: string; readonly [field: string]: unknown }[] | undefined,
  machineId: string | undefined,
): MachineOverrideLimits {
  if (plan === undefined) return limitsOf(machines?.find((x) => x.id === machineId)) ?? {}
  const copy = plan.snapshots.find((x) => x.id === plan.machine)
  return (
    limitsOf(copy?.values) ?? limitsOf(machines?.find((x) => x.id === copy?.libraryItemId)) ?? {}
  )
}

/** What the machine puts on jogging (DF88, docs/conventions/ui.md#jog-position-and-probing-df88). */
export interface MachineJog {
  /** The library machine id: the key of the per-machine jog feed and homing confirmation. */
  readonly key?: string
  /** mm/min: the lower of the X and Y max feed rates. */
  readonly maxFeed?: number
  /** mm/min: the Z max feed rate. */
  readonly maxZ?: number
}

function zMaxOf(values: unknown): number | undefined {
  if (values === null || typeof values !== 'object') return undefined
  return positive((values as { maxFeedRate?: { z?: unknown } }).maxFeedRate?.z, 'feedRate')
}

/**
 * The jog limits and key of the plan's machine copy (its library machine), else of the chosen
 * library machine (without a plan).
 */
export function machineJog(
  plan: PlanDTO | undefined,
  machines: readonly { readonly id: string; readonly [field: string]: unknown }[] | undefined,
  machineId: string | undefined,
): MachineJog {
  const copy = plan === undefined ? undefined : plan.snapshots.find((x) => x.id === plan.machine)
  const key = plan === undefined ? machineId : copy?.libraryItemId
  const lib = machines?.find((x) => x.id === key)
  const values = copy?.values ?? lib
  const maxFeed = limitsOf(values)?.maxFeed ?? limitsOf(lib)?.maxFeed
  const maxZ = zMaxOf(values) ?? zMaxOf(lib)
  return {
    ...(key === undefined ? {} : { key }),
    ...(maxFeed === undefined ? {} : { maxFeed }),
    ...(maxZ === undefined ? {} : { maxZ }),
  }
}

/**
 * Hardening DF228 RL5: the travel (mm), the `$23` and the `$27` pull-off (mm, unset 1) of the plan's
 * machine copy, else the chosen
 * library machine, for the homing cycle before a controller reports its own (the Homing (i)'s
 * animation); undefined without a machine or its travel.
 */
export function machineHoming(
  plan: PlanDTO | undefined,
  machines: readonly { readonly id: string; readonly [field: string]: unknown }[] | undefined,
  machineId: string | undefined,
):
  | {
      readonly travel: [number, number, number]
      readonly homingMask: number
      readonly pullOff: number
    }
  | undefined {
  const copy = plan === undefined ? undefined : plan.snapshots.find((x) => x.id === plan.machine)
  const key = plan === undefined ? machineId : copy?.libraryItemId
  const values = (copy?.values ?? machines?.find((x) => x.id === key)) as
    | {
        travel?: { x?: unknown; y?: unknown; z?: unknown }
        homingCorner?: unknown
        pullOff?: unknown
      }
    | undefined
  if (values === undefined || values === null) return undefined
  const t = [values.travel?.x, values.travel?.y, values.travel?.z].map((v) => positive(v, 'length'))
  if (t.some((v) => v === undefined)) return undefined
  const corner = HomingCornerSchema.safeParse(values.homingCorner)
  return {
    travel: [t[0]!, t[1]!, t[2]!],
    homingMask: homingMaskOf(corner.success ? corner.data : 'backRight'),
    pullOff: positive(values.pullOff, 'length') ?? 1,
  }
}

/**
 * How the plan changed since the run that stopped (DF85,
 * docs/modes/run-machine.md#section-resume-m5): `changed` when what the setup's program is
 * exported from differs, `removed` when the stopped operation is no longer in the setup,
 * `reordered` when the operations the stopped run had are in another order now. `shown`: the plan
 * without what it leaves out (`useRunPlan`): `notCut` names those of the run's operations,
 * `stoppedNotCut` the one it stopped in (RE6).
 */
export function resumeChanges(
  lastRun: RunStatus['lastRun'],
  plan: PlanDTO,
  setupId: string | undefined,
  shown: PlanDTO = plan,
): {
  changed: boolean
  removed: boolean
  reordered: boolean
  notCut?: string[]
  stoppedNotCut?: string
} {
  // DF968: a run's operations are the machined ones (a roughing pass's own among them)
  const all = machinedSetup(plan, setupId)
  const { setup } = machinedSetup(shown, all.setup.id)
  const ids = setup.operations.map((o) => o.id)
  const gone = all.setup.operations.filter((o) => !ids.includes(o.id))
  const named = (id: string | undefined): string | undefined => {
    const op = gone.find((o) => o.id === id)
    return op === undefined ? undefined : planOpLabel(all.part, op)
  }
  const stoppedNotCut = named(lastRun?.planOperationId)
  const notCut = [...new Set((lastRun?.operations ?? []).flatMap((id) => named(id) ?? []))]
  const changed =
    lastRun?.planHash !== undefined && lastRun.planHash !== runPlanHash(plan, setup.id)
  const removed = lastRun?.planOperationId !== undefined && !ids.includes(lastRun.planOperationId)
  const before = (lastRun?.operations ?? []).filter((id) => ids.includes(id))
  const now = ids.filter((id) => before.includes(id))
  const reordered = before.some((id, i) => now[i] !== id)
  return {
    changed,
    removed,
    reordered,
    ...(notCut.length === 0 ? {} : { notCut }),
    ...(stoppedNotCut === undefined ? {} : { stoppedNotCut }),
  }
}

/** A length DTO's canonical value (mm), any sign. */
const signedLength = (v: unknown): number | undefined => {
  const dto = QuantityDtoSchema.safeParse(v)
  if (!dto.success) return undefined
  const q = Quantity.fromDTO(dto.data)
  return q.isOk() && q.unwrap().kind === 'length' ? q.unwrap().canonical : undefined
}

/**
 * v0.5 RV7: a machine's work area marks and margin (mm) from its values DTO
 * (docs/modes/run.md#work-area-rv7); undefined values: nothing marked, the default margin.
 */
export function workAreaOfValues(values: unknown): {
  readonly marks: WorkAreaMarks
  readonly margin: number
} {
  const v = values as { workArea?: Record<string, unknown>; workAreaMargin?: unknown } | undefined
  const marks: Record<string, { min?: number; max?: number }> = {}
  for (const a of WORK_AREA_AXES) {
    const side = v?.workArea?.[a] as { min?: unknown; max?: unknown } | undefined
    const min = signedLength(side?.min)
    const max = signedLength(side?.max)
    if (min === undefined && max === undefined) continue
    marks[a] = { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) }
  }
  const margin = signedLength(v?.workAreaMargin)
  return {
    marks,
    margin: margin === undefined || margin < 0 ? DEFAULT_WORK_AREA_MARGIN : margin,
  }
}
