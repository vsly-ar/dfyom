/**
 * Export of one setup's toolpaths: toolpaths → MachiningProgram → gCode text (the GRBL post, the
 * only one: docs/architecture/grbl.md#post-processor-seam-hardening-df225-p1), with the machine
 * checks and program stats. Doc: docs/architecture/grbl.md#input-boundary and #export-checks;
 * boundary: docs/modes/plan-v0.1.md#export-boundary-tasks-110-and-211
 *
 * Pure and synchronous. `exportPlan` (plan-export.ts, behind `plan.export`) maps a plan's toolpaths
 * and copies to `ExportInput` and calls `exportProgram`.
 */
import type { Machine } from '../library/machine'
import type { PlanWarning } from '../plan/checks'
import type { PlacementDTO } from '../plan/plan.dto'
import type { TouchOffPlace } from '../plan/touch-off'
import { headroomTools, lowestZ, moveFeedFindings } from '../plan/program-checks'
import { toolpathReachFindings } from '../plan/placement'
import {
  tipAtHome,
  zHeadroomFindings,
  zHeadroomUnknown,
  type ZHeadroomTool,
} from '../plan/z-headroom'
import type { Issue } from '../../shared/errors/app-error'
import { Err, fail, Ok, type AppResult, type Option } from '../../shared/result'
import { arcSweep } from '../toolpath/stats'
import { arcBounds, toolpathSpan } from '../toolpath/span'
import { moveCap } from '../toolpath/tool-cap'
import { overshootHint, type FacingRows } from '../toolpath/facing'
import type { Move, Pass, Toolpath, Vec3 } from '../toolpath/model'
import { machinePlanner, PlannerTimer, type PlannerSettings } from '../toolpath/motion-time'
import { overTurnedArc } from './grbl/arc-turns'
import { markerText } from './grbl/format'
import { FOCUS_LEG_TEXT, focusComment, MODULE_ON_TEXT, TOOL_OUT_TEXT } from './grbl/head-change'
import { zeroFit, type ZeroFit } from '../run/grbl/envelope'
import { DEFAULT_SPIN_UP_SECONDS, postGrblMapped, type PostOptions } from './grbl/post'
import {
  drillBlocks,
  type Block,
  type MachiningProgram,
  type MotionBlock,
  type ProgramTool,
  type ProgramZRef,
  type SetupHeader,
} from './program'
import { laterToolFindings, zeroWindow, type ToolReach } from './later-tools'
import { liftProgram, type AirPassOptions, type AirPassSummary } from './air-pass'
import { applyHeightMap, type HeightMap, type SurfaceSummary } from './height-map'
import { pushAll } from '../../shared/long-arrays'
import { finish, type Stepped } from '../workers/steps'

/**
 * A pass of an export operation (Plan workbench PW7): the setup's pass id (`Pass.passId` of the
 * toolpath passes it cut) and its label in Run's Passes list ("Pocket 1 · Walls").
 */
export interface ExportPass {
  readonly id: string
  readonly label: string
  /** PW8: the plan operation it cuts here (a shared pass's id names its first target only). */
  readonly planOperationId?: string
}

/**
 * One plan operation's toolpath with its tool copy, in machining order; PW7: or one section of it
 * (consecutive passes of the operation in the setup's pass order).
 */
export interface ExportOperation {
  readonly toolpath: Toolpath
  /** The tool copy named by `toolpath.tool` (snapshot id). */
  readonly tool: ProgramTool
  /** Comment text before the operation, e.g. the operation's name. */
  readonly label: string
  /** What a text operation writes, for that comment only (docs/modes/text.md#cutting). */
  readonly note?: string
  /**
   * Position comments by design operation id (clone positions, plan-v0.4.md P-E): written before
   * the passes naming that operation (`Pass.operationId`) whenever it changes.
   */
  readonly positions?: Readonly<Record<string, string>>
  /** The tool's stickout (mm), for the Z headroom check (DF68); absent = not checked. */
  readonly stickout?: number
  /** The tool's flute length (mm), for that check's remedy (DF707). */
  readonly recommendedStickout?: number
  /** The program stops before this operation with this text (the skin pass); absent = it does not. */
  readonly pauseBefore?: string
  /** Z reference of the tool run this operation starts (DF69); absent = the up face, no spot. */
  readonly zRef?: ProgramZRef
  /** DF1562: its tool run takes Z0 on the tilted setup's plane, `below` the highest point left. */
  readonly onPlane?: { readonly below?: number }
  /** DF978: where its tool is touched off on the up face, for Run (not in the text). */
  readonly place?: TouchOffPlace
  /** A facing's rows, for what to change when it alone spans more than the travel (DF176). */
  readonly facing?: FacingRows
  /**
   * PW7: its passes in order; a toolpath pass whose `passId` names none (or untagged) belongs to
   * the pass before it. Absent: the operation is one unit in the line map.
   */
  readonly passes?: readonly ExportPass[]
}

/** A laser mark of the program (DF234 LZ4): its moves are the spindle axis and the tip of the tool. */
export interface ExportLaserMark {
  readonly toolpath: Toolpath
  readonly label: string
  readonly pass: ExportPass
  /** Its toolpath's own travel height (mm); the program travels at the stretch's. */
  readonly travelZ: number
  /** `S` of its feed moves. */
  readonly s: number
  /** Share of full power, for the comment. */
  readonly power: number
  /** mm/min, for the comment. */
  readonly speed: number
  readonly passes: number
  /** A fill's row distance (mm) and angle (degrees), for the comment. */
  readonly fill?: { readonly interval: number; readonly angle: number }
  readonly air?: 'M7' | 'M8'
}

/** The laser stretch at the program's end (docs/architecture/grbl.md#laser-marks). */
export interface ExportLaser {
  /** The laser's name. */
  readonly name: string
  /** The tool Z0 was taken with, and its stickout (mm): the focus height counts from its tip. */
  readonly tool: string
  readonly stickout: number
  /** mm: the tip stays at or above it between marks and to the program's end. */
  readonly travelZ: number
  /** The program stops for the tool to be taken out before the laser. */
  readonly toolOut: boolean
  /** The module was off for the milling: the program stops for it to be mounted again (DF832). */
  readonly moduleOff?: boolean
  readonly marks: readonly ExportLaserMark[]
  /**
   * DF831: the setup mills nothing (no `operations`): `leg`, the laser's leg takes Z0 and no tool
   * is in the spindle; a tool: it only takes Z0, as tool 1. The spindle never starts
   * (docs/modes/laser-passes.md#a-setup-that-mills-nothing-df831).
   */
  readonly zero?: ProgramTool | 'leg'
}

export interface ExportInput {
  /** Plan name. */
  readonly name: string
  /** A split piece's header line (`MachiningProgram.piece`); absent for a plain part. */
  readonly piece?: string
  readonly setup: {
    readonly name: string
    readonly clearanceHeight: number
    /** Setup instructions for the header (DF58). */
    readonly header?: SetupHeader
    /** The setup's id, named by the Z headroom findings (`params.setupId`). */
    readonly id?: string
    /**
     * Stock extent along the spindle axis (mm; Z0 on its top): enables the Z headroom check
     * (DF68, docs/architecture/grbl.md#z-headroom-hardening-df68).
     */
    readonly stockThickness?: number
    /**
     * Hardening DF198 SP3: where the stock sits on the travel (`SetupDTO.placement`) and the work
     * zero in the setup frame: each operation's toolpath is checked against the reach of the
     * placed axes (`outsideReach`, docs/modes/stock-placement.md#checks-that-use-it).
     */
    readonly placement?: { readonly at: PlacementDTO; readonly zero: readonly [number, number] }
  }
  readonly operations: readonly ExportOperation[]
  /**
   * DF234 LZ4: the marks the laser draws after every operation. In the line map they count on
   * after the operations (`operations.length + k`), as do their passes.
   */
  readonly laser?: ExportLaser
  /** The plan's machine copy; export requires one (`post.noMachine`). */
  readonly machine: Option<Machine>
  /**
   * Machine position (MPos, mm) of the work zero, when known (a connected controller's G54):
   * enables the soft-limit check. Without it only the program's extent is checked.
   */
  readonly workZero?: Vec3
  /**
   * Hardening DF174: the connected controller's travel box (MPos, mm) for the soft-limit check
   * with `workZero`, when its build differs from `[−travel, 0]` (HOMING_FORCE_SET_ORIGIN: an axis
   * homing to − spans `[0, travel]`; run envelope.ts `travelBox`). Absent: `[−travel, 0]`.
   */
  readonly travelBox?: { readonly min: Vec3; readonly max: Vec3 }
  /** DF1587: a later tool keeps the first one's Z zero (`ToolReach.sameZero`). */
  readonly sameZero?: boolean
  /**
   * Section resume (hardening M5): the index in `operations` to start at. The operations before
   * it are left out (tools keep their numbers) and the program re-enters safely: spindle off, the
   * operation's tool change (the caller passes `firstToolLoaded: false` to the post: a resume
   * always waits at the tool), spindle on, a rapid to the operation's first point at the
   * clearance height. Doc: docs/modes/run-machine.md#section-resume-m5
   */
  readonly resumeFrom?: number
  /**
   * v0.5 RV10: follow a surface map (docs/modes/run-surface.md#following-the-map): moves below the
   * clearance split and offset by the map relative to each tool run's touch-off spot; `maxRange`
   * is the follow limit (mm). Refused with `run.surfaceMap`.
   */
  readonly heightMap?: { readonly map: HeightMap; readonly maxRange?: number }
  /**
   * An air pass: the program, after the surface map, raised above the stock with the spindle off
   * (docs/modes/run-air-pass.md#program). Refused with `run.airPass`.
   */
  readonly airPass?: AirPassOptions
}

/** What an air pass did, and what its lifted lines hide of the program it stands for. */
export interface AirPassExport extends AirPassSummary {
  /** The original program's lines (the cut), for checks on its text. */
  readonly cutLines: readonly string[]
  /** Findings of the original that depend on the height (`atHeight`). */
  readonly cut: readonly PlanWarning[]
  /**
   * Per tool change that waits: its marker's line (1-based) and the highest Z (mm, above the zero
   * of the tool put in there) up to the next one.
   */
  readonly waits: readonly { readonly line: number; readonly top: number }[]
}

export interface ProgramStats {
  /** Length of all feed moves (mm). */
  readonly cutLength: number
  /** Length of all rapid moves (mm). */
  readonly rapidLength: number
  /** Motion time (the toolpath stats' model, DF220 A7: planner-based with acceleration) plus dwells (s). */
  readonly estimatedSeconds: number
  /** Spindle spin-up dwells, included in `estimatedSeconds` (s). */
  readonly dwellSeconds: number
  /** Tool changes that pause the program (`M0`). */
  readonly toolChanges: number
}

export interface ProgramExport {
  readonly program: MachiningProgram
  /** gCode lines without line ends (what a sender streams). */
  readonly lines: readonly string[]
  /** The file content: LF line ends, final newline. */
  readonly text: string
  readonly stats: ProgramStats
  /** Machine checks (`plan.machine` findings); an error (DF255) refuses `plan.export`. */
  readonly warnings: readonly PlanWarning[]
  /**
   * Per axis the work-zero positions (machine coordinates, soft limits [−travel, 0]) at which the
   * program stays inside the travel (DF90, docs/architecture/grbl.md#export-checks): the offline
   * check before a homed connection gives the actual work zero.
   */
  readonly travelFit: readonly TravelFit[]
  /** DF1587: what each tool run reaches along Z, for the check of a start at a line. */
  readonly toolReach: readonly ToolReach[]
  /**
   * Alpha SF8: how far the cuts go below the stock's bottom (mm); absent when none does, or where
   * the bottom is no plane of the program (a tilted setup, no stock thickness).
   */
  readonly belowStock?: number
  /** With `ExportInput.heightMap`: what the compensation did (RV10). */
  readonly surface?: SurfaceSummary
  /** With `ExportInput.airPass`: the lift and the original's own findings. */
  readonly airPass?: AirPassExport
  /**
   * Hardening DF225 R2, the line map (docs/architecture/grbl.md#line-map-hardening-df225-r2): per
   * line of `lines` the index of the `program` block it was written for (−1: the header, the footer
   * and the post's own lines before a tool-change marker).
   */
  readonly lineBlocks: Int32Array
  /** Per line its move role code (`roleOfCode`; `NO_ROLE` for a line that does not move). */
  readonly lineRoles: Uint8Array
  /** Per line the index of its export operation (`ExportInput.operations`), −1 for none. */
  readonly lineOps: Int32Array
  /**
   * Plan workbench PW7: per line the index of its pass in `passes`, −1 for none (the header,
   * the footer, the post's lines before a tool-change marker, an operation without passes).
   */
  readonly linePasses: Int32Array
  /**
   * PW7: the passes of every export operation in order (those a resume leaves out included, so
   * an index means the same pass in every program of the setup), with their export operation.
   */
  readonly passes: readonly (ExportPass & { readonly op: number })[]
}

/** One axis of `ProgramExport.travelFit`. */
export interface TravelFit {
  readonly axis: 'x' | 'y' | 'z'
  /** The program's extent along the axis (work coordinates, mm). */
  readonly min: number
  readonly max: number
  readonly travel: number
  /** The work zero's machine position must lie in [from, to]; `from > to`: no position fits. */
  readonly from: number
  readonly to: number
  /**
   * Z of a program with several tools (DF1587): each tool's own extent, and the machine positions
   * of its own Z zero. `from`, `to` above are then the first tool's zero at which all of them fit.
   */
  readonly tools?: ToolTravelFit[]
}

/** One tool of `TravelFit.tools`; `stickout` as in the plan. */
export interface ToolTravelFit {
  readonly n: number
  readonly name: string
  readonly stickout?: number
  readonly min: number
  readonly max: number
  readonly from: number
  readonly to: number
}

const EPS = 1e-9
/** An arc with its ends this close (mm) that reads as over half a circle is a sliver. */
const SLIVER_CHORD = 0.002
/** What rounding may add to a half circle of a toolpath, along the arc (mm). */
const OVER_HALF = 0.005

/**
 * The program of one setup, written by the GRBL post. Fails with `post.noMachine` without a
 * machine copy and with `model.invariant` for an empty export or values the post cannot write.
 */
export const exportProgram = (input: ExportInput, opts: PostOptions): AppResult<ProgramExport> =>
  finish(exportingProgram(input, opts))

/** `exportProgram` in pieces (`Stepped`), so that commands are answered in between. */
export function* exportingProgram(
  input: ExportInput,
  opts: PostOptions,
): Stepped<AppResult<ProgramExport>> {
  if (input.machine.isNone())
    return fail('post.noMachine', 'gCode export needs a machine', { where: 'exportProgram' })
  const machine = input.machine.unwrap()
  const built = toMachiningProgram(input, machine)
  if (built.isErr()) return built
  yield
  let program = built.unwrap()
  let surface: SurfaceSummary | undefined
  if (input.heightMap !== undefined) {
    const followed = applyHeightMap(program, input.heightMap.map, {
      ...(input.heightMap.maxRange === undefined ? {} : { maxRange: input.heightMap.maxRange }),
    })
    if (followed.isErr()) return followed
    program = followed.unwrap().program
    surface = followed.unwrap().surface
  }
  const loaded = opts.firstToolLoaded !== false
  const original = program
  let warnings = machineChecks(input, original, machine, loaded)
  yield
  let air: Omit<AirPassExport, 'waits'> | undefined
  let tops: readonly { readonly block: number; readonly top: number }[] = []
  if (input.airPass !== undefined) {
    // the original must be writable as it is: an air pass never hides its errors
    const cut = postGrblMapped(original, opts)
    if (cut.isErr()) return Err(cut.unwrapErr())
    const lifted = liftProgram(original, input.airPass, {
      // the risen surface of a followed map counts as stock
      stockTop: (input.setup.header?.tilt?.top ?? 0) + (surface?.maxDz ?? 0),
      workZeroZ: input.workZero?.[2],
      stickout: (op) => input.operations[op]?.stickout,
      pauses: (b, first) => toolChangePauses(b, first, loaded),
    })
    if (lifted.isErr()) return Err(lifted.unwrapErr())
    const l = lifted.unwrap()
    program = l.program
    tops = l.tops
    air = { ...l.summary, cutLines: cut.unwrap().lines, cut: warnings.filter(atHeight) }
    // what depends on the height is the lifted program's, everything else the original's
    warnings = [
      ...warnings.filter((w) => !atHeight(w)),
      ...machineChecks(input, program, machine, loaded).filter(atHeight),
    ]
    yield
  }
  const posted = postGrblMapped(program, opts)
  if (posted.isErr()) return Err(posted.unwrapErr())
  const turned = overTurnedArc(posted.unwrap().lines, program.units)
  if (turned !== undefined)
    return fail('model.invariant', 'an arc of the program is not the toolpath’s', {
      where: 'exportProgram',
      issues: [turned],
    })
  yield
  const toolReach = toolReaches(input, program, loaded)
  return posted.map(({ lines, block, role }) => ({
    program,
    ...(air === undefined ? {} : { airPass: { ...air, waits: airPassWaits(lines, block, tops) } }),
    ...(surface === undefined ? {} : { surface }),
    lines,
    text: `${lines.join('\n')}\n`,
    lineBlocks: block,
    lineRoles: role,
    lineOps: block.map((k) => (k < 0 ? -1 : (program.blocks[k]?.op ?? -1))),
    linePasses: block.map((k) => (k < 0 ? -1 : (program.blocks[k]?.pass ?? -1))),
    passes: [
      ...exportPasses(input.operations),
      ...(input.laser?.marks ?? []).map((m, k) => ({ ...m.pass, op: input.operations.length + k })),
    ],
    stats: programStats(program, machine, opts, toolChangeLift(input, program, machine)),
    warnings,
    ...belowStock(input),
    travelFit: travelFit(programExtent(program, loaded), machine, toolReach),
    toolReach,
  }))
}

/** The deepest cut below the stock's bottom, a hole's or a profile's breakthrough (alpha SF8). */
function belowStock(input: ExportInput): { belowStock?: number } {
  const { stockThickness, header } = input.setup
  if (stockThickness === undefined || header?.tilt !== undefined) return {}
  let lowest = 0
  for (const op of input.operations)
    for (const pass of op.toolpath.passes)
      for (const m of pass.moves) lowest = Math.min(lowest, m.kind === 'drill' ? m.bottom : m.to[2])
  const below = -stockThickness - lowest
  return below > 1e-3 ? { belowStock: below } : {}
}

/** Findings that depend on how high the program runs at the work zero (`blocksRun` of a run). */
const atHeight = (w: PlanWarning): boolean =>
  w.rule === 'softLimit' || w.rule === 'toolChangeLow' || w.rule === 'laterToolTravel'

/** The stretches of an air pass whose tool change waits, by their marker's line. */
function airPassWaits(
  lines: readonly string[],
  lineBlocks: Int32Array,
  tops: readonly { readonly block: number; readonly top: number }[],
): AirPassExport['waits'] {
  return tops.flatMap(({ block, top }) => {
    const i = lineBlocks.indexOf(block)
    // a tool change that waits has its `M0` on the block's next line (`programToolChanges`)
    return i >= 0 && i + 1 < lines.length && lineBlocks[i + 1] === block
      ? [{ line: i + 1, top }]
      : []
  })
}

/**
 * Toolpaths → blocks: a tool change whenever the tool copy changes (tools numbered by first use),
 * a spindle block when the speed changes, the label comment, then the moves with arc centers as
 * I/J offsets and drill cycles as `drill` blocks (DF225 P1: the post expands them); a position
 * comment before each clone position.
 */
export function toMachiningProgram(
  input: ExportInput,
  machine: Machine,
): AppResult<MachiningProgram> {
  // DF831: a setup that mills nothing is its zeroing tool and the laser's part
  const zeroOnly = input.operations.length === 0 ? input.laser?.zero : undefined
  if (input.operations.length === 0 && zeroOnly === undefined)
    return fail('model.invariant', 'nothing to export', {
      where: 'toMachiningProgram',
      issues: [{ path: ['operations'], rule: 'empty', message: 'no toolpaths to export' }],
    })
  // Clearance: above the stock top and above every toolpath (tool changes and the footer
  // retract to it; a lower one would move down there).
  const clearanceZ = input.setup.clearanceHeight
  let top = -Infinity
  for (const op of input.operations)
    for (const pass of op.toolpath.passes)
      for (const m of pass.moves) top = Math.max(top, m.kind === 'drill' ? m.retract : m.to[2])
  if (!(clearanceZ > 0) || top > clearanceZ + EPS)
    return fail('model.invariant', 'the clearance height is too low', {
      where: 'toMachiningProgram',
      issues: [
        {
          path: ['setup', 'clearanceHeight'],
          rule: 'clearance',
          message: 'must be > 0 and at least the highest toolpath Z',
          params: { clearanceHeight: clearanceZ, top },
        },
      ],
    })
  const speed = speedIssue(input.operations, machine)
  if (speed !== undefined)
    return fail('model.invariant', 'a spindle speed this program cannot have', {
      where: 'toMachiningProgram',
      issues: [speed],
    })
  const units = machine.programUnits
  const blocks: Block[] = []
  const numbers = new Map<string, number>()
  let tool: string | undefined
  let rpm: number | 'off' | undefined
  let pos: Vec3 | undefined
  // DF225 R2: every block carries the index of its operation, motion blocks the move's role;
  // PW7: and its pass (`ExportOperation.passes`), when the operation names them
  let op = 0
  let pass: number | undefined
  let overTurned: Issue | undefined
  const tag = (): { pass?: number } => (pass === undefined ? {} : { pass })
  const push = (raw: Move) => {
    // DF860: the operation's tool caps, the program's last guard (the toolpath holds them already)
    const t = input.operations[op]?.tool
    const cap =
      t === undefined
        ? Infinity
        : moveCap(raw, pos, {
            ...(t.maxFeed === undefined ? {} : { feed: t.maxFeed }),
            ...(t.maxPlunge === undefined ? {} : { plunge: t.maxPlunge }),
          })
    const m: Move =
      raw.kind !== 'rapid' && raw.kind !== 'dwell' && raw.feed > cap ? { ...raw, feed: cap } : raw
    if (m.kind === 'drill') {
      blocks.push({ ...m, op, ...tag() })
      pos = [m.at[0], m.at[1], m.retract]
      return
    }
    if (m.kind === 'rapid') blocks.push({ kind: 'rapid', to: m.to, role: m.role, op, ...tag() })
    else if (m.kind === 'dwell') blocks.push({ kind: 'dwell', seconds: m.seconds, op, ...tag() })
    else if (m.kind === 'line')
      blocks.push({ kind: 'feed', to: m.to, feed: m.feed, role: m.role, op, ...tag() })
    else {
      // The post rejects an arc from an unknown position; toolpaths start with a rapid.
      const [x, y] = pos ?? [Number.NaN, Number.NaN]
      const [cx, cy] = m.center
      // A toolpath's arc turns at most 180° (`ArcMove`). Ends on one point are a sliver, a line:
      // as an arc GRBL would cut the full circle (docs/architecture/grbl.md#output-dialect).
      const over =
        pos === undefined ? 0 : (Math.abs(arcSweep(pos, m)) - Math.PI) * Math.hypot(cx - x, cy - y)
      if (over > OVER_HALF) {
        if (Math.hypot(m.to[0] - x, m.to[1] - y) < SLIVER_CHORD)
          blocks.push({ kind: 'feed', to: m.to, feed: m.feed, role: m.role, op, ...tag() })
        else
          overTurned ??= {
            path: ['operations', op, 'toolpath'],
            rule: 'arcSweep',
            message: `${input.operations[op]?.label ?? ''}: an arc turns more than 180°`,
          }
        pos = m.to
        return
      }
      blocks.push({
        kind: 'arc',
        to: m.to,
        i: cx - x,
        j: cy - y,
        cw: m.cw,
        feed: m.feed,
        role: m.role,
        op,
        ...tag(),
      })
    }
    pos = m.to
  }
  const passBase = passBases(input.operations)
  const resumeFrom = input.resumeFrom ?? 0
  if (
    !Number.isInteger(resumeFrom) ||
    resumeFrom < 0 ||
    (resumeFrom >= input.operations.length && (zeroOnly === undefined || resumeFrom > 0))
  )
    return fail('model.invariant', 'no operation to resume at', {
      where: 'toMachiningProgram',
      issues: [{ path: ['resumeFrom'], rule: 'range', message: 'must name an operation' }],
    })
  // the tool run's Z reference (DF69) is on its first operation; a resume inside a run needs it
  let runTool: string | undefined
  let runZRef: ProgramZRef | undefined
  let runOnPlane: ExportOperation['onPlane']
  for (const [k, operation] of input.operations.entries()) {
    const tp = operation.toolpath
    const n = numbers.get(tp.tool) ?? numbers.size + 1
    numbers.set(tp.tool, n)
    if (tp.tool !== runTool) {
      runTool = tp.tool
      runZRef = operation.zRef
      runOnPlane = operation.onPlane
    }
    // left out before the resume point: only the tool numbers count
    if (k < resumeFrom) continue
    op = k
    const own = operation.passes ?? []
    const passOf = (p: Pass, before: number | undefined): number | undefined => {
      const j = p.passId === undefined ? -1 : own.findIndex((x) => x.id === p.passId)
      return j >= 0 ? passBase[k]! + j : (before ?? (own.length > 0 ? passBase[k]! : undefined))
    }
    // the operation's own lines (label, tool change, spindle) belong to its first pass
    pass = tp.passes[0] === undefined ? undefined : passOf(tp.passes[0], undefined)
    const resume = k === resumeFrom && resumeFrom > 0
    const note = operation.note === undefined ? '' : `: ${operation.note}`
    blocks.push({ kind: 'comment', text: operation.label + note, op, ...tag() })
    if (operation.pauseBefore !== undefined) {
      // docs/modes/onion-skin.md#plan: the spindle starts again after it
      blocks.push({ kind: 'pause', text: operation.pauseBefore, op, ...tag() })
      rpm = undefined
    } else if (resume) blocks.push({ kind: 'spindle', rpm: 'off', op, ...tag() })
    if (tp.tool !== tool || resume) {
      tool = tp.tool
      blocks.push({
        kind: 'toolChange',
        number: n,
        tool: operation.tool,
        ...(runZRef === undefined ? {} : { zRef: runZRef }),
        ...(runOnPlane === undefined ? {} : { onPlane: runOnPlane }),
        ...(operation.place === undefined ? {} : { place: operation.place }),
        op,
        ...tag(),
      })
      rpm = undefined
    }
    // never below minSpeed nor above maxSpeed: the controller's $30/$31 may span a wider PWM
    // range (spindle.controllerMin/MaxSpeed), so GRBL's own clamp would not catch it
    const s = programRpm(tp.spindleSpeed, operation.tool, machine)
    if (s !== rpm) {
      rpm = s
      blocks.push({ kind: 'spindle', rpm, op, ...tag() })
    }
    const opStart = blocks.length
    let position: string | undefined
    for (const tpPass of tp.passes) {
      pass = passOf(tpPass, pass)
      const text =
        tpPass.operationId === undefined ? undefined : operation.positions?.[tpPass.operationId]
      if (text !== undefined && text !== position)
        blocks.push({ kind: 'comment', text, op, ...tag() })
      position = text
      // PW6: a finishing pass's own spindle speed (it starts above the material)
      const ps: number | 'off' | undefined =
        tpPass.spindleSpeed === undefined
          ? rpm
          : programRpm(tpPass.spindleSpeed, operation.tool, machine)
      if (ps !== undefined && ps !== rpm) {
        rpm = ps
        blocks.push({ kind: 'spindle', rpm, op, ...tag() })
      }
      for (const m of tpPass.moves) push(m)
    }
    // re-entry: to the operation's first point at the clearance height, then its own moves
    const first = blocks.slice(opStart).find((b) => b.kind !== 'comment')
    const xy =
      first?.kind === 'drill'
        ? first.at
        : first !== undefined && 'to' in first
          ? first.to
          : undefined
    if (resume && xy !== undefined)
      blocks.splice(opStart, 0, {
        kind: 'rapid',
        to: [xy[0], xy[1], clearanceZ],
        role: 'traverse',
        op,
        ...(first !== undefined && 'pass' in first && first.pass !== undefined
          ? { pass: first.pass }
          : {}),
      })
  }
  if (overTurned !== undefined)
    return fail('model.invariant', 'an arc no toolpath can have', {
      where: 'toMachiningProgram',
      issues: [overTurned],
    })
  if (zeroOnly !== undefined && zeroOnly !== 'leg')
    blocks.push({ kind: 'toolChange', number: 1, tool: zeroOnly, op: 0, pass: 0 })
  if (input.laser !== undefined)
    pushAll(
      blocks,
      laserBlocks(
        input.laser,
        input.operations.length,
        exportPasses(input.operations).length,
        units,
      ),
    )
  return Ok({
    name: input.name,
    ...(input.piece === undefined ? {} : { piece: input.piece }),
    setupName: input.setup.name,
    ...(input.setup.header === undefined
      ? {}
      : {
          setup: {
            ...input.setup.header,
            // DF1588: what lies under the stock is cut; an air pass cuts nothing
            ...(input.setup.header.base === true || input.airPass !== undefined
              ? {}
              : belowStock(input)),
          },
        }),
    units,
    spindleControl: machine.spindle.control,
    clearanceZ,
    toolChangeAt: machine.toolChangeAt(),
    ...(zeroOnly === undefined ? {} : { zeroBy: zeroOnly === 'leg' ? 'leg' : 'tool' }),
    blocks,
  })
}

/** What the program asks for when the tool must be out of the spindle for the laser. */
export const TOOL_OUT_PAUSE = TOOL_OUT_TEXT

/**
 * The laser stretch (DF234 LZ4, docs/architecture/grbl.md#laser-marks): the stops to take the tool
 * out and to mount a module that was off for the milling (DF832), the head change, each mark with its facts as comments, and the change back.
 */
function laserBlocks(l: ExportLaser, op0: number, pass0: number, units: 'mm' | 'in'): Block[] {
  const first = { op: op0, pass: pass0 }
  const out: Block[] = []
  if (l.toolOut)
    out.push({ kind: 'pause', text: TOOL_OUT_PAUSE, lift: true, z: l.travelZ, ...first })
  if (l.moduleOff === true)
    out.push({ kind: 'pause', text: MODULE_ON_TEXT, lift: true, z: l.travelZ, ...first })
  out.push({ kind: 'head', head: 'laser', n: 1, name: l.name, z: l.travelZ, ...first })
  // DF831: the leg's Z0 is the focus itself: no stickout to set
  const text =
    l.zero === 'leg' ? FOCUS_LEG_TEXT : focusComment({ stickout: l.stickout, tool: l.tool }, units)
  out.push({ kind: 'comment', text, ...first })
  l.marks.forEach((m, k) => {
    const at = { op: op0 + k, pass: pass0 + k }
    const percent = Math.round(m.power * 1000) / 10
    out.push({ kind: 'comment', text: m.label, ...at })
    out.push({
      kind: 'comment',
      text: `Laser ${percent}% S${m.s}, ${Math.round(m.speed * 10) / 10} mm/min, ${m.passes} pass${m.passes === 1 ? '' : 'es'}`,
      ...at,
    })
    if (m.fill !== undefined)
      out.push({
        kind: 'comment',
        text: `Fill interval ${Math.round(m.fill.interval * 1000) / 1000} mm, angle ${Math.round(m.fill.angle * 10) / 10} deg`,
        ...at,
      })
    if (m.air !== undefined) out.push({ kind: 'air', on: m.air, ...at })
    for (const p of m.toolpath.passes)
      for (const v of p.moves)
        if (v.kind === 'rapid')
          out.push({
            kind: 'rapid',
            // one travel height for the whole part: Run's Focus here moves every lower one
            to: v.to[2] === m.travelZ ? [v.to[0], v.to[1], l.travelZ] : v.to,
            role: v.role,
            ...at,
          })
        else if (v.kind === 'line')
          out.push({
            kind: 'feed',
            to: v.to,
            feed: v.feed,
            // a fill's overscan is dark (LZ6)
            power: v.role === 'cut' ? m.s : 0,
            role: v.role,
            ...at,
          })
    if (m.air !== undefined) out.push({ kind: 'air', on: 'off', ...at })
  })
  const last = { op: op0 + l.marks.length - 1, pass: pass0 + l.marks.length - 1 }
  out.push({ kind: 'head', head: 'spindle', n: 2, z: l.travelZ, ...last })
  return out
}

/** The index in `ProgramExport.passes` of each export operation's first pass (PW7). */
function passBases(operations: readonly ExportOperation[]): number[] {
  let n = 0
  return operations.map((o) => {
    const base = n
    n += o.passes?.length ?? 0
    return base
  })
}

/** `ProgramExport.passes`: every export operation's passes in order, with their operation. */
function exportPasses(
  operations: readonly ExportOperation[],
): (ExportPass & { readonly op: number })[] {
  return operations.flatMap((o, op) => (o.passes ?? []).map((p) => ({ ...p, op })))
}

/** A tool change of a program as Run reads it: its marker line, the tool and whether it pauses. */
export interface ProgramToolChange {
  /** The marker's line (1-based). */
  readonly line: number
  readonly n: number
  /** The marker's text after the number: the tool's name and facts. */
  readonly name: string
  /** The program waits (`M0`) after the marker. */
  readonly pauses: boolean
  /** DF712: the tool's identity (`spindleToolKey`); absent: none known (a file, a lead-in's). */
  readonly key?: string
  /** DF978: where to touch off on the stock top; absent: another surface, or not known. */
  readonly place?: TouchOffPlace
  /** DF1552: its Z0 surface's level (mm, setup frame, < 0); absent: the stock top, or not known. */
  readonly level?: number
  /**
   * DF1692: the spot it names is on a floor this program cuts whole from this line (1-based) on,
   * clear of every cut of the plan: a run that starts there or before may name it
   * (docs/modes/run-operations.md#a-floor-the-run-has-cut). Absent: none.
   */
  readonly floorLine?: number
}

/**
 * The tool changes of an export from its line map (DF225 R2): a `toolChange` block's first line is
 * its marker, and the block's next line is its `M0` when it pauses
 * (docs/architecture/grbl.md#line-map-hardening-df225-r2).
 */
export function programToolChanges(
  e: Pick<ProgramExport, 'program' | 'lines' | 'lineBlocks'>,
): ProgramToolChange[] {
  const out: ProgramToolChange[] = []
  const opOf = (k: number) => (k < 0 ? undefined : e.program.blocks[k]?.op)
  e.lineBlocks.forEach((k, i) => {
    const b = k < 0 ? undefined : e.program.blocks[k]
    if (b?.kind !== 'toolChange' || e.lineBlocks[i - 1] === k) return
    const from = b.zRef?.at === undefined ? undefined : b.zRef.floorFrom
    const floorLine = from === undefined ? 0 : 1 + e.lineBlocks.findIndex((x) => opOf(x) === from)
    out.push({
      line: i + 1,
      n: b.number,
      name: markerText(e.lines[i] ?? '', b.number),
      pauses: e.lineBlocks[i + 1] === k,
      ...(b.tool.key === undefined ? {} : { key: b.tool.key }),
      ...(b.place === undefined ? {} : { place: b.place }),
      ...(b.zRef === undefined || b.zRef.top ? {} : { level: b.zRef.level }),
      ...(floorLine === 0 ? {} : { floorLine }),
    })
  })
  return out
}

/**
 * docs/modes/surface-finish.md#the-spindle-stays-off: speed 0 (off) is a brush's alone, and a
 * brush is never turned faster than asked because the spindle cannot go that slowly.
 */
function speedIssue(operations: ExportInput['operations'], machine: Machine): Issue | undefined {
  const min = machine.spindle.minSpeed.mapOr(0, (q) => q.canonical)
  for (const [k, { tool, toolpath }] of operations.entries())
    for (const rpm of [toolpath.spindleSpeed, ...toolpath.passes.map((p) => p.spindleSpeed)]) {
      if (rpm === undefined) continue
      const at = { path: ['operations', k, 'spindleSpeed'], params: { spindleSpeed: rpm, min } }
      if (tool.type !== 'brush' && !(rpm > 0))
        return { ...at, rule: 'spindleOff', message: 'only a brush runs with the spindle off' }
      if (tool.type === 'brush' && rpm !== 0 && rpm < min - EPS)
        return { ...at, rule: 'brushSpeed', message: 'the spindle cannot turn a brush this slowly' }
    }
  return undefined
}

/** What the program says for a toolpath's speed: `off` for a brush at 0, else within the range. */
const programRpm = (rpm: number, tool: ProgramTool, machine: Machine): number | 'off' =>
  tool.type === 'brush' && rpm === 0 ? 'off' : clampRpm(rpm, machine)

/** The spindle speed within the machine's usable range (library.md#machine). */
function clampRpm(rpm: number, machine: Machine): number {
  const min = machine.spindle.minSpeed.mapOr(0, (q) => q.canonical)
  return Math.min(machine.spindle.maxSpeed.canonical, Math.max(min, rpm))
}

// ── Walking the program ───────────────────────────────────────────────────────────────────

/**
 * Whether a tool change pauses (`M0`): every one but the first, and the first when it is not
 * loaded or its Z reference is not the up face (DF69, docs/modes/z-reference.md#exported-gcode).
 */
export function toolChangePauses(
  b: Extract<Block, { kind: 'toolChange' }>,
  first: boolean,
  firstToolLoaded: boolean,
): boolean {
  return !first || !firstToolLoaded || (b.zRef !== undefined && !b.zRef.top)
}

type Motion = MotionBlock
/** What an arc's length and bounds depend on. */
type ArcGeometry = Pick<Extract<Block, { kind: 'arc' }>, 'to' | 'i' | 'j' | 'cw'>

/** Position per axis; undefined = unknown (program start, after a tool-change pause). */
type Pos = [number | undefined, number | undefined, number | undefined]

/**
 * Calls `visit` for every motion block with the position before it, as the post writes the
 * program: Z at clearance after the header and after a tool-change pause, X and Y unknown; a
 * `drill` block as the blocks of its expansion (`drillBlocks`, DF225 P1).
 *
 * `assumed` (the planner-based estimate, DF220 A7, plan-v0.1.md#time-estimate): where the
 * operator left the tool in place of unknown: the program starts at the work zero (Z0, X0 Y0)
 * and rises to the clearance height; after a tool-change pause the tool is at Z0 of its Z
 * reference (`zRef.level`, else 0) where the program left it (the touch-off spot after DF69's
 * rapid) and rises to the clearance height. `assumed.lift` (the DF220 A7 follow-up): the work Z
 * the `G53` lift before a pause reaches with the tool of export operation `op` (the outgoing
 * tool's last move, the incoming tool's at a first tool change), visited as a rapid up from the
 * spot; undefined = not timed. `assumed.pause` is called at each pause (the machine stops).
 */
function walk(
  p: MachiningProgram,
  firstToolLoaded: boolean,
  visit: (from: Pos, b: Motion | { kind: 'clearance'; to: Vec3 }) => void,
  onBlock?: (b: Block) => void,
  assumed?: {
    readonly lift?: (op: number) => number | undefined
    readonly pause?: () => void
  },
): void {
  let pos: Pos = [undefined, undefined, p.clearanceZ]
  /** The export operation of the last motion block (the tool in the spindle). */
  let lastOp: number | undefined
  /** From where the operator zeroed Z (`assumed`): up to the clearance height. */
  const rise = (x: number, y: number, z: number) => {
    pos = [x, y, z]
    visit(pos, { kind: 'clearance', to: [x, y, p.clearanceZ] })
    pos = [x, y, p.clearanceZ]
  }
  if (assumed) rise(0, 0, 0)
  let loaded = false
  const go = (b: Motion) => {
    visit(pos, b)
    pos = [...b.to]
    lastOp = b.op
  }
  // DF234 LZ4: from a head change on, never lower than the height it keeps
  let top = p.clearanceZ
  const clearance = () => {
    const to: Vec3 = [pos[0] ?? Number.NaN, pos[1] ?? Number.NaN, top]
    visit(pos, { kind: 'clearance', to })
    pos = [pos[0], pos[1], top]
  }
  for (const b of p.blocks) {
    onBlock?.(b)
    if (b.kind === 'rapid' || b.kind === 'feed' || b.kind === 'arc') go(b)
    else if (b.kind === 'drill') drillBlocks(b, p.units).forEach(go)
    // the plan's own stop: up to the clearance height and back to the same spot
    else if (b.kind === 'pause') {
      clearance()
      assumed?.pause?.()
    } else if (b.kind === 'head') {
      top = Math.max(top, b.z)
      clearance()
      assumed?.pause?.()
    } else if (b.kind === 'toolChange') {
      const first = !loaded
      loaded = true
      if (!first) clearance()
      if (toolChangePauses(b, first, firstToolLoaded)) {
        const outgoing = first ? b.op : lastOp
        // DF69: the rapid to the touch-off spot before the pause
        if (b.zRef?.at !== undefined)
          go({
            kind: 'rapid',
            to: [b.zRef.at[0], b.zRef.at[1], p.clearanceZ],
            role: 'traverse',
            op: b.op ?? -1,
          })
        if (assumed && pos[0] !== undefined && pos[1] !== undefined) {
          // DF169's `G53 G0 Z…` up to the tool-change position, then the pause
          const z = outgoing !== undefined && outgoing >= 0 ? assumed.lift?.(outgoing) : undefined
          if (z !== undefined && outgoing !== undefined)
            go({ kind: 'rapid', to: [pos[0], pos[1], z], role: 'retract', op: outgoing })
          assumed.pause?.()
          rise(pos[0], pos[1], b.zRef?.level ?? 0)
        } else pos = [undefined, undefined, p.clearanceZ]
      }
    }
  }
  clearance()
}

const known = (p: Pos): p is [number, number, number] => p.every((v) => v !== undefined)

function arcLength(from: Vec3, b: ArcGeometry): number {
  const center: [number, number] = [from[0] + b.i, from[1] + b.j]
  const r = Math.hypot(b.i, b.j)
  const full = b.to[0] === from[0] && b.to[1] === from[1]
  const s = full ? 2 * Math.PI : Math.abs(arcSweep(from, { ...b, center }))
  return Math.hypot(r * s, b.to[2] - from[2])
}

/**
 * Lengths and time like the toolpath stats, plus the dwells (spin-up, touch spots). Lengths and the time without
 * acceleration (rapids at the slowest axis' max rate) leave out moves from an unknown position;
 * with the machine's acceleration the time is `plannerSeconds` (DF220 A7).
 */
export function programStats(
  p: MachiningProgram,
  machine: Machine,
  opts: PostOptions,
  lift?: (op: number) => number | undefined,
): ProgramStats {
  const rate: Vec3 = [
    machine.maxFeedRate.x.canonical,
    machine.maxFeedRate.y.canonical,
    machine.maxFeedRate.z.canonical,
  ]
  let cut = 0
  let rapid = 0
  let seconds = 0
  let dwell = 0
  let toolChanges = 0
  const firstToolLoaded = opts.firstToolLoaded !== false
  const spin = p.spindleControl === 'gcode' ? (opts.spinUpSeconds ?? DEFAULT_SPIN_UP_SECONDS) : 0
  let loaded = false
  walk(
    p,
    firstToolLoaded,
    (from, b) => {
      if (b.kind === 'rapid' || b.kind === 'clearance') {
        // NaN in `to`: an unknown axis the move keeps (clearance before X/Y are known).
        const d: number[] = []
        for (let k = 0; k < 3; k++) {
          const a = from[k]
          if (Number.isNaN(b.to[k])) d.push(0)
          else if (a === undefined) return
          else d.push(b.to[k]! - a)
        }
        rapid += Math.hypot(...d)
        seconds += Math.max(...d.map((v, k) => Math.abs(v) / rate[k]!)) * 60
        return
      }
      if (!known(from)) return
      const len =
        b.kind === 'arc'
          ? arcLength(from, b)
          : Math.hypot(b.to[0] - from[0], b.to[1] - from[1], b.to[2] - from[2])
      cut += len
      seconds += (len / b.feed) * 60
    },
    (b) => {
      if (b.kind === 'spindle' && b.rpm !== 'off') dwell += spin
      // DF1359: a touch spot's own
      if (b.kind === 'dwell') dwell += b.seconds
      if (b.kind === 'toolChange') {
        if (toolChangePauses(b, !loaded, firstToolLoaded)) toolChanges++
        loaded = true
      }
    },
  )
  const planner = machinePlanner(machine)
  if (planner !== undefined) seconds = plannerSeconds(p, firstToolLoaded, rate, planner, lift)
  return {
    cutLength: cut,
    rapidLength: rapid,
    estimatedSeconds: seconds + dwell,
    dwellSeconds: dwell,
    toolChanges,
  }
}

/** Blocks that empty the planner. */
const STOPS: ReadonlySet<Block['kind']> = new Set([
  'spindle',
  'toolChange',
  'pause',
  'head',
  'air',
  'dwell',
])

/**
 * The program's motion time with GRBL's planner (DF220 A7, plan-v0.1.md#time-estimate): every
 * move from where the operator left the tool (`walk`'s `assumed`); the planner empties at each
 * spindle block (`M3`/`M5` and the spin-up dwell wait for it), tool change and pause. The `G53`
 * lift to the tool-change position is timed up to `lift`'s work Z (`toolChangeLift`), else not.
 */
function plannerSeconds(
  p: MachiningProgram,
  firstToolLoaded: boolean,
  rate: Vec3,
  planner: PlannerSettings,
  lift?: (op: number) => number | undefined,
): number {
  const timer = new PlannerTimer(rate, planner)
  walk(
    p,
    firstToolLoaded,
    (from, b) => {
      if (!known(from)) return timer.stop()
      if (b.kind === 'arc') timer.arc(from, b.to, [from[0] + b.i, from[1] + b.j], b.cw, b.feed)
      else timer.line(from, b.to, b.kind === 'feed' ? b.feed : undefined)
    },
    (b) => {
      if (STOPS.has(b.kind)) timer.stop()
    },
    { ...(lift === undefined ? {} : { lift }), pause: () => timer.stop() },
  )
  timer.stop()
  return timer.total
}

/**
 * Where the `G53` lift before a tool-change pause takes the tool, in work Z (DF220 A7 follow-up,
 * plan-v0.1.md#time-estimate), by export operation: the Z headroom estimate's tip at Z home
 * (`tipAtHome`, from `noseToTable`, the spoilboard, the setup's stock thickness and the
 * operation's stickout) plus how far the tool-change Z is below the top of the travel. Undefined
 * without those fields (the lift is then not timed); a live work zero is not used, so Plan and
 * Run show the same estimate.
 */
export function toolChangeLift(
  input: ExportInput,
  p: MachiningProgram,
  machine: Machine,
): ((op: number) => number | undefined) | undefined {
  const stock = input.setup.stockThickness
  const at = p.toolChangeAt
  if (stock === undefined || at === undefined || machine.noseToTable.isNone()) return undefined
  const top = -machine.pullOff.mapOr(1, (q) => q.canonical)
  return (op) => {
    const stickout = input.operations[op]?.stickout
    if (stickout === undefined) return undefined
    const tip = tipAtHome(machine, stock, stickout)
    return tip === undefined ? undefined : tip + (at.z - top)
  }
}

// ── Machine checks ────────────────────────────────────────────────────────────────────────

const AXES = ['x', 'y', 'z'] as const

/**
 * `plan.machine` warnings (docs/architecture/grbl.md#export-checks): feed rates against the
 * max feed rate of every axis a move moves, spindle speeds against the spindle range, the
 * program's extent against the travel (an error past it, DF255; `plan.export` refuses), with `workZero` its machine positions against the
 * soft limits [−travel, 0] (GRBL's default homing direction), and with the stock thickness the Z
 * headroom per tool (DF68).
 */
export function machineChecks(
  input: ExportInput,
  p: MachiningProgram,
  machine: Machine,
  firstToolLoaded = true,
): PlanWarning[] {
  const out: PlanWarning[] = []
  const warn = (w: Omit<PlanWarning, 'code' | 'severity'>) =>
    out.push({ code: 'plan.machine', severity: 'warning', ...w })
  // a resumed program (M5) checks only the operations it runs
  const ops = input.operations.slice(input.resumeFrom ?? 0)

  // Spindle range and feed rates per operation.
  const min = machine.spindle.minSpeed.mapOr(0, (q) => q.canonical)
  const max = machine.spindle.maxSpeed.canonical
  for (const op of ops) {
    const id = op.toolpath.planOperationId
    const rpm = op.toolpath.spindleSpeed
    if (op.tool.type === 'brush' && rpm === 0) continue
    if (rpm < min - EPS || rpm > max + EPS)
      warn({
        planOperationId: id,
        field: 'spindleSpeed',
        rule: 'spindleRange',
        message: 'spindle speed is outside the spindle range (GRBL clamps silently)',
        params: { spindleSpeed: rpm, min, max },
      })
  }
  out.push(
    ...moveFeedFindings(
      [...ops, ...(input.laser?.marks ?? [])].map((o) => o.toolpath),
      machine,
    ),
  )

  // Extent and soft limits.
  const { lo, hi, zLo, zHi } = programExtent(p, firstToolLoaded)
  const spans = ops.map((op) => ({ op, ...toolpathSpan(op.toolpath) }))
  AXES.forEach((axis, k) => {
    const travel = machine.travel[axis].canonical
    const size = hi[k]! - lo[k]!
    if (!Number.isFinite(size)) return
    const usable = machine.usableTravel(axis)
    if (size > travel + EPS) {
      const alone = spanHint(spans, k, travel, 'travel')
      // DF255: no work zero fits a program longer than the travel: an error (plan.export refuses)
      out.push({
        code: 'plan.machine',
        severity: 'error',
        field: 'machine',
        rule: 'travel',
        message: `the program spans more than the ${axis.toUpperCase()} travel${alone.text}`,
        params: { axis, size, travel, ...alone.params },
      })
    }
    // v0.5 RV7: the marked work area less its margin (docs/modes/run.md#work-area-rv7)
    else if (size > usable + EPS) {
      const alone = spanHint(spans, k, usable, 'work area')
      warn({
        field: 'machine',
        rule: 'workArea',
        message: `the program spans more than the ${axis.toUpperCase()} work area${alone.text}`,
        params: { axis, size, travel, workArea: usable, ...alone.params },
      })
    }
    const zero = input.workZero?.[k]
    if (zero === undefined) return
    const from = zero + (k === 2 ? zLo : lo[k]!)
    const to = zero + (k === 2 ? zHi : hi[k]!)
    if (!Number.isFinite(from - to)) return
    const lowest = input.travelBox?.min[k] ?? -travel
    const highest = input.travelBox?.max[k] ?? 0
    // DF259: the same window Plan's clip assumes (envelope.ts programWindow), read as the zero's move
    const fit = zeroFit([lowest, highest], zero, from - zero, to - zero)
    if (fit.shift !== 0) {
      // DF176: no work zero helps an operation longer than the travel
      const alone = spanHint(spans, k, travel, 'travel')
      warn({
        field: 'machine',
        rule: 'softLimit',
        message: `the program leaves the ${axis.toUpperCase()} soft limits at this work zero${fitText(axis, fit)}${alone.text}`,
        params: {
          axis,
          min: from,
          max: to,
          travel,
          rangeMin: lowest,
          rangeMax: highest,
          span: fit.span,
          ...(fit.shift === undefined ? {} : { shift: fit.shift }),
          ...alone.params,
        },
      })
    }
  })
  // DF1587: the later tools' Z, which the first one's zero says only with the stickouts
  out.push(
    ...laterToolFindings(
      toolReaches(input, p, firstToolLoaded),
      [input.travelBox?.min[2] ?? -machine.travel.z.canonical, input.travelBox?.max[2] ?? 0],
      input.workZero?.[2],
    ),
  )
  // DF198 SP3: the toolpaths, and the touch-off spots the program rapids to, against the reach
  // of a placed stock, without a connection
  const placed = input.setup.placement
  if (placed !== undefined) {
    const spots = touchOffSpots(p, input.resumeFrom ?? 0, firstToolLoaded)
    out.push(
      ...toolpathReachFindings(
        machine,
        { id: input.setup.id ?? '', placement: placed.at },
        placed.zero,
        spans.map((s, k) => {
          const touchOff = spots.get(k)
          return {
            planOperationId: s.op.toolpath.planOperationId,
            label: s.op.label,
            lo: s.lo,
            hi: s.hi,
            ...(touchOff && { touchOff }),
          }
        }),
      ),
    )
  }
  // DF169: the tool-change position never lower than the clearance at this work zero (G53)
  const lift = p.toolChangeAt?.z
  const zeroZ = input.workZero?.[2]
  let firstTool = true
  const pausing = p.blocks.some((b) => {
    if (b.kind !== 'toolChange') return false
    const pauses = toolChangePauses(b, firstTool, firstToolLoaded)
    firstTool = false
    return pauses
  })
  if (pausing && lift !== undefined && zeroZ !== undefined && lift < zeroZ + p.clearanceZ - EPS)
    warn({
      field: 'machine',
      rule: 'toolChangeLow',
      message:
        'the tool-change height is below the clearance height at this work zero: tool changes would move down; raise it in Machine settings',
      params: { axis: 'z', toolChangeZ: lift, clearanceZ: zeroZ + p.clearanceZ },
    })
  out.push(...zHeadroomChecks(input, p, machine))
  return out
}

/**
 * DF198 SP3 follow-up: the touch-off spot (`zRef.at`, WCS) the program rapids to before an
 * operation, by its index among the operations run (after `resumeFrom`): read from the program's
 * tool changes that pause (`toolChangePauses`) and have a Z reference, by their `op` (DF225 P1;
 * a block without `op` names none).
 */
function touchOffSpots(
  p: MachiningProgram,
  resumeFrom: number,
  firstToolLoaded: boolean,
): Map<number, readonly [number, number]> {
  const out = new Map<number, readonly [number, number]>()
  let first = true
  for (const b of p.blocks) {
    if (b.kind !== 'toolChange') continue
    if (
      b.zRef?.at !== undefined &&
      b.op !== undefined &&
      toolChangePauses(b, first, firstToolLoaded)
    )
      out.set(b.op - resumeFrom, b.zRef.at)
    first = false
  }
  return out
}

/**
 * The program's extent per axis (work coordinates), and the Z extent while the first Z zero holds:
 * until the first tool change that pauses (the user re-zeroes Z for the new tool's length).
 */
function programExtent(
  p: MachiningProgram,
  firstToolLoaded: boolean,
): { lo: number[]; hi: number[]; zLo: number; zHi: number } {
  const lo = [Infinity, Infinity, p.clearanceZ]
  const hi = [-Infinity, -Infinity, p.clearanceZ]
  const head = p.blocks.find((b) => b.kind === 'toolChange')
  // a first tool that pauses (not loaded, or its Z0 off the up face, DF69): Z is zeroed again
  let zeroKnown = head === undefined || !toolChangePauses(head, true, firstToolLoaded)
  let zLo = zeroKnown ? p.clearanceZ : Infinity
  let zHi = zeroKnown ? p.clearanceZ : -Infinity
  let tools = 0
  walk(
    p,
    firstToolLoaded,
    (from, b) => {
      const pts = b.kind === 'arc' && known(from) ? arcBounds(from, b) : [b.to]
      for (const q of pts)
        q.forEach((v, k) => {
          if (Number.isNaN(v)) return
          lo[k] = Math.min(lo[k]!, v)
          hi[k] = Math.max(hi[k]!, v)
          if (k === 2 && zeroKnown) {
            zLo = Math.min(zLo, v)
            zHi = Math.max(zHi, v)
          }
        })
    },
    (b) => {
      if (b.kind === 'toolChange' && ++tools > 1) zeroKnown = false
    },
  )
  return { lo, hi, zLo, zHi }
}

/** DF1587: every tool run of the program with its Z extent; none for one without tool changes. */
function toolReaches(
  input: ExportInput,
  p: MachiningProgram,
  firstToolLoaded: boolean,
): ToolReach[] {
  const out: { -readonly [K in keyof ToolReach]: ToolReach[K] }[] = []
  const add = (z: number) => {
    const t = out.at(-1)
    if (t === undefined || Number.isNaN(z)) return
    t.min = Math.min(t.min, z)
    t.max = Math.max(t.max, z)
  }
  walk(
    p,
    firstToolLoaded,
    (_from, b) => add(b.to[2]),
    (b) => {
      if (b.kind !== 'toolChange') return
      const own = b.op === undefined ? undefined : input.operations[b.op]
      out.push({
        op: b.op ?? -1,
        ...(own === undefined ? {} : { planOperationId: own.toolpath.planOperationId }),
        n: b.number,
        name: b.tool.name,
        ...(own?.stickout === undefined ? {} : { stickout: own.stickout }),
        ...(input.sameZero === true ? { sameZero: true as const } : {}),
        waits: toolChangePauses(b, out.length === 0, firstToolLoaded),
        min: p.clearanceZ,
        max: p.clearanceZ,
      })
    },
  )
  return out
}

const mm2 = (v: number): string => String(Math.round(v * 100) / 100)

/** DF259: the zero's move a soft-limit finding names ("move the X zero 0.65 mm left"). */
function fitText(axis: string, fit: ZeroFit): string {
  const A = axis.toUpperCase()
  const need = `: ${A} needs ${mm2(fit.span)} of ${mm2(fit.room)} mm`
  if (fit.shift === undefined) return need
  const ways = { x: ['left', 'right'], y: ['to the front', 'to the back'], z: ['down', 'up'] }
  const way = ways[axis as 'x' | 'y' | 'z'][fit.shift < 0 ? 0 : 1]
  return `${need}; move the ${A} zero ${mm2(Math.abs(fit.shift))} mm ${way}`
}

/**
 * DF176: the longest operation that alone spans more than `limit` along axis `k` (0 X, 1 Y), by
 * how much, and for a facing the overshoot that fits it (rounded down) or a larger tool.
 */
function spanHint(
  spans: readonly { op: ExportOperation; lo: number[]; hi: number[]; along?: 0 | 1 }[],
  k: number,
  limit: number,
  what: string,
): { text: string; params: Record<string, number | string> } {
  if (k > 1) return { text: '', params: {} }
  let worst: (typeof spans)[number] | undefined
  let size = limit + 1e-6
  for (const s of spans) {
    const d = s.hi[k]! - s.lo[k]!
    if (d > size) {
      size = d
      worst = s
    }
  }
  if (worst === undefined) return { text: '', params: {} }
  const excess = size - limit
  const axis = AXES[k]!.toUpperCase()
  let text = `: ${worst.op.label} alone spans ${axis} ${mm2(size)} mm, ${mm2(excess)} mm more than the ${mm2(limit)} mm ${what}`
  const params: Record<string, number | string> = {
    planOperationId: worst.op.toolpath.planOperationId,
    operation: worst.op.label,
    operationSize: size,
    excess,
  }
  const f = worst.op.facing
  if (f !== undefined) {
    const hint = overshootHint(f, worst.along === k, excess)
    Object.assign(params, hint.params)
    text += hint.text
  }
  return { text, params }
}

/**
 * Per axis the window of work-zero machine positions that keep the program inside the soft
 * limits [−travel, 0] (DF90): zero + min ≥ −travel and zero + max ≤ 0. Z uses the extent of the
 * first Z zero, the program's whole Z extent when that is unknown; with several tools the window
 * keeps all of them inside, by the plan's stickouts (DF1587).
 */
function travelFit(
  e: { lo: number[]; hi: number[]; zLo: number; zHi: number },
  machine: Machine,
  tools: readonly ToolReach[],
): TravelFit[] {
  const out: TravelFit[] = []
  AXES.forEach((axis, k) => {
    const zKnown = k === 2 && Number.isFinite(e.zHi - e.zLo)
    const min = zKnown ? e.zLo : e.lo[k]!
    const max = zKnown ? e.zHi : e.hi[k]!
    if (!Number.isFinite(max - min)) return
    const travel = machine.travel[axis].canonical
    const own = (t: { min: number; max: number }) => ({ from: -travel - t.min, to: -t.max })
    if (k < 2 || tools.length < 2) {
      out.push({ axis, min, max, travel, ...own({ min, max }) })
      return
    }
    // a tool that comes back is one entry
    const each = new Map<number, ToolReach>()
    for (const t of tools) {
      const had = each.get(t.n) ?? t
      each.set(t.n, { ...had, min: Math.min(had.min, t.min), max: Math.max(had.max, t.max) })
    }
    out.push({
      axis,
      min: e.lo[k]!,
      max: e.hi[k]!,
      travel,
      ...zeroWindow(tools, [-travel, 0]),
      tools: [...each.values()].map((t) => ({
        n: t.n,
        name: t.name,
        ...(t.stickout === undefined ? {} : { stickout: t.stickout }),
        min: t.min,
        max: t.max,
        ...own(t),
      })),
    })
  })
  return out
}

/**
 * The Z headroom per tool (DF68): the program's top is its clearance Z (the post requires every
 * toolpath below it), the lowest Z per tool comes from the toolpaths. Only with the stock
 * thickness; `zHeadroomUnknown` when the machine lacks a field.
 */
function zHeadroomChecks(input: ExportInput, p: MachiningProgram, machine: Machine): PlanWarning[] {
  const stockThickness = input.setup.stockThickness
  if (stockThickness === undefined) return []
  const tools = headroomTools(
    input.operations.flatMap((op): ZHeadroomTool[] => {
      if (op.stickout === undefined) return []
      const zMin = lowestZ(op.toolpath)
      return [
        {
          planOperationId: op.toolpath.planOperationId,
          toolName: op.tool.name,
          stickout: op.stickout,
          ...(op.recommendedStickout === undefined
            ? {}
            : { recommendedStickout: op.recommendedStickout }),
          ...(Number.isFinite(zMin) ? { zMin } : {}),
        },
      ]
    }),
  )
  const unknown = zHeadroomUnknown(machine)
  return [
    ...zHeadroomFindings(machine, {
      setupId: input.setup.id ?? '',
      clearance: p.clearanceZ,
      stockThickness,
      tools,
    }),
    ...(unknown === undefined ? [] : [unknown]),
  ]
}
