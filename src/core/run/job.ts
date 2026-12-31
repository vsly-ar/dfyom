/**
 * The run job (`run.job.start { planId, setupId? }`): checks, export of the setup's program with the
 * connected G54, the soft-limit refusal, streaming on the machine host with progress, and the
 * job's pause (a feed hold confirmed at `Hold:0`, DF82) and abort mapping. One job per setup: the
 * result names the next setup, which the setup-change prompt runs after re-fixturing (task E2).
 * `from` resumes at an operation's start (hardening M5); the job tells the machine port its plan and setup for the status (M7).
 * `file` runs an external gCode file instead of a plan (DF93): read, prepared and checked here.
 * `fromLine` starts a plan's or a file's program at a line after a generated lead-in (DF129 RC2).
 * Doc: docs/modes/run-v0.1.md#run-job, docs/modes/plan-v0.2.md#implementation-task-e2,
 * docs/modes/run-machine.md#section-resume-m5, docs/modes/run.md#run-an-external-g-code-file-df93,
 * docs/modes/run-recovery.md#start-from-a-line
 */
import { refuseStockShape } from '../plan/stock-gate'
import { z } from 'zod'
import { Err, fail, Ok, type AppResult, type AsyncAppResult } from '../../shared/result'
import type { JobContext, Services, Source } from '../commands/context'
import { defineAsyncQuery, defineCommand } from '../commands/define'
import { PlanWarningSchema, type PlanWarning } from '../plan/checks'
import {
  OPERATION_OR_PASS_PATTERN,
  PlanIdSchema,
  PlanRecordIdSchema,
  type PlanDTO,
  type SetupDTO,
} from '../plan/plan.dto'
import { setupAlignment } from '../plan/alignment'
import { awaitMachinedDoc } from '../plan/left-out'
import { findPlanDTO, loadPlan, loadPlanDTO, snapshotById, type LoadedPlan } from '../plan/plan'
import { setupZeroCorner } from '../toolpath/wcs'
import { machineKeyOf } from './machine-key'
import { simulationLayoutOf, tiltedLayoutOf } from './sim/plan-setup'
import { changedFields } from '../commands/apply'
import { chooseSetup, setupDirection, setupRotation } from '../plan/setups'
import { checkAllowed, statusError } from '../plan/status'
import type { MachineValuesDTO } from '../library/machine.dto'
import { Machine, type ToolChangeAt } from '../library/machine'
import {
  headAt,
  headChanges,
  looksLikeLaserFile,
  parseHeadChange,
  type HeadChangeAt,
} from '../post/grbl/head-change'
import { laserGeometry, runLaser } from './laser-switch'
import { laserStretches } from './laser-stretch'
import { laserFromDTO } from '../library/laser'
import { isLaserMode, LASER_MODE_REFUSAL, settingsCheck } from './settings-check'
import { programOutline } from './outline-trace'
import { readOnce } from './program-reads'
import type { ProjectDoc } from '../project/document'
import { programToolChanges, TOOL_OUT_PAUSE, type ProgramExport } from '../post/export'
import {
  connectedTravelBox,
  exportPlan,
  type PlanExport,
  type PlanExportOptions,
} from '../post/plan-export'
import { laterToolsFrom } from '../post/later-tools'
import { openWarningsAfter, OpenWarningsSchema } from '../post/open-warnings'
import { inOneMode } from '../toolpath/cache'
import { changedMeanwhile, watchChanges, type Changed } from './changed-meanwhile'
import type { AppError } from '../../shared/errors/app-error'
import { systemTimers } from '../commands/context'
import { NOT_STARTED } from './not-started'
import { startZero, type StartZero } from './zero-level'
import {
  cutOtherwise,
  cutsUnsure,
  madeCuts,
  madeFacts,
  ranToEnd,
  sameAgain,
  type MadeCut,
} from './cut-here'
import { recordFor } from './cut-ledger'
import { FirstToolSchema, firstToolOf } from './zero-tool'
import { NOTHING_PROVEN } from '../plan/earlier-cuts'
import { continuesAt, earlierCuts, recordedMoves, stoppedAt, type ProvenCuts } from './earlier-cuts'
import { editedCuts, finishedCuts } from './edited-cuts'
import { sameMovesNow } from './moves-now'
import { allCutKeys } from '../plan/cut-keys'
import { surfaceMapZero } from './surface-probe'
import { cutIds, cutTest } from '../plan/cut'
import { machiningDTO } from '../plan/passes/roughing'
import { noWorkOffset } from './work-offset'
import type { Vec3 } from '../toolpath/model'
import { cutZero, zeroMoved, ZeroMovedSchema, zeroMovedSince, type ZeroMoved } from './zero-moved'
import { aidName, planOpLabel, UNKNOWN_OPERATION } from '../plan/labels'
import { passOperation } from '../plan/passes/sections'
import { zeroLevelAt, type SenderProgram } from './grbl/sender'
import type { LaserPart } from './laser-aim'
import { RunSummarySchema } from './host/protocol'
import { DEFAULT_SPIN_UP_SECONDS } from '../post/grbl/post'
import { machineTopZ } from './goto'
import { AIR_PASS_TOP_MARGIN } from '../post/air-pass'
import {
  FILE_SPIN_UP_SECONDS,
  programHash,
  resumeLineOf,
  resumePoints,
  cutsWithin,
  levelZFrom,
  operationBounds,
  resumeProgram,
  scanProgram,
  type ResumedProgram,
} from './recovery'
import { nearStop } from './near-stop'
import { alignmentGate, goesOnWithRun } from './alignment'
import { isRunPlan, runPlanHash } from './plan-hash'
import { planRecordOf, recordKey, type OperationRecord } from './operation-record'
import type { RanMoves } from './ran-moves'
import { cutPassNewPiece } from '../plan/passes/cut-pass'
import {
  markedCutKnown,
  markedCutUnits,
  pieceFacts,
  PieceSchema,
  pieceUnknown,
  streamedIds,
  type Piece,
} from './piece'
import { operationEndAt } from './operations'
import { holdsTool } from './spindle-tool'
import { liftFile, surveyAirPass, type AirPassFile } from './air-pass-file'
import { linePlace, planFeatures, programCopies } from './places'
import { streamedLine, type RunOrigin } from './interruption'
import type {
  FileJobAbout,
  JobAbout,
  JobListener,
  MachineService,
  RunningJob,
  RunPlan,
  RunStatus,
} from './service'
import { envelopeOf, travelFrame, travelRange, type Envelope } from './grbl/envelope'
import {
  fileNameOf,
  GCODE_RUN_EXTENSIONS,
  isRunnableGcodeFileName,
  prepareGcodeFile,
  type PreparedGcodeFile,
} from './gcode-file'
import { fileSoftLimits } from './program-travel'

/** `file` of `run.job.start` / `run.job.check` (docs/modes/run.md#run-an-external-g-code-file-df93). */
const FileArg = z
  .string()
  .max(1000)
  .optional()
  .describe(`Absolute path of a gCode file (${GCODE_RUN_EXTENSIONS.join(' ')}) instead of a plan`)

/**
 * `fromLine` of `run.job.start` / `run.job.check` (docs/modes/run-recovery.md#start-from-a-line).
 * No `minimum` (the tools/list budget): `resumeProgram` refuses a line outside the program.
 */
const FromLineArg = z.number().int().optional()

/**
 * v0.5 RV10: `surfaceMap` of `run.job.start` / `run.job.check`: the setup's stock map to follow
 * (docs/modes/run-surface.md#following-the-map); plan runs only. The argument is `unknown` in the
 * tool schema (the tools/list budget: the grid's schema cost about 1 000 characters) and parsed
 * here (`input.malformed`).
 */
const SurfaceMapArg = z.unknown().optional()
const SurfaceMapSchema = z
  .object({
    setupId: z.string().exactOptional(),
    origin: z.tuple([z.number(), z.number()]),
    spacing: z.tuple([z.number(), z.number()]),
    cols: z.number().int(),
    rows: z.number().int(),
    z: z.array(z.number().nullable()),
    skipped: z.array(z.number().int()).exactOptional(),
    workZero: z.tuple([z.number(), z.number()]),
    maxRange: z.number().exactOptional(),
  })
  .strict()

/**
 * The map for the export once it parses and belongs to this run (`surfaceMapZero`), or none. SO6:
 * a quick cut (the scratch) has no setup id (the map's own is taken) and its check may have no
 * live work zero (`undefined`: not checked; its start always has one).
 */
export function followMap(
  arg: unknown,
  setupId: string | undefined,
  workZero: readonly [number, number, number] | undefined,
): AppResult<{ heightMap?: NonNullable<PlanExportOptions['heightMap']> }> {
  if (arg === undefined) return Ok({})
  const parsed = SurfaceMapSchema.safeParse(arg)
  if (!parsed.success)
    return fail('input.malformed', 'surfaceMap is not a surface map', {
      where: 'followMap',
      issues: parsed.error.issues.map((i) => ({
        path: ['surfaceMap', ...i.path.map((k) => (typeof k === 'symbol' ? String(k) : k))],
        rule: 'schema',
        message: i.message,
      })),
    })
  const map = parsed.data
  if (workZero !== undefined) {
    const zero = surfaceMapZero(map, setupId ?? map.setupId ?? '', workZero)
    if (zero.isErr()) return zero
  }
  const { maxRange, setupId: _s, ...grid } = map
  return Ok({ heightMap: { map: grid, ...(maxRange === undefined ? {} : { maxRange }) } })
}

/** RV10: a gCode file is never followed (Q227: plan programs only). */
function noFileMap(map: unknown, where: string): AppResult<void> {
  if (map === undefined) return Ok(undefined)
  const message = 'A surface map is followed by plan programs only, not by a gCode file.'
  return fail('run.surfaceMap', message, {
    where,
    issues: [{ path: ['surfaceMap'], rule: 'planOnly', message }],
  })
}

/**
 * `airPass` of `run.job.start` / `run.job.check` (docs/modes/run-air-pass.md#agent-api): `lift` mm
 * (absent = the default, 2 mm over the stock), `lowLift` confirms one below the default;
 * `stockTop` (files): the stock's highest point above the work zero, mm (absent = as the file says
 * for a tilted setup, else at it).
 */
const AirPassArg = z
  .object({
    lift: z.number().optional(),
    lowLift: z.boolean().optional(),
    stockTop: z.number().optional(),
  })
  .optional()
type AirPassArg = z.output<typeof AirPassArg>

/**
 * An air pass runs a plan's setup or a file, whole or from a line on: what counts on a cut
 * (`from`, its "Stop after" and `keepTool`) is refused, not ignored.
 */
function airPassWhole(
  args: {
    readonly airPass?: AirPassArg
    readonly file?: string | undefined
    readonly from?: string | undefined
    readonly untilOperationEnd?: boolean | undefined
    readonly keepTool?: boolean | undefined
  },
  where: string,
): AppResult<void> {
  if (args.airPass === undefined) return Ok(undefined)
  if (args.file === undefined && args.airPass.stockTop !== undefined) {
    const message = 'The plan knows its stock: stockTop is for a gCode file.'
    return fail('input.malformed', message, {
      where,
      issues: [{ path: ['airPass', 'stockTop'], rule: 'airPassStockTop', message }],
    })
  }
  const other = (['from', 'untilOperationEnd', 'keepTool'] as const).find(
    (k) => args[k] !== undefined && args[k] !== false,
  )
  if (other === undefined) return Ok(undefined)
  const message = 'An air pass runs the whole program, or from a line on.'
  return fail('input.malformed', message, {
    where,
    issues: [{ path: [other], rule: 'airPassWhole', message }],
  })
}

/** The export's air pass at the machine now: its lifted moves stay under the machine top. */
function airPassOptions(
  m: MachineService,
  airPass: { readonly lift?: number | undefined; readonly lowLift?: boolean | undefined },
): Pick<PlanExportOptions, 'airPass'> {
  return {
    airPass: {
      ...(airPass.lift === undefined ? {} : { lift: airPass.lift }),
      ...(airPass.lowLift === true ? { lowLift: true } : {}),
      ceiling: machineTopZ(m.status().envelope) - AIR_PASS_TOP_MARGIN,
    },
  }
}

/** A start at a line: the line and the hash of the program it refers to (start only). */
interface StartAt {
  readonly fromLine?: number | undefined
  readonly programHash?: string | undefined
  /** RV10: the stock map to follow (`SurfaceMapSchema`, parsed by `followMap`). */
  readonly surfaceMap?: unknown
  /** DF208: another tool is in the spindle: the run waits at the first tool's change too. */
  readonly toolChangeFirst?: boolean | undefined
  /**
   * DF226 RO4: with `from`, the stopped operation's tool is still in the spindle: the re-entry's
   * tool change does not pause; refused (`toolDiffers`) unless the record says so.
   */
  readonly keepTool?: boolean | undefined
  /**
   * DF226 RO5 ("Stop after"): with `fromLine`, the program ends at the end of the operation the
   * line is in, with a generated lead-out (docs/modes/run-operations.md#resume-a-stopped-operation).
   */
  readonly untilOperationEnd?: boolean | undefined
  /** DF694: the piece the start runs on; needed when it counts on the last run (`pieceFacts`). */
  readonly piece?: Piece | undefined
  /** UXR2: the operations marked as cut in Design are cut in the clamped piece (`markedCutKnown`). */
  readonly markedCut?: boolean | undefined
  /** The run is an air pass (docs/modes/run-air-pass.md). */
  readonly airPass?: AirPassArg
  /** DF234 LZ4: the laser safety list was ticked for this run. */
  readonly laserSafety?: boolean | undefined
  /** Continue anyway: the program cuts into the designed part (`acceptOvercutGate`). */
  readonly acceptOvercut?: boolean | undefined
}

const ResumeFindingSchema = z.discriminatedUnion('rule', [
  z.object({ rule: z.literal('inMaterial'), z: z.number() }),
  z.object({ rule: z.literal('ramp'), helix: z.boolean(), from: z.number().int() }),
  z.object({ rule: z.literal('toolChange'), n: z.number().int(), name: z.string() }),
  z.object({ rule: z.literal('incremental') }),
])

/** `run.job.check { fromLine }`'s preview (docs/modes/run-recovery.md#start-from-a-line). */
const ResumePreviewSchema = z.object({
  fromLine: z.number().int().describe('The line the program resumes at'),
  programHash: z.string().describe('SHA-256 of the program; pass it to run.job.start'),
  leadIn: z.array(z.string()).describe('The generated lead-in lines'),
  findings: z.array(ResumeFindingSchema),
  before: z.number().int().optional().describe('The nearest resume point at or before the line'),
  after: z.number().int().optional().describe('The nearest resume point after the line'),
})
type ResumePreview = z.output<typeof ResumePreviewSchema>

/** DF234 LZ4: the laser a program fires, for the pre-flight's safety list. Output only. */
export const LaserFactsSchema = z.object({
  name: z.string(),
  wavelength: z.number().describe('nm'),
  air: z.boolean().describe('The machine has an air assist output'),
})

/**
 * DF1230 LS3: the setup's laser part, for Frame and Focus check before a run
 * (docs/modes/run-laser.md#frame-and-focus-check-before-a-run). Output only; work mm.
 */
export const LaserPartSchema = z.object({
  rect: z.array(z.tuple([z.number(), z.number()])).optional(),
  first: z.tuple([z.number(), z.number()]).optional(),
  travelZ: z.number(),
  focusZ: z.number(),
  zeroLevel: z.number(),
  tool: z.object({ name: z.string(), key: z.string().optional() }).optional(),
  tools: z.number().int(),
  out: z.boolean(),
  stops: z.number().int(),
})

/**
 * `run.job.check { program: true }`'s program (DF129 RC3): the lines it checked, their sections and
 * resume points, for the pre-flight's "Start at" and the gCode panel before a plan run
 * (docs/modes/run-recovery.md#implementation-rc3). Output only: tools/list has no output schemas.
 */
const CheckedProgramSchema = z.object({
  lines: z.array(z.string()),
  sections: z.array(z.object({ fromLine: z.number().int(), label: z.string() })),
  points: z.array(
    z.object({
      line: z.number().int(),
      kind: z.enum(['operation', 'pass']),
      label: z.string().optional(),
      // DF248: where the point is (its pass row and Clones copy), for Start at and the resume
      // dialog (docs/modes/run-recovery.md#start-at-and-resume-name-the-place-hardening-df248)
      passId: z.string().optional(),
      planOperationId: z.string().optional(),
      pass: z.string().optional(),
      copy: z.object({ name: z.string(), n: z.number().int(), count: z.number().int() }).optional(),
    }),
  ),
  // DF1222: where to resume the last run inside the pass it stopped in, the start of that pass and
  // the program's hash (docs/modes/run-recovery.md#near-where-it-stopped-hardening-df1222)
  near: z
    .object({ line: z.number().int(), pass: z.number().int(), programHash: z.string() })
    .optional(),
})
type CheckedProgram = z.output<typeof CheckedProgramSchema>

/** DF172 OT1: `run.job.check`'s `outline` (output only; not in tools/list). */
const OutlineSchema = z.object({
  hull: z.array(z.tuple([z.number(), z.number()])),
  rect: z.array(z.tuple([z.number(), z.number()])),
})

/**
 * The checked program with its resume points (`operationStarts`: a plan's operation lines; DF248:
 * `operations`, their plan operations, name a point's operation when its pass does not).
 */
function checkedProgram(
  program: SenderProgram,
  operationStarts?: readonly number[],
  operations?: readonly { readonly planOperationId: string; readonly fromLine: number }[],
): CheckedProgram {
  // (the line map and the operations belong to the lines: one export made them all)
  const points = readOnce(program.lines, 'points', '', () => {
    const copies = programCopies(program.lines, program.lineOps)
    return resumePoints(
      scanProgram(program.lines, program),
      operationStarts === undefined ? {} : { operationStarts },
    ).map((p) => ({
      line: p.line,
      kind: p.kind,
      ...(p.label === undefined ? {} : { label: p.label }),
      ...operationAtLine(operations, p.line),
      ...linePlace(program, copies, p.line),
    }))
  })
  return {
    lines: [...program.lines],
    sections: program.sections.map((s) => ({ ...s })),
    points: points.map((p) => ({ ...p })),
  }
}

/**
 * DF1222: the point near the last run's stop in `program`, when it is the very program the run's
 * stop line numbers, the start there would continue it (`stoppedAt`), and the progress is real (the
 * machine did not lose power).
 */
async function nearLastStop(
  m: MachineService,
  key: string | undefined,
  program: SenderProgram,
  points: CheckedProgram['points'],
): Promise<CheckedProgram['near']> {
  const { operationRecord, lastRun } = m.status()
  const record = [...(m.cutLedger?.().records ?? []), operationRecord].find((r) => r?.key === key)
  if (record === undefined || record.programHash === undefined) return undefined
  if (lastRun?.jobId === record.jobId && lastRun.interruption?.reason === 'machinePowerLost')
    return undefined
  const entry = record.operations.findLast(
    (e) => e.jobId === record.jobId && (e.status === 'stopped' || e.status === 'completedStopped'),
  )
  if (entry?.stopLine === undefined || entry.first === undefined || entry.laser !== undefined)
    return undefined
  const line = nearStop(scanProgram(program.lines, program), points, entry.stopLine, entry.first)
  if (line === undefined) return undefined
  const hash = await programHash(program.lines)
  if (stoppedAt(record, key, hash, line, m.target === 'serial')?.index !== entry.index)
    return undefined
  const pass = points.filter((p) => p.line <= line).at(-1)?.line ?? entry.first
  return { line, pass, programHash: hash }
}

/** DF248: the plan operation whose lines hold `line` (the last to start at or before it). */
function operationAtLine(
  operations:
    readonly { readonly planOperationId: string; readonly fromLine: number }[] | undefined,
  line: number,
): { planOperationId?: string } {
  const at = operations?.filter((o) => o.fromLine <= line).at(-1)
  return at === undefined ? {} : { planOperationId: at.planOperationId }
}

/**
 * The export findings that refuse a run at the live work zero: `softLimit` (decision 8) and
 * DF169's `toolChangeLow` (a tool change would move down).
 */
const blocksRun = (w: PlanWarning): boolean => w.rule === 'softLimit' || w.rule === 'toolChangeLow'

/**
 * The program's other findings at a start at a line: those of the later tools' Z (DF1587) counted
 * from the tool the line cuts with, whose zero the run uses, instead of the program's first one.
 */
function warningsFrom(
  e: PlanExport,
  line: LineResume,
  m: MachineService,
  workZeroZ: number,
): PlanWarning[] {
  const others = e.warnings.filter((w) => w.rule !== 'laterToolTravel')
  const envelope = m.status().envelope
  // to the operation's end only: no tool comes after it
  if (envelope === undefined || line.resumed.until !== undefined) return others
  const needed = startZero(line.resumed.program)
  const op = e.lineOps.slice(0, line.resumed.fromLine).findLast((k) => k >= 0) ?? 0
  return [
    ...others,
    ...laterToolsFrom(
      e.toolReach,
      op,
      needed === undefined,
      travelRange(travelFrame(envelope), 2),
      workZeroZ - (needed?.level ?? 0),
    ),
  ]
}

/** DF169: where the connection's machine changes tools (machine coordinates, mm). */
export function toolChangeOf(values: MachineValuesDTO | undefined): ToolChangeAt | undefined {
  if (values === undefined) return undefined
  const machine = Machine.fromDTO(values)
  return machine.isOk() ? machine.unwrap().toolChangeAt() : undefined
}

/** A start at a line: the resumed program, and its preview. */
interface LineResume {
  readonly resumed: ResumedProgram
  readonly preview: ResumePreview
  /** DF694: whether the program cuts something from line `from` up to the start. */
  readonly cutsFrom: (from: number) => boolean
  /** SF6: the Z of the level the start goes to (work mm). */
  readonly z: number | undefined
  /** SF6: the last operation start of a file at or before the line, with its label. */
  readonly bound: { readonly line: number; readonly label: string } | undefined
}

/**
 * The program resumed at `at.fromLine` (DF129 RC2): refused (`input.malformed`, rule
 * `programChanged`) when `at.programHash` names another program than this one, or a line the
 * program cannot start at; the lead-in with the tool-change position (DF169; the machine top of
 * `envelope` without a machine).
 */
async function resumeAt(
  program: SenderProgram,
  at: StartAt & { readonly fromLine: number },
  o: {
    readonly kind: 'plan' | 'file'
    readonly envelope: Envelope
    readonly spindleControl: 'gcode' | 'manual'
    readonly operationStarts?: readonly number[] | undefined
    /** DF169: the connection's machine's tool-change position; absent = the machine top. */
    readonly toolChange?: ToolChangeAt | undefined
    /** The program is a raised one: the lead-in switches nothing on. */
    readonly airPass?: boolean
  },
  where: string,
): AsyncAppResult<LineResume> {
  const hash = await programHash(program.lines)
  if (at.programHash !== undefined && at.programHash !== hash) {
    const message =
      o.kind === 'plan'
        ? 'the plan, the app or its Advanced user setting changed since the run: resume from an operation instead'
        : 'the file changed since the run'
    return fail('input.malformed', message, {
      where,
      data: { fromLine: at.fromLine },
      issues: [{ path: ['programHash'], rule: 'programChanged', message }],
    })
  }
  const scan = scanProgram(program.lines, program)
  // DF226 RO5: "Stop after" ends at the end of the operation the start is in (a plan's by its
  // line map, a file's by its tool changes and comments)
  const until =
    at.untilOperationEnd === true
      ? operationEndAt(
          program.lines,
          o.kind === 'plan' ? program : null,
          resumeLineOf(scan, at.fromLine),
        )
      : undefined
  const resumed = resumeProgram(
    program,
    at.fromLine,
    {
      // DF214: the lead-in never lifts above the machine top, even to a higher tool-change Z
      topZ: Math.min(o.toolChange?.z ?? Infinity, machineTopZ(o.envelope)),
      toolChangeXY: o.toolChange?.xy,
      spinUpSeconds: o.kind === 'plan' ? DEFAULT_SPIN_UP_SECONDS : FILE_SPIN_UP_SECONDS,
      spindleControl: o.spindleControl,
      until,
      airPass: o.airPass,
    },
    scan,
  )
  if (resumed.isErr()) return Err(resumed.unwrapErr())
  const r = resumed.unwrap()
  // DF234 LZ3: a start inside a laser stretch would run the laser's lines with the spindle (and
  // with no marker after them nothing else would tell)
  const heads = headChanges(program.lines, where)
  if (heads.isErr()) return Err(heads.unwrapErr())
  if (headAt(heads.unwrap(), r.fromLine) === 'laser') {
    const message = `line ${r.fromLine} is in a laser stretch: start before its head change`
    return fail('run.program', message, {
      where,
      data: { fromLine: r.fromLine },
      issues: [{ path: ['fromLine'], rule: 'headOrder', message }],
    })
  }
  const points = resumePoints(
    scan,
    o.operationStarts === undefined ? {} : { operationStarts: o.operationStarts },
  )
  const before = points.filter((p) => p.line <= r.fromLine).at(-1)?.line
  const after = points.find((p) => p.line > r.fromLine)?.line
  return Ok({
    resumed: r,
    cutsFrom: (from) => cutsWithin(scan, from, r.fromLine),
    z: levelZFrom(scan, r.fromLine),
    bound:
      o.kind === 'file' ? operationBounds(scan).findLast((b) => b.line <= r.fromLine) : undefined,
    preview: {
      fromLine: r.fromLine,
      programHash: hash,
      leadIn: [...r.leadIn],
      findings: r.findings.map((f) => ({ ...f })),
      ...(before === undefined ? {} : { before }),
      ...(after === undefined ? {} : { after }),
    },
  })
}

/**
 * v0.5 RV7: a plan program's `workArea` findings at the live G54 (the export checks the travel;
 * the program's text against the work area's bound, docs/modes/run.md#work-area-rv7).
 */
export function areaFindings(
  m: MachineService,
  lines: readonly string[],
  workZero: readonly [number, number, number],
): PlanWarning[] {
  const s = m.status()
  const env = s.envelope
  if (env?.workArea === undefined) return []
  return fileSoftLimits(lines, {
    workZero,
    mpos: s.mpos,
    ...travelFrame(env),
    workArea: env.workArea,
  }).filter((w) => w.rule === 'workArea')
}

/** The controller's envelope, needed for the lead-in's machine top and the soft-limit check. */
export function envelopeFor(m: MachineService, where: string): AppResult<Envelope> {
  const envelope = envelopeOf(m.controllerSettings ?? {}, m.controllerBuild?.options)
  if (envelope === undefined)
    return fail('run.state', "the machine's travel is not known ($130–$132)", {
      where,
      data: { state: m.status().state },
    })
  return Ok(envelope)
}

/** The plan's spindle control (its machine copy); `gcode` when unknown. */
function planSpindleControl(plan: PlanDTO): 'gcode' | 'manual' {
  const snap = plan.machine === undefined ? undefined : snapshotById(plan, plan.machine)
  return (snap?.values as MachineValuesDTO | undefined)?.spindle.control ?? 'gcode'
}

/**
 * Refuses `from` (an operation) together with `fromLine` (one of the two, docs/modes/run-recovery.md),
 * DF226 RO4's `keepTool` without `from` or with `toolChangeFirst`, and RO5's `untilOperationEnd`
 * without `fromLine`.
 */
function oneStart(
  args: {
    from?: string | undefined
    fromLine?: number | undefined
    keepTool?: boolean | undefined
    toolChangeFirst?: boolean | undefined
    untilOperationEnd?: boolean | undefined
  },
  where: string,
): AppResult<void> {
  if (args.untilOperationEnd === true && args.fromLine === undefined) {
    const message = 'untilOperationEnd goes with fromLine'
    return fail('input.malformed', message, {
      where,
      issues: [{ path: ['untilOperationEnd'], rule: 'fromLineOnly', message }],
    })
  }
  if (args.keepTool === true && (args.from === undefined || args.toolChangeFirst === true)) {
    const message = 'keepTool goes with from (an operation of a plan), not with toolChangeFirst'
    return fail('input.malformed', message, {
      where,
      issues: [{ path: ['keepTool'], rule: 'fromOnly', message }],
    })
  }
  if (args.from === undefined || args.fromLine === undefined) return Ok(undefined)
  return fail('input.malformed', 'give from or fromLine, not both', {
    where,
    issues: [{ path: ['fromLine'], rule: 'oneOf', message: 'give from or fromLine' }],
  })
}

/**
 * DF226 RO4: `keepTool` only when the operation record of this setup program says the tool in
 * the spindle is the next operation's: the furthest operation the last job reached stopped (or
 * finished) with that tool. Anything else (another tool, a stop at a tool change, no record)
 * refuses with `run.state`, rule `toolDiffers`: the run must wait at the tool.
 */
export function keptToolCheck(
  record: RunStatus['operationRecord'],
  key: string,
  next: { readonly n: number; readonly name: string } | undefined,
  where: string,
): AppResult<void> {
  const reached =
    record === undefined || record.key !== key
      ? []
      : record.operations.filter((e) => e.jobId === record.jobId && e.status !== 'pending')
  const last = reached.reduce<(typeof reached)[number] | undefined>(
    (a, e) => (a === undefined || e.index > a.index ? e : a),
    undefined,
  )
  const held =
    last !== undefined &&
    (last.status === 'stopped' || last.status === 'completedStopped' || last.status === 'done')
      ? last.tool
      : undefined
  if (held !== undefined && next !== undefined && held.n === next.n && held.name === next.name)
    return Ok(undefined)
  const message =
    held === undefined
      ? 'the tool in the spindle is not known: the run waits at the tool'
      : `the spindle holds tool ${held.n}, the operation needs another: the run waits at the tool`
  return fail('run.state', message, {
    where,
    issues: [{ path: ['keepTool'], rule: 'toolDiffers', message }],
  })
}

/**
 * Progress labels from the program: the operation comments (`pocket1`) and the tool of each
 * marker, so a label reads `pocket1 · tool 2: 6 mm end mill`. The lines come from the export's
 * line map (DF225 R2): a comment block's line, a tool change's marker.
 */
export function programSections(e: ProgramExport): SenderProgram['sections'] {
  const markers = new Map(programToolChanges(e).map((c) => [c.line - 1, c]))
  const sections: { fromLine: number; label: string }[] = []
  let op = ''
  let tool = ''
  e.lines.forEach((line, i) => {
    const marker = markers.get(i)
    const k = e.lineBlocks[i] ?? -1
    if (marker !== undefined) tool = `tool ${marker.n}: ${marker.name}`
    else if (k >= 0 && e.program.blocks[k]?.kind === 'comment') op = line.slice(1, -1)
    else return
    const label = [op, tool].filter((x) => x !== '').join(' · ')
    if (sections.at(-1)?.label !== label) sections.push({ fromLine: i + 1, label })
  })
  return sections
}

/**
 * `from` of `run.job.start` / `run.job.check`: a plan operation, or (Plan workbench PW7) one of
 * its passes (`<planOperationId>.<type>`), where a resume starts.
 */
const ResumeFromSchema = z.string().regex(OPERATION_OR_PASS_PATTERN)

/**
 * The program a run streams from an export, with the line map (DF225 R2,
 * docs/architecture/grbl.md#line-map-hardening-df225-r2): roles, operations and tool changes.
 */
export function senderProgram(e: ProgramExport): SenderProgram {
  return {
    lines: e.lines,
    sections: programSections(e),
    lineRoles: e.lineRoles,
    lineOps: e.lineOps,
    toolChanges: programToolChanges(e),
    // PW7: Run's Passes list
    ...(e.passes.length === 0
      ? {}
      : {
          linePasses: e.linePasses,
          passes: e.passes.map((p) => ({
            id: p.id,
            planOperationId: p.planOperationId ?? passOperation(p.id),
            label: p.label,
          })),
        }),
  }
}

export function machineOf(services: Services, where: string): AppResult<MachineService> {
  const m = services.machine
  if (m?.target === undefined)
    return fail('run.notConnected', 'connect to a machine first', { where })
  return Ok(m)
}

const NextSetupSchema = z.object({
  setupId: z.string(),
  name: z.string(),
  direction: z.string().describe('Part direction up to the spindle'),
  rotation: z.number().int().describe('Quarter turn about machine +Z, degrees'),
  corner: z
    .string()
    .optional()
    .describe(
      'Part corner at the work zero, e.g. "back left"; on the machine the front-left corner of the top',
    ),
  zero: z
    .tuple([z.number(), z.number()])
    .optional()
    .describe('Work zero X, Y mm from that corner when the setup moved it (DF78)'),
  zeroPoint: z.string().optional().describe('Alignment point the work zero is on, by name'),
})

const RunJobResult = RunSummarySchema.extend({
  warnings: z
    .array(PlanWarningSchema)
    .describe('Findings of the export other than softLimit (plan.stockChanged, plan.machine)'),
  planId: z.string().optional().describe('The plan this run machined'),
  setupId: z.string().optional().describe('The setup this run machined'),
  file: z.string().optional().describe('The gCode file this run streamed'),
  estimatedSeconds: z
    .number()
    .optional()
    .describe(
      "The plan's estimate of the program streamed, s (no waits; not after a start at a line)",
    ),
  airPass: z
    .literal(true)
    .optional()
    .describe('An air pass: nothing was cut; start again without airPass to cut'),
  next: NextSetupSchema.optional().describe(
    'The next setup: re-fixture, set its work zero, then run.job.start with its setupId',
  ),
})
type RunJobResult = z.output<typeof RunJobResult>

/** What the setup-change prompt and agents need about the next setup. */
export function nextSetupOf(
  setup: SetupDTO,
  stock?: { length: number; width: number; thickness: number },
  plan?: LoadedPlan,
): z.output<typeof NextSetupSchema> {
  // N9 (DF78): the zero to set is the corner, an offset from it or a point
  const a = plan === undefined || setup.zero === undefined ? undefined : setupAlignment(plan, setup)
  const point = a?.points.find((p) => p.id === a.zeroPoint)
  return {
    ...(a === undefined || (a.zero[0] === 0 && a.zero[1] === 0)
      ? {}
      : { zero: [a.zero[0], a.zero[1]] as [number, number] }),
    ...(point === undefined ? {} : { zeroPoint: point.name }),
    setupId: setup.id,
    name: setup.name,
    direction: setupDirection(setup),
    rotation: setupRotation(setup),
    ...(stock === undefined
      ? {}
      : { corner: setupZeroCorner(setupDirection(setup), setupRotation(setup), stock) }),
  }
}

/** Plan statuses a real machine runs (run-machine.md amendment of decision 5). */
const REAL_MACHINE_STATUSES: readonly string[] = ['finalized', 'inUse']

/**
 * DF770: no spindle program starts in laser mode, on the virtual machine either (on a real one the
 * settings check says it). Doc: docs/modes/run-laser.md#refusals-in-laser-mode
 */
function notInLaserMode(m: MachineService, state: string, where: string): AppResult<void> {
  if (m.target === 'serial' || !isLaserMode(m.controllerSettings ?? {})) return Ok(undefined)
  return fail('run.state', LASER_MODE_REFUSAL, {
    where,
    data: { state },
    issues: [{ path: [], rule: 'laserMode', message: LASER_MODE_REFUSAL }],
  })
}

/**
 * DF234 LZ3: the program's head changes: they read, the connection's machine has the laser, and
 * the program is no air pass (docs/modes/run-laser.md#program-check; the host checks again).
 */
function headChangesOf(
  m: MachineService,
  lines: readonly string[],
  airPass: boolean,
  where: string,
): AppResult<readonly HeadChangeAt[]> {
  const heads = headChanges(lines, where)
  if (heads.isErr() || heads.unwrap().length === 0) return heads
  const refuse = (code: 'run.airPass' | 'run.noLaser', message: string, rule: string) =>
    fail(code, message, { where, issues: [{ path: ['file'], rule, message }] })
  if (airPass)
    return refuse('run.airPass', 'a program with head changes has no air pass', 'airPassHead')
  if (runLaser(m.connectedMachine) === undefined)
    return refuse(
      'run.noLaser',
      'the program uses a laser; this machine has none: add it in the Library',
      'noLaser',
    )
  const stretches = laserStretches(lines, where)
  return stretches.isErr() ? Err(stretches.unwrapErr()) : heads
}

/**
 * Continue anyway on a real machine is the operator's answer in the app window: refused from an
 * agent, the CLI or a script, whatever the permission policy lets through.
 * Doc: docs/architecture/stock-model.md#continue-anyway
 */
export function acceptOvercutGate(
  m: Pick<MachineService, 'target'> | undefined,
  at: Pick<StartAt, 'acceptOvercut'>,
  source: Source,
  where: string,
): AppResult<undefined> {
  if (at.acceptOvercut !== true || m?.target !== 'serial' || source.kind === 'ui')
    return Ok(undefined)
  const message = 'only the user can answer Continue anyway on a real machine, in the app window'
  return fail('permission.denied', message, {
    where,
    issues: [{ path: ['acceptOvercut'], rule: 'acceptOvercut', message }],
  })
}

/**
 * DF234 LZ4: a start that fires a real laser needs the safety list ticked for this run
 * (docs/modes/run-laser.md#laser-safety; the host asks again).
 */
export function laserSafetyGate(
  m: MachineService,
  fires: boolean,
  at: Pick<StartAt, 'laserSafety'>,
  where: string,
): AppResult<void> {
  if (m.target !== 'serial' || !fires || at.laserSafety === true) return Ok(undefined)
  const message = 'the program fires the laser: tick the laser safety list in the Run window first'
  return fail('run.state', message, {
    where,
    data: { state: m.status().state },
    issues: [{ path: ['laserSafety'], rule: 'laserSafety', message }],
  })
}

/**
 * DF234 LZ4: a plan's program computed the laser's power and positions from the plan's machine
 * copy; a connected machine whose laser has other values would burn elsewhere or stronger.
 */
function sameLaser(plan: PlanDTO, m: MachineService, where: string): AppResult<void> {
  const copy = plan.machine === undefined ? undefined : snapshotById(plan, plan.machine)?.values
  const planned = laserGeometry(copy as MachineValuesDTO | undefined)
  const connected = laserGeometry(m.connectedMachine)
  if (planned === connected) return Ok(undefined)
  const message =
    "the connected machine's laser differs from the plan's (offset, focus, S range or air): update the plan's machine"
  return fail('run.laserDiffers', message, {
    where,
    issues: [{ path: ['planId'], rule: 'laserDiffers', message }],
  })
}

/**
 * LS3: what Frame and Focus check need of the program's laser part, always its last one: where the
 * marks are, its heights and the Z level they count from, and the tool the way checks counted on
 * (`out`: none, so it is taken out or the leg takes Z0; `tools`: how many the program names).
 */
function laserPartOf(e: ProgramExport, stops: number): { laserPart?: LaserPart } {
  const read = laserStretches(e.lines, 'laserPartOf')
  const part = read.isOk() ? read.unwrap().at(-1) : undefined
  if (part?.travelZ === undefined || part.focusZ === undefined) return {}
  const toolChanges = programToolChanges(e)
  const changes = toolChanges.filter((c) => c.line <= part.from)
  const last = changes.at(-1)
  return {
    laserPart: {
      travelZ: part.travelZ,
      focusZ: part.focusZ,
      ...(part.rect === undefined ? {} : { rect: part.rect.map((p) => [p[0], p[1]]) }),
      ...(part.first === undefined ? {} : { first: [part.first.at[0], part.first.at[1]] }),
      zeroLevel: last === undefined ? 0 : zeroLevelAt({ lines: e.lines, toolChanges }, last.line),
      ...(last === undefined
        ? {}
        : { tool: { name: last.name, ...(last.key === undefined ? {} : { key: last.key }) } }),
      stops,
      tools: new Set(changes.map((c) => c.key ?? c.name)).size,
      out:
        last === undefined ||
        e.program.blocks.some((b) => b.kind === 'pause' && b.text === TOOL_OUT_PAUSE),
    },
  }
}

/** The facts the pre-flight's laser safety list names (docs/modes/run-laser.md#laser-safety). */
function laserFacts(
  m: MachineService,
  heads: readonly HeadChangeAt[],
): { laser?: z.output<typeof LaserFactsSchema> } {
  const values = m.connectedMachine?.laser
  if (heads.length === 0 || values === undefined) return {}
  const laser = laserFromDTO(values, 'laser')
  if (laser.isErr()) return {}
  const l = laser.unwrap()
  return {
    laser: { name: l.name, wavelength: l.wavelength.canonical, air: l.airAssist.isSome() },
  }
}

/** The work zero the piece was cut at, and how the live one differs (`run.job.check`). */
interface PieceZero {
  readonly cutZero?: Vec3
  readonly zeroMoved?: ZeroMoved
}

/** DF1234: `zeroMovedFor` of a file resumed at a line (`hash`: of the file as prepared). */
function fileZeroMoved(m: MachineService, path: string, hash: string | undefined): PieceZero {
  const { operationRecord: record, workZero, job } = m.status()
  if (job !== undefined || hash === undefined) return {}
  if (record?.key !== recordKey({ file: { path }, origin: { programHash: hash } })) return {}
  const serial = m.target === 'serial'
  return movedOf(cutZero(record, serial), zeroMovedSince(record, workZero, serial))
}

/** The real-machine rules of `run.job.start` beyond the virtual machine's (run.md § Safety 4). */
function realMachineChecks(
  plan: Parameters<typeof snapshotById>[0],
  m: MachineService,
  planId: string,
  state: string,
  where: string,
  /** Alpha UXR8: `run.job.check` of a plan not finalized yet: the start still refuses it. */
  statusLater = false,
): AppResult<void> {
  if (!statusLater && !REAL_MACHINE_STATUSES.includes(plan.status))
    return statusError(
      planId,
      plan.status,
      where,
      'a real machine runs only finalized or inUse plans',
    ).mapErr((e) => e.withContext(where, { target: 'serial' }))
  const snap = plan.machine === undefined ? undefined : snapshotById(plan, plan.machine)
  const settings = m.controllerSettings
  if (snap === undefined || settings === undefined)
    return fail('run.state', "the controller's settings are not known", {
      where,
      data: { state },
    })
  const check = settingsCheck(snap.values as MachineValuesDTO, settings, 'plan')
  if (check.matches) return Ok(undefined)
  const message =
    check.mode === 'laser'
      ? LASER_MODE_REFUSAL
      : check.homingEnabled
        ? `the controller's settings differ from the plan's machine: ${check.differences
            .map(
              (d) =>
                `${d.setting} ${d.field} is ${d.controller} on the controller, ${d.machine} in the plan`,
            )
            .join('; ')}`
        : 'homing is off on the controller ($22=0): DFYOM runs only on a homed machine'
  return fail('run.state', message, {
    where,
    data: { state, differences: check.differences, homingEnabled: check.homingEnabled },
    issues: [{ path: ['planId'], rule: 'settingsMismatch', message }],
  })
}

/** Maps `job.abort` to the controlled stop. */
export function bindJobAbort(m: MachineService, ctx: JobContext): () => void {
  const abort = () => void m.controlJob(ctx.jobId, 'stop')
  // An abort while the start was in flight (the host already streams, its reply not yet here)
  // has fired before this listener existed: stop now, or the job runs on (hardening P1).
  if (ctx.signal.aborted) abort()
  else ctx.signal.addEventListener('abort', abort, { once: true })
  return () => ctx.signal.removeEventListener('abort', abort)
}

/** How long a start listens at least for what was pressed while its program was made (ms; DF1731). */
const INPUT_HEARD_MS = 100
/** … and how long at most for its window to answer. */
const INPUT_LATE_MS = 1000
const passed = (ms: number) => new Promise<void>((resolve) => void systemTimers.set(resolve, ms))

/**
 * The run job's pause (the `handled` policy, hardening DF82): the job is paused only once nothing
 * moves. Before the stream starts, a pause parks the job at the start gate; once it streams,
 * `job.pause` is a feed hold the machine host confirms at `Hold:0` (at a tool change or `M0` wait
 * at once) and `job.resume` a cycle start. A pause while the start is in flight waits for it.
 * A hold DFYOM did not send (the machine's hold button, its safety door) is adopted: the job is
 * paused once the run is held, and runs again when the machine's cycle start resumes it.
 * Doc: docs/architecture/commands.md#pausing-a-job, docs/modes/run.md#external-holds-df82
 */
export class RunPause {
  private stage: 'preparing' | 'starting' | 'streaming' | 'over' = 'preparing'
  /** `job.pause`/`job.resume` in flight: their own phase changes are not adopted. */
  private controlling = 0
  private gate: { readonly wait: Promise<void>; readonly open: () => void } | undefined
  private startSettled: Promise<void> = Promise.resolve()
  /** The program may have reached the machine. */
  private begun = false
  private settleStart: () => void = () => {}
  private readonly stops: number | undefined
  /** The host has the program, or is about to. */
  private handed = false

  constructor(
    private readonly m: () => MachineService | undefined,
    private readonly ctx: JobContext,
  ) {
    this.stops = ctx.startStops ?? m()?.startStops
  }

  /**
   * Whether the start was stopped since it was asked for (DF1731): the job aborted, or a Reset, a
   * jog cancel, a feed hold, an alarm or a lost or closed connection. Asked right after
   * `beforeStart`, with nothing awaited from there to `startJob`: the host watches from then on.
   * Doc: docs/modes/run.md#stopped-before-its-first-line-df1731
   */
  get stopped(): boolean {
    return this.ctx.signal.aborted || this.m()?.startStops !== this.stops
  }

  register(): () => void {
    return this.ctx.onPause({ hold: () => this.hold(), resume: () => this.resume() })
  }

  /** Before the program goes to the host: waits while paused at the gate (an abort ends the wait). */
  async beforeStart(): Promise<void> {
    await this.atGate()
    this.handed = true
    this.ctx.signal.addEventListener('abort', this.abortStart, { once: true })
  }

  private async atGate(): Promise<void> {
    while (this.gate !== undefined && !this.ctx.signal.aborted)
      await Promise.race([this.gate.wait, aborted(this.ctx.signal)])
  }

  /**
   * The host has checked the program and asks whether it may begin (DF1731). Making it and handing
   * it over kept the main process busy, and clicks and keys go through it: so what was pressed is
   * heard first, by its window's sign of life, and a Pause holds here. Synchronous from the gate
   * check to the mark, so a pause is either held at the gate or waits for the start.
   * Doc: docs/modes/run.md#stopped-before-its-first-line-df1731
   */
  readonly go = async (): Promise<boolean> => {
    await passed(INPUT_HEARD_MS)
    const heard = this.ctx.services.inputHeard?.(this.ctx.source)
    if (heard !== undefined) {
      await Promise.race([heard, passed(INPUT_LATE_MS - INPUT_HEARD_MS)])
      // a command that arrived with the answer is still being looked at
      await passed(0)
    }
    await this.atGate()
    this.stage = 'starting'
    this.startSettled = new Promise((resolve) => (this.settleStart = resolve))
    return !this.stopped
  }

  /**
   * A Stop while the host still checks the start goes to it at once (DF1731): it then refuses the
   * start. From the answer on `bindJobAbort` passes it on.
   */
  private readonly abortStart = (): void => {
    if (this.handed) void this.m()?.controlJob(this.ctx.jobId, 'stop')
  }

  /** The start settled: streaming, or over when it failed (`error`: the host's answer). */
  started(ok: boolean, error?: AppError): void {
    this.ctx.signal.removeEventListener('abort', this.abortStart)
    this.stage = ok ? 'streaming' : 'over'
    // the host refuses with `run.*`, or says it was stopped, before its first line; after another
    // failure nobody knows
    this.begun =
      ok || (error !== undefined && !error.code.startsWith('run.') && error.code !== 'op.aborted')
    this.settleStart()
  }

  /** The job's result; a failure from before the machine got anything says so (DF1572). */
  result<T>(r: AppResult<T>, where: string): AppResult<T> {
    return r.isOk() || this.begun ? r : Err(r.unwrapErr().withContext(where, NOT_STARTED))
  }

  over(): void {
    this.ctx.signal.removeEventListener('abort', this.abortStart)
    this.stage = 'over'
    this.settleStart()
  }

  /**
   * A phase of the stream: a `held` the machine reports by itself pauses the job, `streaming`
   * after a hold (the machine's cycle start) resumes it (DF82). Ignored while `job.pause` or
   * `job.resume` is in flight: the dispatcher changes the state then, after its log event.
   */
  phase(p: Parameters<JobListener['phase']>[0]): void {
    if (this.stage === 'over' || this.stage === 'preparing' || this.controlling > 0) return
    if (p.phase === 'held' && p.heldBy === 'machine') this.ctx.adoptPause(true)
    else if (p.phase === 'streaming') this.ctx.adoptPause(false)
  }

  private async hold(): AsyncAppResult<void> {
    this.controlling++
    try {
      return await this.holdNow()
    } finally {
      this.controlling--
    }
  }

  private async holdNow(): AsyncAppResult<void> {
    if (this.stage === 'preparing') {
      if (this.gate === undefined) {
        let open = () => {}
        const wait = new Promise<void>((resolve) => (open = resolve))
        this.gate = { wait, open }
      }
      return Ok(undefined)
    }
    await this.startSettled
    const m = this.m()
    if (this.stage !== 'streaming' || m === undefined)
      return fail('run.state', 'the run is not streaming', { where: 'run.job.start' })
    return m.controlJob(this.ctx.jobId, 'hold')
  }

  private async resume(): AsyncAppResult<void> {
    this.controlling++
    try {
      return await this.resumeNow()
    } finally {
      this.controlling--
    }
  }

  private async resumeNow(): AsyncAppResult<void> {
    const gate = this.gate
    if (gate !== undefined) {
      this.gate = undefined
      gate.open()
      return Ok(undefined)
    }
    const m = this.m()
    if (this.stage !== 'streaming' || m === undefined) return Ok(undefined)
    return m.controlJob(this.ctx.jobId, 'resume')
  }
}

/**
 * DF143/DF173 G2: after a hard limit (or backing off one) the machine stays homed but unverified:
 * steps may be lost, so a run waits for `$H` (the host refuses too; said here for the pre-flight).
 */
function positionVerified(status: RunStatus, where: string): AppResult<void> {
  if (status.positionUnverified !== true) return Ok(undefined)
  return fail(
    'run.state',
    'the position is unverified after a hard limit: home the machine first',
    {
      where,
      data: { state: status.state },
      issues: [{ path: [], rule: 'positionUnverified', message: 'home the machine first' }],
    },
  )
}

/** Resolves once `signal` aborts. */
function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve()
    else signal.addEventListener('abort', () => resolve(), { once: true })
  })
}

/**
 * Step 1 of the run job, shared with `run.job.check` (DF46): connected, no job, Idle and homed,
 * the plan runnable, the setup chosen, the plan's machine copy the connected one.
 */
export function startChecks(
  doc: ProjectDoc,
  planId: string,
  setupId: string | undefined,
  services: Services,
  where: string,
  /**
   * DF226 RO4: `run.job.check`'s preview of the next operation while this plan's setup runs
   *: the busy, Idle and homed gates are left to the start.
   */
  preview = false,
  /** Alpha UXR8: a check before "Finalize and start" (`realMachineChecks`). */
  statusLater = false,
): AppResult<{
  m: MachineService
  workZero: readonly [number, number, number]
  plan: PlanDTO
  setup: SetupDTO
  next: SetupDTO | undefined
  machineKey: string
  /**
   * DF178: on a serial connection whose machine is not the plan's copy, the fields of the copy
   * that differ from the connected one (the plan's copy is used; its `$$` check still applies).
   */
  machineDiffers?: readonly string[]
}> {
  const machine = machineOf(services, where)
  if (machine.isErr()) return machine
  const m = machine.unwrap()
  const status = m.status()
  const ofThisRun =
    preview &&
    setupId !== undefined &&
    status.job?.plan?.planId === planId &&
    status.job.plan.setupId === setupId
  if ((status.job !== undefined && !ofThisRun) || status.connection.state !== 'open')
    return fail(
      'run.busy',
      status.job ? `job ${status.job.jobId} is running` : 'still connecting',
      {
        where,
      },
    )
  const plan = findPlanDTO(doc, planId, where)
  if (plan.isErr()) return plan
  const allowed = checkAllowed(planId, plan.unwrap().status, where)
  if (allowed.isErr()) return allowed
  const shape = refuseStockShape(doc, planId, where)
  if (shape.isErr()) return shape
  // one program per setup (task E2)
  const chosen = chooseSetup(plan.unwrap().setups, setupId, where)
  if (chosen.isErr()) return Err(chosen.unwrapErr().withContext(where, { planId }))
  const { setup } = chosen.unwrap()
  // DF137: the next setup with a program; one cut in full has none (docs/modes/cut-state.md#run-df137)
  // DF1187: as machined, so passes marked as cut count
  const isCut = cutTest(plan.unwrap().design.part)
  const setups = machiningDTO(plan.unwrap()).setups
  const next = setups
    .slice(setups.findIndex((s) => s.id === setup.id) + 1)
    .find((s) => s.operations.some((o) => !isCut(o)))
  const key = machineKeyOf(doc, planId, where)
  if (key.isErr()) return key
  if (key.unwrap() === undefined)
    return fail('post.noMachine', 'the plan has no machine', { where, data: { planId } })
  // DF178: a real connection runs any plan: the controller is checked against the plan's own
  // copy below (realMachineChecks), so a copy that differs from the one connected with is adopted
  // (docs/modes/run.md#a-plan-on-the-open-serial-connection-df178); the virtual machine emulates
  // one copy, so it keeps the refusal
  const adopted = key.unwrap() !== m.machineKey && m.target === 'serial'
  if (key.unwrap() !== m.machineKey && !adopted)
    return fail('run.state', "the connection is for another machine than this plan's", {
      where,
      data: { state: status.state },
      issues: [
        {
          path: ['planId'],
          rule: 'machineMismatch',
          message: 'connect with this plan to emulate its machine copy',
        },
      ],
    })
  // a real machine: finalized plans only, and the controller's $$ must match the machine copy
  // (docs/modes/run.md#4-before-a-real-run-streams)
  if (m.target === 'serial') {
    const real = realMachineChecks(plan.unwrap(), m, planId, status.state, where, statusLater)
    if (real.isErr()) return real
  }
  const spindleMode = ofThisRun ? Ok(undefined) : notInLaserMode(m, status.state, where)
  if (spindleMode.isErr()) return spindleMode
  if (!ofThisRun && (status.state !== 'Idle' || !status.homed))
    return fail(
      'run.state',
      `the machine must be Idle and homed (is ${status.state}${status.homed ? '' : ', not homed'})`,
      {
        where,
        data: { state: status.state, homed: status.homed },
      },
    )
  const verified = ofThisRun ? Ok(undefined) : positionVerified(status, where)
  if (verified.isErr()) return verified
  const offset = ofThisRun ? Ok(undefined) : noWorkOffset(status.workOffset, status.state, where)
  if (offset.isErr()) return offset
  // DF1229: the connection's machine may have been edited since: said for the copy it was made
  // with too
  const differs = m.target === 'serial' ? machineDiffers(plan.unwrap(), m) : []
  return Ok({
    m,
    workZero: status.workZero,
    plan: plan.unwrap(),
    setup,
    next,
    // the host checks the job against the connection's key
    machineKey: (adopted ? m.machineKey : key.unwrap()) ?? '',
    ...(adopted || differs.length > 0 ? { machineDiffers: differs } : {}),
  })
}

/** DF178: the fields of the plan's machine copy that differ from the connected machine's. */
function machineDiffers(plan: PlanDTO, m: MachineService): string[] {
  const id = plan.machine
  const copy = id === undefined ? undefined : snapshotById(plan, id)?.values
  if (copy === undefined || m.connectedMachine === undefined) return []
  return changedFields(
    copy as unknown as Record<string, unknown>,
    m.connectedMachine as unknown as Record<string, unknown>,
    new Set(),
  )
}

async function runJob(
  doc: ProjectDoc,
  planId: string,
  setupId: string | undefined,
  from: string | undefined,
  at: StartAt,
  ctx: JobContext,
): AsyncAppResult<RunJobResult> {
  const pause = new RunPause(() => ctx.services.machine, ctx)
  const unregister = pause.register()
  try {
    return pause.result(
      await runJobSteps(doc, planId, setupId, from, at, ctx, pause),
      'run.job.start',
    )
  } finally {
    pause.over()
    unregister()
  }
}

/**
 * DF227 SM6: in a simulation the virtual operator lays the stock for `setup` as the plan says
 * (docs/modes/run-simulation.md#setup-changes-carry-the-stock): the host turns, places or pushes
 * the cut stock, a tilted setup on its fixture (STQ10); a setup laid already, a side setup (no
 * column map for it), a simulation without a stock or a real machine change nothing. Best effort: the run never fails on it.
 */
async function layForSetup(
  m: MachineService,
  plan: LoadedPlan,
  setup: SetupDTO,
  services: Services,
): Promise<void> {
  if (m.target !== 'virtual' || plan.machine.isNone()) return
  const lay = simulationLayoutOf(plan, plan.machine.unwrap(), setup, services.region2d)
  if (lay !== undefined) {
    await m.machine({ kind: 'simStock', lay })
    return
  }
  // STQ10: a tilted setup on its fixture
  const layTilted = tiltedLayoutOf(plan, plan.machine.unwrap(), setup, services.region2d)
  if (layTilted !== undefined) await m.machine({ kind: 'simStock', layTilted })
}

async function runJobSteps(
  doc: ProjectDoc,
  planId: string,
  setupId: string | undefined,
  from: string | undefined,
  at: StartAt,
  ctx: JobContext,
  pause: RunPause,
): AsyncAppResult<RunJobResult> {
  const where = 'run.job.start'
  // 1. checks
  const checked = startChecks(doc, planId, setupId, ctx.services, where)
  if (checked.isErr()) return checked
  const { m, workZero, plan: p, setup, next, machineKey } = checked.unwrap()
  // DF1692: said is said, also when the start is refused below
  if (at.piece === 'new' && at.airPass === undefined) m.newPiece?.()
  // before the first wait: the mode of now for all of the program, and what changes from here on
  const services = inOneMode(ctx.services)
  const changed = watchChanges(doc, planId, m, ctx)
  // DF78: a setup with alignment points runs after its step was confirmed at this G54
  // (docs/modes/alignment.md#ticks-and-the-confirm-gate); not part of run.job.check
  // DF1669: going on with a run that stopped needs none
  const aligned = alignmentGate(m.alignmentStep(), planId, setup, m.status(), where)
  if (aligned.isErr() && !goesOnWithRun(m.status(), planId, setup.id, { ...at, from }))
    return aligned
  // DF227 SM6: a setup started by hand (not after its setup change) is laid first
  const loaded = loadPlanDTO(p, doc.unitSystem, where)
  if (loaded.isOk()) await layForSetup(m, loaded.unwrap(), setup, ctx.services)
  // From here to the stream the connection is held for this job: no jog or work-zero change
  // slips in between the soft-limit check and the start (the host re-checks the G54 anyway).
  const reserved = m.reserve(ctx.jobId)
  if (reserved.isErr()) return reserved
  const runPlan: RunPlan = {
    planId,
    planName: p.name,
    setupId: setup.id,
    setupName: setup.name,
    setup: p.setups.findIndex((s) => s.id === setup.id) + 1,
    setups: p.setups.length,
  }
  const started = await checkAndStart(
    doc,
    { planId, setupId: setup.id, from, at, runPlan, spindleControl: planSpindleControl(p) },
    { ...ctx, services },
    m,
    workZero,
    machineKey,
    pause,
    changed,
  )
  m.release(ctx.jobId)
  if (started.isErr()) return started
  const { running, warnings, estimatedSeconds } = started.unwrap()
  const unbind = bindJobAbort(m, ctx)
  // 5. end
  const ended = await running.ended
  pause.over()
  unbind()
  if (ended.isErr()) return Err(ended.unwrapErr().withContext(where, { planId }))
  // an air pass cut nothing: the stock stays, the same setup comes next (its cut)
  if (at.airPass !== undefined)
    return Ok({
      ...ended.unwrap(),
      warnings,
      planId,
      setupId: setup.id,
      ...(estimatedSeconds === undefined ? {} : { estimatedSeconds }),
      airPass: true as const,
    })
  // DF227 SM6: the setup change: the virtual operator lays the cut stock for the next setup
  if (next !== undefined && loaded.isOk()) await layForSetup(m, loaded.unwrap(), next, ctx.services)
  const stock = loaded.isOk()
    ? {
        length: loaded.unwrap().stock.length.canonical,
        width: loaded.unwrap().stock.width.canonical,
        thickness: loaded.unwrap().stock.thickness.canonical,
      }
    : undefined
  return Ok({
    ...ended.unwrap(),
    warnings,
    planId,
    setupId: setup.id,
    // DF563: the plan's estimate beside the run's time (docs/modes/run-operations.md#progress-and-time-left)
    ...(estimatedSeconds === undefined ? {} : { estimatedSeconds }),
    ...(next === undefined
      ? {}
      : { next: nextSetupOf(next, stock, loaded.isOk() ? loaded.unwrap() : undefined) }),
  })
}

/** DF1692: the record of the plan's last run on the connection the machine has. */
function lastPlanRecord(m: MachineService, plan: PlanDTO | undefined): OperationRecord | undefined {
  const ledger = m.cutLedger?.()
  if (ledger === undefined || plan === undefined)
    return planRecordOf(m.status(), m.target === 'serial')
  return recordFor(ledger, plan)
}

/** DF1692: whether the start leaves out the setup's beginning. */
const pastBeginning = (
  plan: PlanDTO | undefined,
  setupId: string,
  at: { readonly from?: string | undefined; readonly fromLine?: number | undefined },
): boolean =>
  at.fromLine !== undefined ||
  (at.from !== undefined &&
    at.from !== plan?.setups.find((s) => s.id === setupId)?.operations[0]?.id)

/**
 * Whether the waits of a run may name the plan's spots (DF1692): the user says at this very start
 * that the piece is new, and the run cuts it from the beginning of the plan's first setup, with
 * nothing marked as cut. What ran before is not asked, and in any other start the answer is no.
 * Doc: docs/modes/run-operations.md#where-a-wait-names-a-spot
 */
const namesSpots = (
  plan: PlanDTO | undefined,
  setupId: string,
  at: StartAt & { readonly from?: string | undefined },
): boolean =>
  plan !== undefined &&
  at.piece === 'new' &&
  at.airPass === undefined &&
  plan.setups[0]?.id === setupId &&
  !pastBeginning(plan, setupId, at) &&
  markedCutUnits(plan, setupId).length === 0

/**
 * Whether every cut the piece has is one the plan has, as it is now and where it is now (DF1692):
 * then a run may name a spot on a floor that it cuts itself, for that spot is clear of every cut of
 * the plan. Only what the ledger shows counts: all that cut the piece since it was new, each run of
 * this plan as it is, this setup's at the X/Y zero there is now. Anything else, or not known: no.
 * Doc: docs/modes/run-operations.md#a-floor-the-run-has-cut
 */
function ownCutsOnly(
  plan: PlanDTO | undefined,
  setupId: string,
  m: MachineService,
  piece: Piece | undefined,
): boolean {
  if (plan === undefined || hasCutMarks(plan)) return false
  if (piece === 'new') return true
  const { piece: runs, moved } = m.cutLedger?.() ?? {}
  if (runs === undefined) return false
  const { workZero, homed } = m.status()
  return runs.every(
    (r) =>
      r.hash === runPlanHash(plan, r.setupId) &&
      (r.setupId !== setupId ||
        (moved !== true &&
          r.homed &&
          homed === true &&
          zeroMoved(workZero, [...r.zero, 0], ['x', 'y']) === undefined)),
  )
}

/** A mark says what is gone, not what cut it, nor that it was as the plan has it. */
const hasCutMarks = (plan: PlanDTO): boolean =>
  (plan.design.part.alreadyCut ?? []).length > 0 || cutIds(machiningDTO(plan)).size > 0

/**
 * DF691: what a start of the setup may count on as cut, from the run's operation record
 * (docs/modes/run-operations.md#starting-past-an-unfinished-operation-hardening-df691); DF694:
 * nothing on a new piece; DF1121: nor what another toolpath than the plan's now cut.
 */
async function startCuts(
  stored: ProjectDoc,
  planId: string,
  setupId: string,
  m: MachineService,
  services: Services,
  piece: Piece | undefined,
  start: { readonly from?: string | undefined; readonly fromLine?: number | undefined },
  signal: AbortSignal,
): AsyncAppResult<
  ProvenCuts & {
    keys: Readonly<Record<string, string>>
    zeroAt: readonly [number, number]
    /** DF1692: the start is past the setup's beginning. */
    past: boolean
    /** DF1692: what the plan's record has cut, and whether a start asks which piece it is for it. */
    made?: readonly MadeCut[] | undefined
    asks?: boolean
    /** DF1692: what the record has and does not count (`unsure`): the piece is asked about it too. */
    uncounted?: ProvenCuts['stands']
    /** DF1692: as the plan's record has it. */
    zeroMoved?: true
  }
> {
  // RE4: a chamfer that is not cut is nothing to count on. Waited for: the first check after a
  // launch may come before the part is evaluated, and the keys below hold where its edges are (RE7)
  const machined = await awaitMachinedDoc(stored, planId, services, signal)
  if (machined.isErr()) return machined
  const doc = machined.unwrap()
  const plan = doc.plans[planId]
  if (plan === undefined)
    return Ok({ ...NOTHING_PROVEN, stands: [], keys: {}, zeroAt: [0, 0], past: false })
  // by the plan as stored: a chamfer left out since the run changes no other operation's cut
  const { keys: all, older } = allCutKeys(stored, planId, services.region2d)
  const has = new Set(
    loadPlan(doc, planId, 'startCuts').mapOr<string[]>([], (p) => p.operations.map((o) => o.id)),
  )
  const keys = new Map([...all].filter(([id]) => has.has(id)))
  const record = piece === 'new' ? undefined : lastPlanRecord(m, plan)
  const serial = m.target === 'serial'
  const past = pastBeginning(plan, setupId, start)
  const zeroAt = zeroOnStock(doc, planId, setupId, services)
  const unsure =
    record === undefined
      ? undefined
      : cutsUnsure(
          record,
          m,
          record.plan?.setupId === setupId ? { zeroAt } : { next: ranToEnd(record) },
        )
  const counted = unsure === undefined ? record : undefined
  const byInputs = earlierCuts(plan, setupId, counted, serial, keys, older)
  const comparable = zeroStands(doc, plan, record, services)
  const finished = comparable
    ? finishedCuts(plan, setupId, record, serial)
    : (new Map() as ReturnType<typeof finishedCuts>)
  const made = madeCuts(plan, record, serial)
  const recorded = new Map<string, readonly RanMoves[]>()
  for (const [id, moves] of [
    ...(comparable ? (made ?? []) : []).map((c) => [c.id, c.moves ? [c.moves] : []] as const),
    ...[...finished].map(([id, x]) => [id, x.moves] as const),
    ...recordedMoves(counted, byInputs),
  ])
    if (moves.length > 0) recorded.set(id, [...(recorded.get(id) ?? []), ...moves])
  const same = await sameMovesNow(stored, planId, recorded, services, signal)
  return same.map((sameMoves) => {
    const cuts = earlierCuts(plan, setupId, counted, serial, keys, older, sameMoves)
    const known = new Set([...cuts.proven, ...(cuts.changed ?? [])])
    const edited = editedCuts(doc, planId, finished, sameMoves, known, services.region2d)
    const changed =
      made !== undefined &&
      cutOtherwise({ made, keys, sameMoves: comparable ? sameMoves : undefined, edited })
    return {
      ...cuts,
      ...(edited.size === 0 ? {} : { edited }),
      ...(unsure === undefined
        ? {}
        : { unsure, uncounted: earlierCuts(plan, setupId, record, serial, keys, older).stands }),
      made,
      asks: !sameAgain(plan, record, made, changed),
      ...(piece === 'new' ? { newPiece: true as const } : {}),
      past,
      ...(serial && record?.zeroMoved === true ? { zeroMoved: true as const } : {}),
      ...(piece === 'cut' ? { all: true as const } : {}),
      keys: Object.fromEntries(keys),
      zeroAt,
    }
  })
}

/**
 * DF1629: whether the record's toolpaths can be compared with the plan's: these count from the work
 * zero, so not once the plan has it elsewhere on the stock.
 */
function zeroStands(
  doc: ProjectDoc,
  plan: PlanDTO,
  record: OperationRecord | undefined,
  services: Services,
): boolean {
  const at = record?.zeroAt
  const ran = record?.plan?.setupId
  if (at !== undefined && ran !== undefined) {
    const now = zeroOnStock(doc, plan.id, ran, services)
    if (now.some((v, i) => Math.abs(v - at[i]!) > SAME_ZERO_MM)) return false
  }
  return true
}
const SAME_ZERO_MM = 0.001

/**
 * DF1629: the operations the last run finished that the plan now cuts otherwise, for Run's list.
 * The check of a start says the same (`editedFindings`).
 * Doc: docs/modes/run-operations.md#a-finished-operation-changed-since-df1629
 */
export const runOperationsChanged = defineAsyncQuery({
  name: 'run.operations.changed',
  async: true,
  summary:
    'Operations the last run finished that the plan now cuts otherwise: run.job.check warns of them (rule cutEdited).',
  listed: false,
  args: z.object({ planId: PlanIdSchema, setupId: PlanRecordIdSchema }),
  result: z.object({ operationIds: z.array(z.string()) }),
  async run(doc, args, ctx) {
    const m = ctx.services.machine
    if (m === undefined || lastPlanRecord(m, doc.plans[args.planId]) === undefined)
      return Ok({ operationIds: [] })
    const { signal } = new AbortController()
    const services = inOneMode(ctx.services)
    const cuts = await startCuts(doc, args.planId, args.setupId, m, services, undefined, {}, signal)
    return cuts.map((c) => ({ operationIds: [...(c.edited ?? []), ...(c.changed ?? [])] }))
  },
})

/** DF1234: where the plan has the setup's work zero, from the stock's corner (mm). */
function zeroOnStock(
  doc: ProjectDoc,
  planId: string,
  setupId: string,
  { region2d }: Services,
): readonly [number, number] {
  return loadPlan(doc, planId, 'zeroOnStock').mapOr<readonly [number, number]>([0, 0], (p) => {
    const setup = p.setups.find((s) => s.id === setupId)
    return setup === undefined ? [0, 0] : setupAlignment(p, setup, region2d).zero
  })
}

/**
 * DF1234: the X/Y zero moved since the last run of this setup, when the start goes on with its
 * piece: at an operation or a line, or counting on what it cut (`piece`).
 * Doc: docs/modes/run-recovery.md#a-work-zero-moved-since-the-stop-hardening-df1234
 */
function zeroMovedFor(
  plan: PlanDTO,
  setupId: string,
  m: MachineService,
  args: {
    readonly from?: string | undefined
    readonly fromLine?: number | undefined
    readonly piece?: Piece | undefined
    readonly airPass?: unknown
  },
  zeroAt: readonly [number, number],
): PieceZero {
  const { workZero, job } = m.status()
  const record = lastPlanRecord(m, plan)
  const goesOn = args.from !== undefined || args.fromLine !== undefined || args.piece !== undefined
  if (job !== undefined || args.airPass !== undefined || args.piece === 'new' || !goesOn) return {}
  if (record?.plan === undefined || !isRunPlan(plan, record.plan.planId)) return {}
  if (record.plan.setupId !== setupId && record.zeroMoved !== true) return {}
  const serial = m.target === 'serial'
  // another setup's zero is its own: only that it moved in the run counts
  return movedOf(
    record.plan.setupId === setupId ? cutZero(record, serial, zeroAt) : undefined,
    zeroMovedSince(record, workZero, serial, zeroAt),
  )
}

const movedOf = (cut: Vec3 | undefined, moved: ZeroMoved | undefined): PieceZero => ({
  ...(cut === undefined ? {} : { cutZero: cut }),
  ...(moved === undefined ? {} : { zeroMoved: moved }),
})

/** For the start's job: `JobAbout.cutZero`. */
const zeroOfPiece = ({ cutZero: cut }: PieceZero): Pick<JobAbout, 'cutZero'> =>
  cut === undefined ? {} : { cutZero: cut }

/** DF1186: what stands proven after a start whose earlier cuts the operator vouches for. */
function saidCut(
  cuts: ProvenCuts & { keys: Readonly<Record<string, string>> },
  before: ReturnType<PlanExport['cutBeforeStart']>,
): ProvenCuts['stands'] {
  const said = before.flatMap(({ operationId, ids }) => {
    const cutKey = cuts.keys[operationId]
    return cutKey === undefined ? [] : [{ operationId, cutKey, ids }]
  })
  const named = new Set(said.map((s) => s.operationId))
  return [...cuts.stands.filter((s) => !named.has(s.operationId)), ...said]
}

/**
 * RE7: chamfers that a version before 0.6.70 finished in the last run at other places than their
 * edges have now: they count as not cut, and nobody should cut them again without knowing. Not
 * those the operator says are cut (DF1186): `before`, what the plan cuts before the start.
 * Doc: docs/modes/run-operations.md#a-chamfer-cut-by-an-earlier-version
 */
const elsewhereFindings = (
  plan: PlanDTO,
  { elsewhere, all }: ProvenCuts,
  before: () => ReturnType<PlanExport['cutBeforeStart']>,
): PlanWarning[] => {
  if (elsewhere === undefined || elsewhere.length === 0) return []
  const said = new Set(
    all !== true
      ? []
      : before().flatMap((b) => (b.ids.includes(b.operationId) ? [b.operationId] : [])),
  )
  return plan.setups
    .flatMap((s) => s.operations)
    .filter((o) => elsewhere.includes(o.id) && !said.has(o.id))
    .map((o) => ({
      code: 'plan.edgeBreak',
      severity: 'warning',
      message:
        `${planOpLabel(plan.design.part, o)} was cut in the last run by an earlier version of the ` +
        'app, at another height or place than its edge has now: it counts as not cut; mark it as ' +
        'already cut to keep it as it is',
      planOperationId: o.id,
      rule: 'cutBefore',
      params: { operation: o.designOperationIds[0] ?? '' },
    }))
}

/**
 * DF1121: operations the last run finished by another toolpath than the plan's now (an earlier
 * version of the app): they count as not cut. Only of those the plan cuts before this start
 * (`before`), and not where the operator says they are cut; a start refused for one says it itself.
 * Doc: docs/modes/run-operations.md#the-toolpath-that-ran-hardening-df1121
 */
const changedFindings = (
  plan: PlanDTO,
  { changed, all }: ProvenCuts,
  before: () => ReturnType<PlanExport['cutBeforeStart']>,
): PlanWarning[] => {
  if (changed === undefined || all === true) return []
  const earlier = new Set(before().map((b) => b.operationId))
  return plan.setups
    .flatMap((s) => s.operations)
    .filter((o) => changed.has(o.id) && earlier.has(o.id))
    .map((o) => ({ o, label: planOpLabel(plan.design.part, { ...o, ...aidName(plan, o.id) }) }))
    .map(({ o, label }) => ({
      code: 'plan.check',
      severity: 'warning',
      message:
        `${label} was cut in the last ` +
        'run by the toolpath of an earlier version of the app; it is another one now, so it ' +
        'counts as not cut: start at it, or say that everything before the start is cut (piece "cut")',
      planOperationId: o.id,
      rule: 'cutChanged',
      params: { label },
    }))
}

/**
 * DF1629: the operations before this start that the last run finished as another cut than the plan
 * has now. The piece has the old one: unlike an operation not known to be finished (DF695), this is
 * certain, so the start waits for the operator's word (`editedKnown`).
 */
const editedBefore = (
  plan: PlanDTO,
  { edited, all }: ProvenCuts,
  before: () => ReturnType<PlanExport['cutBeforeStart']>,
): { readonly id: string; readonly label: string; readonly setupId: string }[] => {
  if (edited === undefined || all === true) return []
  const earlier = new Set(before().map((b) => b.operationId))
  return plan.setups.flatMap((s) =>
    s.operations
      .filter((o) => edited.has(o.id) && earlier.has(o.id))
      .map((o) => ({
        id: o.id,
        label: planOpLabel(plan.design.part, { ...o, ...aidName(plan, o.id) }),
        setupId: s.id,
      })),
  )
}

const editedMessage = (label: string): string =>
  `${label} changed after the last run cut it: start at it, or pass piece "cut" if everything before the start is cut as the plan has it now`

const editedFindings = (found: ReturnType<typeof editedBefore>): PlanWarning[] =>
  found.map(({ id, label, setupId }) => ({
    code: 'plan.check',
    severity: 'warning',
    message: editedMessage(label),
    planOperationId: id,
    rule: 'cutEdited',
    params: { label, setupId },
  }))

/** Refuses a start past operations changed since they were cut, without the operator's word. */
function editedKnown(found: ReturnType<typeof editedBefore>, where: string): AppResult<void> {
  if (found.length === 0) return Ok(undefined)
  return fail('run.state', found.map((x) => editedMessage(x.label)).join('; '), {
    where,
    issues: found.map(({ id, label }) => ({
      path: ['piece'],
      rule: 'cutEdited',
      message: editedMessage(label),
      params: { planOperationId: id, label },
    })),
  })
}

/**
 * Whether "Same as the last run" is chosen at first (DF1223, narrowed by DF1692): its record is of
 * the last thing that ran, which the user stopped, or which finished the setup before this one on
 * the open connection.
 */
function likelySamePiece(
  m: MachineService,
  plan: PlanDTO,
  setupId: string,
  record: OperationRecord | undefined,
): boolean {
  if (record === undefined || m.cutLedger?.().last?.jobId !== record.jobId) return false
  if (!ranToEnd(record))
    return record.operations.every(
      (e) =>
        e.jobId !== record.jobId || (e.stoppedBy !== 'failure' && e.stoppedBy !== 'interruption'),
    )
  const at = plan.setups.findIndex((s) => s.id === setupId)
  return (
    at > 0 &&
    plan.setups[at - 1]!.id === record.plan?.setupId &&
    m.finishedHere?.() === record.jobId
  )
}

/**
 * DF694: refuses a start that counts on the last run's record without the piece it runs on
 * (`pieceUnknown`). `program`: as streamed, with its operations; `inside`: a start at a line its
 * operation cuts something before. DF1692, on a real machine: a start past the beginning always asks,
 * and one with a tool wait once the plan changed since the last run or that one did not finish
 * (`sameAgain`), unless it asks of the piece in another way (`asked`: SF6, DF1629).
 */
function pieceKnown(
  plan: PlanDTO,
  setupId: string,
  piece: Piece | undefined,
  cuts: ProvenCuts & {
    readonly past: boolean
    readonly made?: readonly MadeCut[] | undefined
    readonly asks?: boolean
    readonly uncounted?: ProvenCuts['stands']
  },
  m: MachineService,
  program: SenderProgram,
  operations: readonly { readonly planOperationId: string }[],
  inside: LineResume | undefined,
  asked: boolean,
  where: string,
): AppResult<void> {
  if (piece !== undefined) return Ok(undefined)
  const record = lastPlanRecord(m, plan)
  const key = recordKey({
    plan: { planId: plan.id, setupId },
    planHash: runPlanHash(plan, setupId),
  })
  const serial = m.target === 'serial'
  const facts = pieceFacts({
    plan,
    record,
    key,
    serial,
    cuts: cuts.uncounted === undefined ? cuts : { ...cuts, stands: cuts.uncounted },
    streamed: streamedIds(program, operations),
    resumes:
      inside === undefined
        ? undefined
        : stoppedAt(record, key, inside.preview.programHash, inside.resumed.fromLine, serial),
  })
  const ended = !likelySamePiece(m, plan, setupId, record)
  const waits = program.toolChanges?.some((c) => c.pauses) === true
  if (facts !== undefined) return pieceUnknown({ ...facts, ended }, where)
  return serial && !asked && (cuts.past || (cuts.asks === true && waits))
    ? pieceUnknown({ ...madeFacts(cuts.made, record), ended }, where)
    : Ok(undefined)
}

/**
 * DF691: a start at a line streams the program its lines number: refused when an operation from
 * there on counts on an earlier one that is not proven. `whole`: the operation the line is in was
 * cut up to the line (it continues where that operation had stopped). DF694: on a new piece
 * (`piece`) nothing of it is, so a line past its first cut is refused.
 */
function lineStart(
  e: PlanExport,
  line: LineResume,
  cuts: ProvenCuts,
  m: MachineService,
  plan: PlanDTO,
  setupId: string,
  piece: Piece | undefined,
): AppResult<{ whole: boolean; inside: boolean; uncut: UncutStart | undefined }> {
  const { resumed, preview, cutsFrom } = line
  const planId = plan.id
  const planHash = runPlanHash(plan, setupId)
  const holding = e.operationLines.filter((o) => o.fromLine <= resumed.fromLine).at(-1)
  // DF694: the operation cuts something before the line, in its other passes too
  const first = e.operationLines.find((o) => o.planOperationId === holding?.planOperationId)
  const inside = first !== undefined && cutsFrom(first.fromLine)
  const label = (id: string): string => {
    const op = plan.setups.flatMap((s) => s.operations).find((o) => o.id === id)
    return op === undefined
      ? UNKNOWN_OPERATION
      : planOpLabel(plan.design.part, { ...op, ...aidName(plan, id) })
  }
  if (piece === 'new' && inside && holding !== undefined) {
    const start = label((e.operationLines[0] ?? holding).planOperationId)
    const message = `${label(holding.planOperationId)} is not cut on a new piece: start at ${start} instead of a line`
    return fail('plan.check', message, {
      where: 'lineStart',
      data: { planId, setupId, line: resumed.fromLine },
      issues: [{ path: ['fromLine'], rule: 'earlierUnfinished', message }],
    })
  }
  // DF1186: the operator's word covers the operation's own cuts before the line
  // (DF1692: nor does a record that does not count show any)
  const record = piece === 'new' || cuts.unsure !== undefined ? undefined : lastPlanRecord(m, plan)
  const key = recordKey({ plan: { planId, setupId }, planHash })
  const whole =
    piece === 'cut' ||
    continuesAt(
      record,
      key,
      preview.programHash,
      holding?.fromLine ?? resumed.fromLine,
      resumed.fromLine,
      m.target === 'serial',
    )
  // SF6: the operation finished in the piece the operator says is still clamped
  const finished =
    piece === 'same' &&
    cuts.stands.some(
      (s) => s.operationId === holding?.planOperationId && s.ids.includes(s.operationId),
    )
  const uncut =
    !inside || holding === undefined || whole || finished
      ? undefined
      : uncutStart(line, record, key, m, {
          operation: label(holding.planOperationId),
          from: holding.fromLine,
          ...(cuts.unsure === undefined ? {} : { since: cuts.unsure }),
        })
  return e
    .startAtLine(resumed.fromLine, resumed.until, whole, cuts)
    .map(() => ({ whole, inside, uncut }))
}

/**
 * SF6: a start in the middle of an operation whose cuts before the line nothing shows: the tool
 * would go down to the start's level through stock that may still stand. The start asks first
 * (`piece: "cut"`), the check says it. Doc: docs/modes/run-operations.md#a-start-in-uncut-stock-sf6
 */
const UncutStartSchema = z.object({
  operation: z.string(),
  from: z.number().int().describe('First line of the cuts not known to be made'),
  to: z.number().int().describe('Last one, the line before the start'),
  z: z.number().optional().describe('The level the start goes to, work Z mm'),
  since: z.string().optional().describe('Why what the last run cut there does not count'),
})
type UncutStart = z.output<typeof UncutStartSchema>

/** Undefined where the record's stop shows the cuts: only travel lies between it and the line. */
function uncutStart(
  { resumed, preview, cutsFrom, z: down }: LineResume,
  record: OperationRecord | undefined,
  key: string | undefined,
  m: MachineService,
  at: { readonly operation: string; readonly from: number; readonly since?: string },
): UncutStart | undefined {
  const to = resumed.fromLine
  const stop = record?.operations.find(
    (o) => o.stopLine !== undefined && o.stopLine >= at.from && o.stopLine < to,
  )?.stopLine
  const known = (n: number) =>
    stoppedAt(record, key, preview.programHash, n, m.target === 'serial') !== undefined
  if (known(to) || (stop !== undefined && !cutsFrom(stop) && known(stop))) return undefined
  return { ...at, to: to - 1, ...(down === undefined ? {} : { z: down }) }
}

/** SF6: the same for a file: its operation by tool changes and comments, else the file. */
function fileUncut(
  line: LineResume,
  path: string,
  piece: Piece | undefined,
  m: MachineService,
): UncutStart | undefined {
  const from = line.bound?.line ?? 1
  if (piece === 'cut' || !line.cutsFrom(from)) return undefined
  const key = recordKey({ file: { path }, origin: { programHash: line.preview.programHash } })
  // DF1692: a file's record is the last run's own
  const { operationRecord: record } = m.status()
  const since = record?.key === key ? cutsUnsure(record, m) : undefined
  return uncutStart(line, since === undefined ? record : undefined, key, m, {
    operation: line.bound?.label ?? fileNameOf(path),
    from,
    ...(since === undefined ? {} : { since }),
  })
}

const uncutOf = (uncut: UncutStart | undefined) => (uncut === undefined ? {} : { uncut })

/** SF6: refuses a start in stock that nothing shows is cut, and says what is there. */
function uncutKnown(uncut: UncutStart | undefined, where: string): AppResult<void> {
  if (uncut === undefined) return Ok(undefined)
  const { operation, from, to } = uncut
  const since = uncut.since === undefined ? '' : `. ${uncut.since}`
  const down = uncut.z === undefined ? '' : `: the tool goes down to Z ${+uncut.z.toFixed(3)} there`
  const message = `${operation}, lines ${from} to ${to}, is not known to be cut${down}, through stock that may still stand. Pass piece "cut" if everything before the start is cut in the clamped piece, else start at the operation${since}`
  return fail('run.state', message, {
    where,
    issues: [{ path: ['fromLine'], rule: 'uncutUnknown', message, params: { ...uncut } }],
  })
}

/**
 * DF712: exports the program a start at a line numbers. The wait at the first tool has lines of its
 * own (`M0`, the lift), so the same setup has two programs: with it and without. The one meant is
 * `programHash`'s, else the one the setup's last run streamed (its stop line and resume points
 * number it), else the one a run from the start would stream now. A start at the beginning
 * (no `fromLine`) always gets the last.
 */
function lineProgram(
  doc: ProjectDoc,
  planId: string,
  setupId: string,
  m: MachineService,
  at: { readonly fromLine?: number | undefined; readonly programHash?: string | undefined },
): (services: Services, opts: PlanExportOptions) => AsyncAppResult<PlanExport> {
  return async (services, opts) => {
    const exported = await exportPlan(doc, planId, services, opts)
    const plan = doc.plans[planId]
    if (exported.isErr() || at.fromLine === undefined || plan === undefined) return exported
    const record = lastPlanRecord(m, plan)
    const key = recordKey({ plan: { planId, setupId }, planHash: runPlanHash(plan, setupId) })
    const meant = at.programHash ?? (record?.key === key ? record?.programHash : undefined)
    if (meant === undefined || (await programHash(exported.unwrap().lines)) === meant)
      return exported
    const { inSpindle: _asked, ...rest } = opts
    const waits = programToolChanges(exported.unwrap())[0]?.pauses === true
    const other = await exportPlan(doc, planId, services, { ...rest, firstToolLoaded: waits })
    return other.isOk() && (await programHash(other.unwrap().lines)) === meant ? other : exported
  }
}

/** Steps 2–4 while the connection is reserved for the job. */
async function checkAndStart(
  doc: ProjectDoc,
  run: {
    planId: string
    setupId: string
    from: string | undefined
    at: StartAt
    runPlan: RunPlan
    spindleControl: 'gcode' | 'manual'
  },
  ctx: JobContext,
  m: MachineService,
  workZero: readonly [number, number, number],
  machineKey: string,
  pause: RunPause,
  changed: () => Changed | undefined,
): AsyncAppResult<{ running: RunningJob; warnings: PlanWarning[]; estimatedSeconds?: number }> {
  const where = 'run.job.start'
  const { planId, setupId, from } = run
  const status = { workZero }
  // RV10: the stock map, once it is this setup's at this G54
  const follow = followMap(run.at.surfaceMap, setupId, workZero)
  if (follow.isErr()) return Err(follow.unwrapErr().withContext(where, { planId }))
  // 2. program, exported with the live G54 (a resume: from an operation's start, M5)
  const box = connectedTravelBox(ctx.services)
  // DF691: what the program may count on as cut, as run.job.check read it
  const { piece, fromLine } = run.at
  const { toolInSpindle } = m.status()
  // DF1238: before the program, which leaves the marked passes out
  const stored = doc.plans[planId]
  if (run.at.airPass === undefined && stored !== undefined) {
    const told = markedCutKnown(stored, setupId, run.at, where)
    if (told.isErr()) return told
  }
  if (piece === 'new' && run.at.airPass === undefined && stored !== undefined) {
    const whole = cutPassNewPiece(stored, setupId, where)
    if (whole.isErr()) return whole
  }
  const known = await startCuts(
    doc,
    planId,
    setupId,
    m,
    ctx.services,
    piece,
    { from, fromLine },
    ctx.signal,
  )
  if (known.isErr()) return Err(known.unwrapErr().withContext(where, { planId }))
  const cuts = known.unwrap()
  const pieceZero: PieceZero =
    stored === undefined ? {} : zeroMovedFor(stored, setupId, m, run.at, cuts.zeroAt)
  const programOf = lineProgram(doc, planId, setupId, m, run.at)
  const exported = await programOf(ctx.services, {
    setupId,
    earlier: cuts,
    workZero: status.workZero,
    ...(box === undefined ? {} : { travelBox: box }),
    ...(m.target === 'virtual' ? { sameZero: true } : {}),
    ...follow.unwrap(),
    ...(from === undefined ? {} : { resumeFrom: from }),
    // DF712: a program whose first tool is not known to be in the spindle waits at it (a start at
    // an operation or a line always does; `keepTool` is checked below)
    ...(run.at.toolChangeFirst === true ? { firstToolLoaded: false } : {}),
    ...(toolInSpindle === undefined || run.at.keepTool === true
      ? {}
      : { inSpindle: toolInSpindle }),
    ...(run.at.airPass === undefined ? {} : airPassOptions(m, run.at.airPass)),
    ...(run.at.keepTool === true ? { keepTool: true } : {}),
    ...(run.at.acceptOvercut === true ? { acceptOvercut: true } : {}),
    signal: ctx.signal,
    progress: (p) => ctx.progress({ done: 0, label: `Export: ${p.label ?? ''}`.trim() }),
  })
  if (exported.isErr()) return exported
  const e = exported.unwrap()
  // DF226 RO4: no wait at the tool only when the record says it is still in the spindle
  const plan = doc.plans[planId]
  const planHash = plan === undefined ? undefined : runPlanHash(plan, setupId)
  if (run.at.keepTool === true) {
    const first = programToolChanges(e)[0]
    const kept = keptToolCheck(
      // the record does not know what an air pass, another program or a restart left in (DF712),
      // nor the Z zero a quick or calibration cut left (DF1232)
      holdsTool(toolInSpindle, first?.key) && toolInSpindle?.cutSince !== true
        ? // (a new piece ends the plan's record, not what is in the spindle)
          (lastPlanRecord(m, plan) ?? m.status().operationRecord)
        : undefined,
      recordKey({ plan: { planId, setupId }, planHash }) ?? '',
      first,
      where,
    )
    if (kept.isErr()) return Err(kept.unwrapErr().withContext(where, { planId }))
  }
  let program: SenderProgram = senderProgram(e)
  let operations = e.operationLines
  let soft = [...e.warnings.filter(blocksRun), ...areaFindings(m, e.lines, workZero)]
  // DF129 RC5: what the run's lines refer to, so an interruption maps them back to this program
  let origin: RunOrigin = { programHash: await programHash(e.lines) }
  let partial = false
  let inside: LineResume | undefined
  let uncut: UncutStart | undefined
  let waits = e.airPass?.waits ?? []
  let others = e.warnings
  // a start at a line (DF129 RC2): the lead-in and the program from the line on, checked as a file
  if (fromLine !== undefined) {
    const envelope = envelopeFor(m, where)
    if (envelope.isErr()) return envelope
    // DF1157: a line without the hash of its program is the stopped run's, which the same plan no
    // longer gives after a switch of the app's mode (or a new version)
    const last = lastPlanRecord(m, plan)
    const lines =
      last?.key === recordKey({ plan: { planId, setupId }, planHash })
        ? last?.programHash
        : undefined
    const r = await resumeAt(
      program,
      { ...run.at, fromLine, programHash: run.at.programHash ?? lines },
      {
        kind: 'plan',
        envelope: envelope.unwrap(),
        spindleControl: run.spindleControl,
        operationStarts: e.operationLines.map((o) => o.fromLine),
        toolChange: toolChangeOf(m.connectedMachine),
        airPass: e.airPass !== undefined,
      },
      where,
    )
    if (r.isErr()) return Err(r.unwrapErr().withContext(where, { planId }))
    const line = r.unwrap()
    const { resumed } = line
    others = warningsFrom(e, line, m, workZero[2])
    if (e.airPass !== undefined) {
      // it cuts nothing, so nothing has to be cut before; its tool changes are on other lines
      const s = surveyAirPass(resumed.program.lines, undefined, { workZero, mpos: m.status().mpos })
      if (s.isErr()) return Err(s.unwrapErr().withContext(where, { planId }))
      waits = s.unwrap()
    } else if (plan !== undefined) {
      const proven = lineStart(e, line, cuts, m, plan, setupId, piece)
      if (proven.isErr()) return Err(proven.unwrapErr().withContext(where, { planId }))
      partial = !proven.unwrap().whole
      if (proven.unwrap().inside) inside = line
      uncut = proven.unwrap().uncut
    }
    program = resumed.program
    operations = shiftOperations(e.operationLines, resumed)
    origin = {
      ...origin,
      resumed: {
        fromLine: resumed.fromLine,
        leadIn: resumed.leadIn.length,
        ...(resumed.until === undefined ? {} : { until: resumed.until }),
        lines: e.lines,
        operationStarts: e.operationLines.map((o) => o.fromLine),
        lineRoles: e.lineRoles,
      },
    }
    soft = fileSoftLimits(program.lines, {
      workZero,
      mpos: m.status().mpos,
      ...travelFrame(envelope.unwrap()),
      workArea: m.status().envelope?.workArea,
    })
  }
  // DF1629: (an air pass cuts nothing)
  const edited =
    plan === undefined || run.at.airPass !== undefined
      ? []
      : editedBefore(plan, cuts, () => e.cutBeforeStart(fromLine))
  // DF694: a start that counts on the last run says which piece it runs on
  // (an air pass counts on nothing: it cuts nothing)
  if (plan !== undefined && run.at.airPass === undefined) {
    const known = pieceKnown(
      plan,
      setupId,
      piece,
      cuts,
      m,
      program,
      operations,
      inside,
      uncut !== undefined || edited.length > 0,
      where,
    )
    if (known.isErr()) return Err(known.unwrapErr().withContext(where, { planId }))
  }
  const stock = uncutKnown(uncut, where)
  if (stock.isErr()) return Err(stock.unwrapErr().withContext(where, { planId }))
  const told = editedKnown(edited, where)
  if (told.isErr()) return Err(told.unwrapErr().withContext(where, { planId }))
  // DF234 LZ4: the laser part of what streams, and its safety list
  const heads = headChangesOf(m, program.lines, run.at.airPass !== undefined, where)
  if (heads.isErr()) return Err(heads.unwrapErr().withContext(where, { planId }))
  if (heads.unwrap().length > 0 && plan !== undefined) {
    const same = sameLaser(plan, m, where)
    if (same.isErr()) return Err(same.unwrapErr().withContext(where, { planId }))
  }
  const safe = laserSafetyGate(m, heads.unwrap().length > 0, run.at, where)
  if (safe.isErr()) return Err(safe.unwrapErr().withContext(where, { planId }))
  // 3. soft limits refuse the start (decision 8)
  if (soft.length > 0)
    return fail('run.softLimit', `${soft.length} soft-limit finding(s) at the current work zero`, {
      where,
      data: { planId, workZero: [...status.workZero], findings: soft },
    })
  const warnings: PlanWarning[] = [
    ...others.filter((w) => !blocksRun(w)),
    ...(plan === undefined ? [] : elsewhereFindings(plan, cuts, () => e.cutBeforeStart(fromLine))),
    ...(plan === undefined ? [] : changedFindings(plan, cuts, () => e.cutBeforeStart(fromLine))),
  ]
  // a pause before the stream parks the job here, before anything moves (DF82)
  await pause.beforeStart()
  if (pause.stopped) {
    pause.started(false)
    return fail('op.aborted', 'the run was stopped before it started', { where })
  }
  // commands ran while the program was made, and while the start was paused
  const what = changed()
  if (what !== undefined) {
    pause.started(false)
    return changedMeanwhile(what, where, planId)
  }
  // 4. stream
  // notes (`info`, e.g. DF68's zHeadroomUnknown) are not warnings
  const counted = warnings.filter((w) => w.severity === 'warning').length
  const prefix = `${e.airPass === undefined ? '' : 'Air pass · '}${counted > 0 ? `${counted} warning(s) · ` : ''}`
  const stands = cuts.all === true ? saidCut(cuts, e.cutBeforeStart(fromLine)) : cuts.stands
  // before the stream starts: the host's progress ticks may arrive before startJob resolves,
  // and this tick must not overwrite them (done never goes back)
  ctx.progress({ done: 0, total: program.lines.length, label: `${prefix}started` })
  // the host refuses if the G54, the machine copy or the target changed since the check
  const about: JobAbout = {
    plan: run.runPlan,
    ...zeroOfPiece(pieceZero),
    operations,
    ...(plan === undefined || planHash === undefined
      ? {}
      : {
          planHash,
          order: (plan.setups.find((s) => s.id === setupId)?.operations ?? []).map((o) => o.id),
        }),
    origin,
    ...(from === undefined || fromLine !== undefined
      ? {}
      : { reentry: true as const, ...(e.apart.length === 0 ? {} : { apart: e.apart }) }),
    ...cutEdgesOf(e, from, fromLine, operations),
    cuts: {
      stands,
      ...(cuts.zeroMoved === undefined ? {} : { zeroMoved: true as const }),
      keys: cuts.keys,
      moves: e.ranMoves(),
      zeroAt: cuts.zeroAt,
      ...(partial ? { partial } : {}),
    },
    ...(piece === 'new' ? { newPiece: true as const } : {}),
    ...(namesSpots(stored, setupId, { ...run.at, from }) ? { spots: true as const } : {}),
    ...(run.at.airPass === undefined && ownCutsOnly(plan, setupId, m, piece)
      ? { floors: true as const }
      : {}),
    // a piece that was cut: a zero set before this run cuts is not the one of those cuts
    ...(pieceZero.cutZero !== undefined || (piece !== 'new' && m.cutLedger?.().piece?.length !== 0)
      ? { zeroKept: true as const }
      : {}),
    // DF248: the run card's feature level
    ...featuresOf(plan, setupId),
    ...projectOf(ctx),
    ...(e.airPass === undefined
      ? {}
      : { airPass: { lift: e.airPass.lift, gap: e.airPass.gap, waits } }),
  }
  const started = await m.startJob(
    ctx.jobId,
    program,
    {
      progress: (p) => ctx.progress({ done: p.done, total: p.total, label: `${prefix}${p.label}` }),
      phase: (p) => pause.phase(p),
      go: pause.go,
    },
    { workZero, machineKey, ...(run.at.laserSafety === true ? { laserSafety: true } : {}) },
    about,
  )
  pause.started(started.isOk(), started.isErr() ? started.unwrapErr() : undefined)
  if (started.isErr()) return Err(started.unwrapErr().withContext(where, { planId }))
  return Ok({
    running: started.unwrap(),
    warnings,
    // DF563: the export's estimate is of the whole program: none after a start at a line
    ...(fromLine === undefined ? { estimatedSeconds: e.stats.estimatedSeconds } : {}),
  })
}

/** DF248: the design feature of each plan operation of the setup (`planFeatures`), when any. */
function featuresOf(plan: PlanDTO | undefined, setupId: string): Pick<JobAbout, 'features'> {
  const features = plan === undefined ? [] : planFeatures(plan, setupId)
  return features.length === 0 ? {} : { features }
}

/** DF129 RC6: the open project's id and file, for the run journal ("Open project" after a crash). */
function projectOf(ctx: JobContext): Pick<JobAbout, 'project'> {
  const p = ctx.services.project
  if (p === undefined) return {}
  return { project: { id: p.projectId, ...(p.filePath === null ? {} : { path: p.filePath }) } }
}

/**
 * DF1167: what the run cuts of chamfer edges, for its marks: of the operations it runs from their
 * start. One started at a line or a pass was cut by two runs, so its edges are not known.
 */
function cutEdgesOf(
  e: PlanExport,
  from: string | undefined,
  fromLine: number | undefined,
  operations: readonly { readonly planOperationId: string }[],
): Pick<JobAbout, 'cutEdges'> {
  const first = operations[0]?.planOperationId
  const inside = fromLine !== undefined || (from !== undefined && from !== first)
  const cutEdges = e.cutEdges.filter((c) => !inside || c.planOperationId !== first)
  return cutEdges.length === 0 || e.airPass !== undefined ? {} : { cutEdges }
}

/**
 * The operations' first lines in a resumed program: the one holding the line starts after the
 * lead-in; DF226 RO5: none after the last line kept (`until`, "Stop after").
 */
function shiftOperations(
  ops: readonly { readonly planOperationId: string; readonly fromLine: number }[],
  r: ResumedProgram,
): { planOperationId: string; fromLine: number }[] {
  const holding = ops.filter((o) => o.fromLine <= r.fromLine).at(-1)
  return [
    ...(holding === undefined
      ? []
      : [{ planOperationId: holding.planOperationId, fromLine: r.leadIn.length + 1 }]),
    ...ops
      .filter((o) => o.fromLine > r.fromLine && o.fromLine <= (r.until ?? Infinity))
      .map((o) => ({ planOperationId: o.planOperationId, fromLine: o.fromLine + r.offset })),
  ]
}

export const runJobStart = defineCommand({
  kind: 'job',
  name: 'run.job.start',
  summary:
    "Run a plan's setup or a gCode file on the connected machine: exports at the live work zero, refuses soft-limit violations, waits at tool changes for run.job.continue.",
  title: (a) => ((a as { file?: string }).file === undefined ? 'Run plan' : 'Run gCode file'),
  machine: true,
  // job.pause is a feed hold, paused once the controller reports Hold:0 (DF82)
  pause: { kind: 'handled' },
  // apply first (a plan run): docs/architecture/apply.md#implicit-apply
  applyFirst: (a) => (a as { planId?: string }).planId !== undefined,
  args: z.object({
    planId: PlanIdSchema.optional().describe('Or give file'),
    setupId: PlanRecordIdSchema.optional().describe('Required if several setups'),
    from: ResumeFromSchema.optional().describe(
      'Resume at this operation or pass (waits at its tool)',
    ),
    fromLine: FromLineArg.describe('Or start at this line, after a lead-in'),
    // undescribed (tools/list budget): run.job.check's result says what it is
    programHash: z.string().optional(),
    file: FileArg,
    surfaceMap: SurfaceMapArg,
    // DF208: another tool is in the spindle: the run waits at tool 1 too. Undescribed (tools/list
    // budget; "from" and the summary were shortened for it): docs/modes/run.md#tool-and-setup-change-dialogs-df206
    toolChangeFirst: z.boolean().optional(),
    // DF226 RO4: with from, the stopped operation's tool is still in the spindle: no wait at it
    // (refused, rule toolDiffers, when the record says otherwise). Undescribed (tools/list budget):
    // docs/modes/run-operations.md#agent-api
    keepTool: z.boolean().optional(),
    // DF226 RO5 "Stop after": with fromLine, end at that operation's end with a lead-out.
    // Undescribed (tools/list budget): docs/modes/run-operations.md#agent-api
    untilOperationEnd: z.boolean().optional(),
    // DF694: the piece clamped, when the start counts on the last run. Undescribed (tools/list
    // budget): the refusal (rule pieceUnknown) names it, docs/modes/run-operations.md#agent-api
    piece: PieceSchema.optional(),
    // UXR2: undescribed (tools/list budget): the refusal (rule markedCutUnknown) names it,
    // docs/modes/cut-state.md#design-marks-at-a-start-uxr2
    markedCut: z.literal(true).optional(),
    // undescribed (tools/list budget): docs/modes/run-air-pass.md#agent-api
    airPass: AirPassArg,
    // DF234 LZ4: the window's laser safety list, ticked; only a real laser run needs it, and an
    // agent cannot start one. Undescribed: docs/modes/run-laser.md#laser-safety
    laserSafety: z.boolean().optional(),
    // Continue anyway after plan.overcut; on a real machine the window's alone. Undescribed
    // (tools/list budget): docs/architecture/stock-model.md#continue-anyway
    acceptOvercut: z.boolean().optional(),
  }),
  result: RunJobResult,
  run: (doc, args, ctx) => {
    const one = oneOfPlanOrFile(args, 'run.job.start')
    if (one.isErr()) return Promise.resolve(Err(one.unwrapErr()))
    const start = oneStart(args, 'run.job.start')
    if (start.isErr()) return Promise.resolve(Err(start.unwrapErr()))
    const whole = airPassWhole(args, 'run.job.start')
    if (whole.isErr()) return Promise.resolve(Err(whole.unwrapErr()))
    const at: StartAt = {
      fromLine: args.fromLine,
      programHash: args.programHash,
      surfaceMap: args.surfaceMap,
      toolChangeFirst: args.toolChangeFirst,
      keepTool: args.keepTool,
      untilOperationEnd: args.untilOperationEnd,
      piece: args.piece,
      markedCut: args.markedCut,
      airPass: args.airPass,
      laserSafety: args.laserSafety,
      acceptOvercut: args.acceptOvercut,
    }
    const answered = acceptOvercutGate(ctx.services.machine, at, ctx.source, 'run.job.start')
    if (answered.isErr()) return Promise.resolve(Err(answered.unwrapErr()))
    if (args.file !== undefined) {
      const plain = noFileMap(args.surfaceMap, 'run.job.start')
      if (plain.isErr()) return Promise.resolve(Err(plain.unwrapErr()))
    }
    return args.file !== undefined
      ? runFileJob(args.file, at, ctx)
      : runJob(doc, args.planId ?? '', args.setupId, args.from, at, ctx)
  },
})

/**
 * Steps 1–3 of the run job without the stream (DF46): the pre-flight dialog shows the soft-limit
 * result before "Start run". Doc: docs/modes/run.md#run-mode-presentation-df46
 */
export const runJobCheck = defineCommand({
  kind: 'effect',
  name: 'run.job.check',
  summary:
    "Check a setup's program against the soft limits at the live work zero as run.job.start does, moving nothing.",
  title: () => 'Check run',
  machine: false,
  // the same program run.job.start would export: docs/architecture/apply.md#implicit-apply
  applyFirst: (a) => (a as { planId?: string }).planId !== undefined,
  args: z.object({
    planId: PlanIdSchema.optional(),
    setupId: PlanRecordIdSchema.optional().describe('Required if several setups'),
    // DF226 RO4: the program run.job.start { from } exports (M5's re-entry); allowed while this
    // setup runs. Undescribed (tools/list budget).
    from: ResumeFromSchema.optional(),
    fromLine: FromLineArg,
    // DF694: as run.job.start's (what the program leaves out decides whether the piece matters)
    untilOperationEnd: z.boolean().optional(),
    piece: PieceSchema.optional(),
    // undescribed (tools/list budget): the pre-flight's "Start at" reads the program (DF129 RC3)
    program: z.boolean().optional(),
    file: FileArg.describe('As run.job.start file'),
    surfaceMap: SurfaceMapArg,
    airPass: AirPassArg,
  }),
  result: z.object({
    setupId: z.string().optional(),
    // output only (docs/modes/run-air-pass.md#checks): the lift in mm, the lowest point over the
    // stock top, how many retracts were lowered, and the cut's own findings at this work zero
    airPass: z
      .object({
        lift: z.number(),
        defaultLift: z.number(),
        gap: z.number(),
        low: z.boolean().describe('Below the default lift: the start needs lowLift'),
        lowered: z.number().int(),
        // a file: the stock's highest point above the work zero it was raised for (DF1557)
        stockTop: z.number().optional(),
        cut: z.array(PlanWarningSchema).describe("The cut's own softLimit findings"),
      })
      .optional(),
    // UXR8, output only (undescribed, tools/list budget): docs/modes/run-machine.md#pre-flight-on-a-real-machine
    mustFinalize: z.literal(true).optional(),
    // alpha SF8, output only: how far the cuts go below the stock's bottom (mm)
    belowStock: z.number().optional(),
    // DF712, output only: the first tool is not known to be in the spindle, so the run waits at it
    // (docs/modes/run.md#the-tool-in-the-spindle-hardening-df712)
    waitsForTool: z.object({ n: z.number().int(), name: z.string() }).optional(),
    // DF1572, output only: docs/modes/z-reference.md#before-start-is-pressed-df1572
    zeroNeeded: z
      .object({ level: z.number(), surface: z.string(), tool: FirstToolSchema.optional() })
      .optional()
      .describe(
        'The run cuts at once with this Z0: run.job.start is refused while zeroLevel (run.status.get) is lower or not known',
      ),
    // DF1234, output only: docs/modes/run-recovery.md#a-work-zero-moved-since-the-stop-hardening-df1234
    zeroMoved: ZeroMovedSchema.optional().describe(
      'The X/Y work zero moved by this (mm) since the last run cut this piece, or inRun: during it; never blocks: say it before starting',
    ),
    // RV10, output only: what following the map did (docs/modes/run-surface.md#following-the-map)
    surface: z.object({ maxDz: z.number(), range: z.number(), split: z.number() }).optional(),
    findings: z
      .array(PlanWarningSchema)
      .describe(
        "softLimit findings; empty = X and Y inside the travel, Z for the first tool's zero",
      ),
    // DF702: before the start, not only in its result (docs/modes/run.md#plan-checks-before-a-run-df292)
    warnings: z
      .array(PlanWarningSchema)
      .optional()
      .describe(
        "The program's other warnings, as run.job.start returns them (plan.stockChanged: made for another stock than the part now has; rule laterToolTravel: a later tool will not reach by the plan's stickouts); only plan.overcut blocks: say them first",
      ),
    planWarnings: OpenWarningsSchema.optional(),
    // SF6, output only: docs/modes/run-operations.md#a-start-in-uncut-stock-sf6
    uncut: UncutStartSchema.optional().describe(
      'Cuts before fromLine not known to be made: run.job.start needs piece "cut"',
    ),
    // UXR2, output only: docs/modes/cut-state.md#design-marks-at-a-start-uxr2
    markedCut: z
      .array(z.string())
      .optional()
      .describe(
        'Marked as cut in Design, so left out of the program: run.job.start needs markedCut true',
      ),
    resume: ResumePreviewSchema.optional().describe('With fromLine: the lead-in and findings'),
    program: CheckedProgramSchema.optional().describe(
      'With program: the lines checked, their sections and resume points',
    ),
    // DF234 LZ3, output only: docs/modes/run-laser.md#files
    laserFile: z
      .literal(true)
      .optional()
      .describe('The file looks like a laser job, but the controller is in spindle mode'),
    // DF234 LZ4, output only: docs/modes/run-laser.md#laser-safety
    laser: LaserFactsSchema.optional().describe('The program fires this laser'),
    laserPart: LaserPartSchema.optional(),
    machineDiffers: z
      .array(z.string())
      .optional()
      .describe(
        "Serial: the plan's machine copy differs from the one connected with in these fields; the plan's copy is used",
      ),
    // DF172 OT1, output only: the program's XY outline for "Trace outline…"
    // (docs/modes/run-tool-setter-outline.md#agent-api)
    outline: OutlineSchema.optional().describe(
      "The checked program's feed moves: convex hull and bounding rectangle, work XY mm, counter-clockwise; empty = no cutting moves",
    ),
  }),
  async run(doc, args, given) {
    // the app's mode may be switched while this waits (workers.md#changes-during-an-export)
    const ctx = { ...given, services: inOneMode(given.services) }
    const where = 'run.job.check'
    const one = oneOfPlanOrFile(args, where)
    if (one.isErr()) return one
    const start = oneStart(args, where)
    if (start.isErr()) return start
    const whole = airPassWhole(args, where)
    if (whole.isErr()) return whole
    if (args.file !== undefined) {
      const plain = noFileMap(args.surfaceMap, where)
      if (plain.isErr()) return plain
      const file = await fileChecks(
        args.file,
        ctx.services,
        where,
        {
          fromLine: args.fromLine,
          untilOperationEnd: args.untilOperationEnd,
          // a low lift is the start's to confirm: the check says `low`
          ...(args.airPass === undefined ? {} : { airPass: { ...args.airPass, lowLift: true } }),
        },
        args.fromLine !== undefined,
      )
      return file.map((f) => ({
        findings: f.findings,
        ...(!f.file.lines.some((l) => parseHeadChange(l) !== undefined) &&
        looksLikeLaserFile(f.file.lines)
          ? { laserFile: true as const }
          : {}),
        outline: outlineOf(f.resume?.resumed.program.lines ?? f.lines, f.m, f.workZero),
        ...zeroNeeded(fileProgram(f)),
        ...laserFacts(f.m, f.heads),
        ...(f.resume === undefined ? {} : { resume: f.resume.preview }),
        ...uncutOf(
          f.resume === undefined || f.air !== undefined
            ? undefined
            : fileUncut(f.resume, args.file ?? '', args.piece, f.m),
        ),
        ...movedOf(
          undefined,
          fileZeroMoved(f.m, args.file ?? '', f.resume?.preview.programHash).zeroMoved,
        ),
        ...(args.program === true
          ? { program: checkedProgram({ lines: f.lines, sections: f.file.sections }) }
          : {}),
        ...(f.air === undefined
          ? {}
          : { airPass: { ...f.air.summary, stockTop: f.air.stockTop, cut: f.cut } }),
      }))
    }
    const planId = args.planId ?? ''
    const checked = startChecks(
      doc,
      planId,
      args.setupId,
      ctx.services,
      where,
      args.from !== undefined,
      true,
    )
    if (checked.isErr()) return checked
    const { setup, workZero, m, plan, machineDiffers: differs } = checked.unwrap()
    /** The findings are for one machine and work zero: those of the start of the check. */
    const machineNow = () =>
      JSON.stringify([m.machineKey, m.connectedMachine, m.status().workZero, m.status().envelope])
    const machineThen = machineNow()
    const machineChanged = () => machineNow() !== machineThen
    const stops = m.stopsAsked ?? 0
    const adopted = {
      ...(differs === undefined ? {} : { machineDiffers: [...differs] }),
      ...(m.target === 'serial' && !REAL_MACHINE_STATUSES.includes(plan.status)
        ? { mustFinalize: true as const }
        : {}),
    }
    const below = (e: { belowStock?: number }) =>
      e.belowStock === undefined || args.airPass !== undefined ? {} : { belowStock: e.belowStock }
    const follow = followMap(args.surfaceMap, setup.id, workZero)
    if (follow.isErr()) return Err(follow.unwrapErr().withContext(where, { planId }))
    const { piece } = args
    // DF1238: as the start
    if (piece === 'new' && args.airPass === undefined) {
      const whole = cutPassNewPiece(plan, setup.id, where)
      if (whole.isErr()) return whole
    }
    const { signal } = new AbortController()
    const proof = await startCuts(doc, planId, setup.id, m, ctx.services, piece, args, signal)
    if (proof.isErr()) return Err(proof.unwrapErr().withContext(where, { planId }))
    const cuts = proof.unwrap()
    const { zeroMoved } = zeroMovedFor(plan, setup.id, m, args, cuts.zeroAt)
    const { toolInSpindle } = m.status()
    // DF713: the travel the start checks against
    const box = connectedTravelBox(ctx.services)
    const options: PlanExportOptions = {
      setupId: setup.id,
      earlier: cuts,
      workZero,
      ...(box === undefined ? {} : { travelBox: box }),
      ...(m.target === 'virtual' ? { sameZero: true } : {}),
      ...follow.unwrap(),
      ...(args.from === undefined ? {} : { resumeFrom: args.from }),
      // DF712: as the start
      ...(toolInSpindle === undefined ? {} : { inSpindle: toolInSpindle }),
      // a low lift is the start's to confirm: the check says `low`
      ...(args.airPass === undefined ? {} : airPassOptions(m, { ...args.airPass, lowLift: true })),
      // an overcut is the start's to refuse: the check says it
      acceptOvercut: true,
    }
    const numbered = (fromLine: number | undefined) =>
      lineProgram(doc, planId, setup.id, m, { fromLine })(ctx.services, options)
    const exported = await numbered(args.fromLine)
    if (exported.isErr()) return Err(exported.unwrapErr().withContext(where, { planId }))
    const e = exported.unwrap()
    const first = programToolChanges(e)[0]
    const waitsForTool =
      args.from === undefined &&
      args.fromLine === undefined &&
      first !== undefined &&
      !holdsTool(toolInSpindle, first.key)
        ? { waitsForTool: { n: first.n, name: first.name } }
        : {}
    const surface = e.surface === undefined ? {} : { surface: { ...e.surface } }
    const edited =
      args.airPass === undefined
        ? editedBefore(plan, cuts, () => e.cutBeforeStart(args.fromLine))
        : []
    const said = (all: readonly PlanWarning[]) => [
      ...all.filter(
        (w) => (w.severity === 'warning' || w.code === 'plan.overcut') && !blocksRun(w),
      ),
      ...elsewhereFindings(plan, cuts, () => e.cutBeforeStart(args.fromLine)),
      ...changedFindings(plan, cuts, () => e.cutBeforeStart(args.fromLine)),
      ...editedFindings(edited),
    ]
    const marked = args.airPass === undefined ? markedCutUnits(plan, setup.id) : []
    const open = await openWarningsAfter(doc, planId, e, ctx)
    const warned = (all: readonly PlanWarning[]) => ({
      ...(said(all).length === 0 ? {} : { warnings: said(all) }),
      ...(open === undefined || open.count === 0 ? {} : { planWarnings: open }),
      ...(marked.length === 0 ? {} : { markedCut: marked }),
    })
    const operationStarts = e.operationLines.map((o) => o.fromLine)
    const heads = headChangesOf(m, e.lines, args.airPass !== undefined, where)
    if (heads.isErr()) return Err(heads.unwrapErr().withContext(where, { planId }))
    if (heads.unwrap().length > 0) {
      const same = sameLaser(plan, m, where)
      if (same.isErr()) return Err(same.unwrapErr().withContext(where, { planId }))
    }
    const laser = laserFacts(m, heads.unwrap())
    // DF712: the lines "Start at" offers are the ones a start at a line numbers
    let lined = e
    if (args.program === true && args.fromLine === undefined && args.from === undefined) {
      const r = await numbered(1)
      if (r.isOk()) lined = r.unwrap()
    }
    const read =
      args.program === true
        ? checkedProgram(
            senderProgram(lined),
            lined.operationLines.map((o) => o.fromLine),
            lined.operationLines,
          )
        : undefined
    const near =
      read === undefined || args.from !== undefined || args.airPass !== undefined
        ? undefined
        : await nearLastStop(
            m,
            recordKey({
              plan: { planId, setupId: setup.id },
              planHash: runPlanHash(plan, setup.id),
            }),
            senderProgram(lined),
            read.points,
          )
    const program =
      read === undefined ? {} : { program: { ...read, ...(near === undefined ? {} : { near }) } }
    const airPass =
      e.airPass === undefined
        ? {}
        : {
            airPass: {
              lift: e.airPass.lift,
              defaultLift: e.airPass.defaultLift,
              gap: e.airPass.gap,
              low: e.airPass.low,
              lowered: e.airPass.lowered,
              cut: [...e.airPass.cut, ...areaFindings(m, e.airPass.cutLines, workZero)],
            },
          }
    if (args.fromLine === undefined) {
      const known =
        args.airPass !== undefined
          ? Ok(undefined)
          : pieceKnown(
              plan,
              setup.id,
              piece,
              cuts,
              m,
              senderProgram(e),
              e.operationLines,
              undefined,
              edited.length > 0,
              where,
            )
      if (known.isErr()) return Err(known.unwrapErr().withContext(where, { planId }))
      if (machineChanged()) return changedMeanwhile('machine', where, planId)
      const findings = e.warnings.filter(blocksRun)
      return Ok({
        setupId: setup.id,
        findings: [...findings, ...areaFindings(m, e.lines, workZero)],
        ...warned(e.warnings),
        outline: outlineOf(e.lines, m, workZero),
        ...program,
        ...surface,
        ...adopted,
        ...(zeroMoved === undefined ? {} : { zeroMoved }),
        ...laser,
        ...laserPartOf(e, stops),
        ...waitsForTool,
        ...zeroNeeded(senderProgram(e)),
        ...airPass,
        ...below(e),
      })
    }
    const envelope = envelopeFor(m, where)
    if (envelope.isErr()) return envelope
    const r = await resumeAt(
      senderProgram(e),
      { fromLine: args.fromLine, untilOperationEnd: args.untilOperationEnd },
      {
        kind: 'plan',
        envelope: envelope.unwrap(),
        spindleControl: planSpindleControl(plan),
        operationStarts,
        toolChange: toolChangeOf(m.connectedMachine),
        airPass: e.airPass !== undefined,
      },
      where,
    )
    if (r.isErr()) return Err(r.unwrapErr().withContext(where, { planId }))
    const line = r.unwrap()
    // an air pass cuts nothing: nothing has to be cut before, on any piece
    let uncut: UncutStart | undefined
    if (e.airPass === undefined) {
      const proven = lineStart(e, line, cuts, m, plan, setup.id, piece)
      if (proven.isErr()) return Err(proven.unwrapErr().withContext(where, { planId }))
      const known = pieceKnown(
        plan,
        setup.id,
        piece,
        cuts,
        m,
        line.resumed.program,
        shiftOperations(e.operationLines, line.resumed),
        proven.unwrap().inside ? line : undefined,
        proven.unwrap().uncut !== undefined || edited.length > 0,
        where,
      )
      if (known.isErr()) return Err(known.unwrapErr().withContext(where, { planId }))
      uncut = proven.unwrap().uncut
    }
    if (machineChanged()) return changedMeanwhile('machine', where, planId)
    const findings = fileSoftLimits(r.unwrap().resumed.program.lines, {
      workZero,
      mpos: m.status().mpos,
      ...travelFrame(envelope.unwrap()),
      workArea: m.status().envelope?.workArea,
    })
    return Ok({
      setupId: setup.id,
      findings,
      ...warned(warningsFrom(e, line, m, workZero[2])),
      outline: outlineOf(r.unwrap().resumed.program.lines, m, workZero),
      resume: r.unwrap().preview,
      ...below(e),
      ...uncutOf(uncut),
      ...program,
      ...surface,
      ...adopted,
      ...(zeroMoved === undefined ? {} : { zeroMoved }),
      ...laser,
      ...zeroNeeded(line.resumed.program),
      ...airPass,
    })
  },
})

/**
 * DF172 OT1: the outline of the program the check read (docs/modes/run-tool-setter-outline.md#model),
 * parsed from the machine position at the live work zero.
 */
function outlineOf(
  lines: readonly string[],
  m: MachineService,
  workZero: readonly [number, number, number],
): z.output<typeof OutlineSchema> {
  const { mpos } = m.status()
  const o = readOnce(lines, 'outline', JSON.stringify([mpos, workZero]), () =>
    programOutline(lines, { mpos, workZero }),
  )
  return { hull: o.hull.map(([x, y]) => [x, y]), rect: o.rect.map(([x, y]) => [x, y]) }
}

// --- DF93: an external gCode file ---------------------------------------------------------

function oneOfPlanOrFile(
  args: { planId?: string | undefined; file?: string | undefined },
  where: string,
): AppResult<void> {
  if ((args.planId === undefined) !== (args.file === undefined)) return Ok(undefined)
  return fail('input.malformed', 'give exactly one of planId or file', {
    where,
    issues: [{ path: ['planId'], rule: 'oneOf', message: 'give planId or file' }],
  })
}

/**
 * The file run's checks (docs/modes/run.md#run-an-external-g-code-file-df93, gates 1–3): the
 * connection Idle and homed without a job, on a real connection the controller's `$$` against the
 * connection's machine, the file read and prepared without refusals, and the soft-limit check at
 * the live work zero from the machine position.
 */
async function fileChecks(
  path: string,
  services: Services,
  where: string,
  at: StartAt = {},
  /** DF226 RO4: `run.job.check`'s preview while this file runs (`machineReady`'s `previewOf`). */
  preview = false,
): AsyncAppResult<{
  m: MachineService
  file: PreparedGcodeFile
  workZero: readonly [number, number, number]
  /** The lines a run from the start streams: the file's, an air pass's raised ones. */
  lines: readonly string[]
  /** DF234: the file's head changes. */
  heads: readonly HeadChangeAt[]
  findings: PlanWarning[]
  /** An air pass: the raised file, its waits in the program streamed. */
  air?: AirPassFile
  /** An air pass: what the cut itself would be refused for (shown, does not block). */
  cut: PlanWarning[]
  /** With `fromLine` (DF129 RC2): the resumed program, whose soft limits `findings` are. */
  resume?: LineResume
}> {
  const data = { file: path }
  if (!isRunnableGcodeFileName(path))
    return fail('input.malformed', `not a gCode file: ${fileNameOf(path)}`, {
      where,
      data,
      issues: [
        {
          path: ['file'],
          rule: 'gcodeFile',
          message: `give a ${GCODE_RUN_EXTENSIONS.join(', ')} file`,
        },
      ],
    })
  const ready = machineReady(services, where, preview ? path : undefined)
  if (ready.isErr()) return ready
  const { m, status } = ready.unwrap()
  const reader = services.gcodeFiles
  if (reader === undefined)
    return fail('internal.unexpected', 'no gCode file reader', { where, data })
  const text = await reader.read(path)
  if (text.isErr()) return Err(text.unwrapErr().withContext(where, data))
  const file = prepareGcodeFile(text.unwrap())
  if (file.refusalCount > 0)
    return fail('run.program', `${file.refusalCount} line(s) of ${fileNameOf(path)} cannot run`, {
      where,
      data,
      issues: file.refusals.map((r) => ({
        path: ['file', r.line],
        rule: r.rule,
        message: `line ${r.line}: ${r.message}`,
        params: { line: r.line },
      })),
    })
  const env = envelopeFor(m, where)
  if (env.isErr()) return env
  const envelope = env.unwrap()
  const { workZero, mpos } = status
  const limitsOf = (lines: readonly string[]) =>
    fileSoftLimits(lines, {
      workZero,
      mpos,
      ...travelFrame(envelope),
      workArea: status.envelope?.workArea,
    })
  // an air pass streams the raised file, line for line (docs/modes/run-air-pass.md#files-ap2)
  let air: AirPassFile | undefined
  if (at.airPass !== undefined) {
    const { stockTop } = at.airPass
    const lifted = liftFile(
      file,
      { ...airPassOptions(m, at.airPass).airPass, stockTop },
      { workZero, mpos },
    )
    if (lifted.isErr()) return Err(lifted.unwrapErr().withContext(where, data))
    air = lifted.unwrap()
  }
  const lines = air?.lines ?? file.lines
  const heads = headChangesOf(m, lines, air !== undefined, where)
  if (heads.isErr()) return Err(heads.unwrapErr().withContext(where, data))
  const cut = air === undefined ? [] : limitsOf(file.lines)
  if (at.fromLine === undefined)
    return Ok({
      m,
      file,
      workZero,
      lines,
      heads: heads.unwrap(),
      findings: limitsOf(lines),
      cut,
      ...(air === undefined ? {} : { air }),
    })
  // a start at a line (Q170): the lead-in and the rest, checked as one program
  const r = await resumeAt(
    { lines, sections: file.sections },
    { ...at, fromLine: at.fromLine },
    {
      kind: 'file',
      envelope,
      spindleControl: m.connectedMachine?.spindle.control ?? 'gcode',
      toolChange: toolChangeOf(m.connectedMachine),
      airPass: air !== undefined,
    },
    where,
  )
  if (r.isErr()) return Err(r.unwrapErr().withContext(where, data))
  const resumed = r.unwrap().resumed.program.lines
  if (air !== undefined) {
    // the lead-in is none of the file's lines: it stays over the stock too
    const waits = surveyAirPass(resumed, air.floor, { workZero, mpos })
    if (waits.isErr()) return Err(waits.unwrapErr().withContext(where, data))
    air = { ...air, waits: waits.unwrap() }
  }
  return Ok({
    m,
    file,
    workZero,
    lines,
    heads: heads.unwrap(),
    findings: limitsOf(resumed),
    cut,
    ...(air === undefined ? {} : { air }),
    resume: r.unwrap(),
  })
}

/**
 * The machine gates of a run without a plan (DF93 file runs, DF219 quick cuts): connected without
 * a job, on a real connection the controller's `$$` against the connection's machine with homing
 * on, Idle and homed, the position verified (docs/modes/run.md#4-before-a-real-run-streams).
 */
export function machineReady(
  services: Services,
  where: string,
  /**
   * DF226 RO4: a check's preview while the file at this path runs: the
   * busy, Idle and homed gates are left to the start.
   */
  previewOf?: string,
): AppResult<{ m: MachineService; status: RunStatus }> {
  const machine = machineOf(services, where)
  if (machine.isErr()) return machine
  const m = machine.unwrap()
  const status = m.status()
  const ofThisRun = previewOf !== undefined && status.job?.file?.path === previewOf
  if (ofThisRun && status.connection.state === 'open') return Ok({ m, status })
  if (status.job !== undefined || status.connection.state !== 'open')
    return fail(
      'run.busy',
      status.job ? `job ${status.job.jobId} is running` : 'still connecting',
      { where },
    )
  if (m.target === 'serial') {
    const real = fileSettingsCheck(m, status.state, where)
    if (real.isErr()) return real
  }
  const spindleMode = notInLaserMode(m, status.state, where)
  if (spindleMode.isErr()) return spindleMode
  if (status.state !== 'Idle' || !status.homed)
    return fail(
      'run.state',
      `the machine must be Idle and homed (is ${status.state}${status.homed ? '' : ', not homed'})`,
      { where, data: { state: status.state, homed: status.homed } },
    )
  const verified = positionVerified(status, where)
  if (verified.isErr()) return verified
  const offset = noWorkOffset(status.workOffset, status.state, where)
  if (offset.isErr()) return offset
  return Ok({ m, status })
}

/** A real connection: the controller's `$$` against the connection's machine, homing on. */
function fileSettingsCheck(m: MachineService, state: string, where: string): AppResult<void> {
  const values = m.connectedMachine
  const settings = m.controllerSettings
  if (values === undefined || settings === undefined)
    return fail('run.state', "the controller's settings are not known", {
      where,
      data: { state },
    })
  const check = settingsCheck(values, settings, 'machine')
  if (check.matches) return Ok(undefined)
  const message =
    check.mode === 'laser'
      ? LASER_MODE_REFUSAL
      : check.homingEnabled
        ? "the controller's settings differ from the connection's machine; fix them in the Library or on the controller"
        : 'homing is off on the controller ($22=0): DFYOM runs only on a homed machine'
  return fail('run.state', message, {
    where,
    data: { state, differences: check.differences, homingEnabled: check.homingEnabled },
    issues: [{ path: ['file'], rule: 'settingsMismatch', message }],
  })
}

/** `run.job.start { file }`: the plan run's steps with the file in place of the export (DF93). */
async function runFileJob(
  path: string,
  at: StartAt,
  ctx: JobContext,
): AsyncAppResult<RunJobResult> {
  const pause = new RunPause(() => ctx.services.machine, ctx)
  const unregister = pause.register()
  try {
    return pause.result(await runFileSteps(path, at, ctx, pause), 'run.job.start')
  } finally {
    pause.over()
    unregister()
  }
}

/** What a file's start streams. */
const fileProgram = (f: {
  readonly resume?: LineResume | undefined
  readonly lines: readonly string[]
  readonly file: PreparedGcodeFile
}): SenderProgram => f.resume?.resumed.program ?? { lines: f.lines, sections: f.file.sections }

/** DF1572: the check's `zeroNeeded`, by the rule the host refuses the start of `program` with. */
function zeroNeeded(program: SenderProgram): { zeroNeeded?: StartZero } {
  const needed = startZero(program)
  const tool = firstToolOf(program)
  return needed === undefined ? {} : { zeroNeeded: { ...needed, ...(tool && { tool }) } }
}

async function runFileSteps(
  path: string,
  at: StartAt,
  ctx: JobContext,
  pause: RunPause,
): AsyncAppResult<RunJobResult> {
  const where = 'run.job.start'
  const data = { file: path }
  const checked = await fileChecks(path, ctx.services, where, at)
  if (checked.isErr()) return checked
  const { m, file, workZero, lines, findings, air, resume } = checked.unwrap()
  // SF6: a start in the middle of an operation asks what is cut, as a plan's does
  if (resume !== undefined && air === undefined) {
    const stock = uncutKnown(fileUncut(resume, path, at.piece, m), where)
    if (stock.isErr()) return Err(stock.unwrapErr().withContext(where, data))
  }
  const program = fileProgram({ resume, lines, file })
  // DF129 RC5: what the run's lines refer to (the file as read), for an interruption
  const origin: RunOrigin = {
    programHash: resume?.preview.programHash ?? (await programHash(lines)),
    ...(resume === undefined
      ? {}
      : {
          resumed: {
            fromLine: resume.resumed.fromLine,
            leadIn: resume.resumed.leadIn.length,
            ...(resume.resumed.until === undefined ? {} : { until: resume.resumed.until }),
            lines,
          },
        }),
  }
  const heads = headChangesOf(m, program.lines, air !== undefined, where)
  if (heads.isErr()) return Err(heads.unwrapErr().withContext(where, data))
  const safe = laserSafetyGate(m, heads.unwrap().length > 0, at, where)
  if (safe.isErr()) return Err(safe.unwrapErr().withContext(where, data))
  if (findings.length > 0)
    return fail(
      'run.softLimit',
      `${findings.length} soft-limit finding(s) at the current work zero`,
      { where, data: { ...data, workZero: [...workZero], findings } },
    )
  // held for the job from here to the stream (no jog or work-zero change in between)
  const reserved = m.reserve(ctx.jobId)
  if (reserved.isErr()) return reserved
  const about: FileJobAbout = {
    file: { name: fileNameOf(path), path },
    ...zeroOfPiece(fileZeroMoved(m, path, resume?.preview.programHash)),
    origin,
    ...(air === undefined
      ? {}
      : {
          airPass: {
            lift: air.summary.lift,
            gap: air.summary.gap,
            waits: air.waits,
            lifted: air.lifted.flatMap((l) => streamedLine(l, origin.resumed) ?? []),
          },
        }),
  }
  const started = await startFile(path, program, ctx, m, workZero, pause, about, at)
  m.release(ctx.jobId)
  if (started.isErr()) return started
  const unbind = bindJobAbort(m, ctx)
  const ended = await started.unwrap().ended
  pause.over()
  unbind()
  if (ended.isErr()) return Err(ended.unwrapErr().withContext(where, data))
  return Ok({
    ...ended.unwrap(),
    warnings: [],
    file: path,
    ...(air === undefined ? {} : { airPass: true as const }),
  })
}

async function startFile(
  path: string,
  program: SenderProgram,
  ctx: JobContext,
  m: MachineService,
  workZero: readonly [number, number, number],
  pause: RunPause,
  about: FileJobAbout,
  at: StartAt,
): AsyncAppResult<RunningJob> {
  const where = 'run.job.start'
  // a pause before the stream parks the job here, before anything moves (DF82)
  await pause.beforeStart()
  if (pause.stopped) {
    pause.started(false)
    return fail('op.aborted', 'the run was stopped before it started', { where })
  }
  const prefix = about.airPass === undefined ? '' : 'Air pass · '
  ctx.progress({ done: 0, total: program.lines.length, label: `${prefix}started` })
  // the host refuses if the G54, the machine copy or the target changed since the check
  const started = await m.startJob(
    ctx.jobId,
    program,
    {
      progress: (p) => ctx.progress({ done: p.done, total: p.total, label: `${prefix}${p.label}` }),
      phase: (p) => pause.phase(p),
      go: pause.go,
    },
    {
      workZero,
      machineKey: m.machineKey ?? '',
      ...(at.laserSafety === true ? { laserSafety: true } : {}),
    },
    about,
  )
  pause.started(started.isOk(), started.isErr() ? started.unwrapErr() : undefined)
  if (started.isErr()) return Err(started.unwrapErr().withContext(where, { file: path }))
  return started
}
