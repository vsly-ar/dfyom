/**
 * Export of a plan's GRBL program: `exportPlan` (the path `plan.export` and run mode share)
 * regenerates missing or stale toolpaths, maps the plan to `ExportInput` and calls `exportProgram`;
 * the `plan.export` effect command writes the text through the `ExportFiles` port.
 * Doc: docs/architecture/grbl.md#plan-export-command; cache: docs/architecture/workers.md#toolpath-cache
 */
import { refuseStockShape } from '../plan/stock-gate'
import { z } from 'zod'
import { laserFilePath } from '../../shared/export-paths'
import { AppError } from '../../shared/errors/app-error'
import { Err, fail, Ok, type AppResult, type AsyncAppResult } from '../../shared/result'
import { defineCommand } from '../commands/define'
import type { JobProgress, Services } from '../commands/context'
import { planCutEdges, type OperationCutEdges } from '../plan/cut-edges'
import { chamferSteps } from '../plan/chamfer-steps'
import { PlanWarningSchema, type PlanWarning } from '../plan/checks'
import { planOperationInputs, type PlanOperationInput } from '../plan/inputs'
import { checkingHolderStock, holderStockFindings } from '../plan/holder-stock'
import { moduleFindings } from '../plan/module-clearance'
import { pinHoleFindings } from '../plan/pin-holes'
import { asCutStamps } from '../plan/in-process-stock'
import { PlanIdSchema, PlanRecordIdSchema, type SetupDTO } from '../plan/plan.dto'
import {
  awaitMachinedDoc,
  awaitPartFailed,
  bevelOvercutFindings,
  leftOutAt,
  partFailedFindings,
} from '../plan/left-out'
import { loadMachiningPlan, loadPlan, type LoadedPlan } from '../plan/plan'
import { tileGaps } from '../plan/tile-gaps'
import { foldVBitPairs, vBitAngleFindings } from '../plan/vbit-angle'
import { setupUncutFindings, uncutSummary } from '../plan/uncut-findings'
import {
  focusCountsFrom,
  laserMarks,
  laserMarksOf,
  millingPlan,
  planLaser,
  type LaserMark,
} from '../plan/laser-marks'
import { headerZero, setupAlignment, setupAlignmentErrors, setupZero } from '../plan/alignment'
import type { Region2dPort } from '../geometry/2d/port'
import type { ProgramTool, SetupHeader } from './program'
import { SKIN_PAUSE, skinPauseAt } from '../plan/passes/skin'
import {
  aidName,
  planOpLabel,
  planOpText,
  positionComment,
  UNKNOWN_OPERATION,
} from '../plan/labels'
import { hasBase } from '../plan/aids'
import { setupHeader, setupTiltLines } from '../plan/setup-header'
import { setupFixtureHeight } from '../plan/posed-size'
import { placementZero } from '../plan/tiling'
import { chooseSetup, setupStockSize } from '../plan/setups'
import { checkAllowed } from '../plan/status'
import { splitDismissed } from '../plan/finding-key'
import { cutPassMarkedFinding } from '../plan/passes/cut-pass'
import { touchOffPlaces, type TouchOffPlace } from '../plan/touch-off'
import {
  setupZReferences,
  zRefText,
  type ToolRunZRef,
  type ZRefCandidate,
} from '../plan/z-reference'
import type { ProjectDoc } from '../project/document'
import type { PartDTO } from '../design/part.dto'
import {
  cacheOf,
  ensureToolpath,
  inputOverreach,
  planUpstream,
  readsBefore,
  type ReadsBefore,
  withoutCutsOf,
} from '../toolpath/generate'
import {
  NOTHING_PROVEN,
  operationProven,
  sectionProven,
  type EarlierCuts,
} from '../plan/earlier-cuts'
import type { Vec3 } from '../toolpath/model'
import { facingRows, toolpathTool } from '../toolpath/inputs'
import { inOneMode, type ToolpathCache } from '../toolpath/cache'
import { cutTest } from '../plan/cut'
import {
  failedFinding,
  overcutAsk,
  overcutFindings,
  oldSplitFindings,
  overcutHints,
  overcutPart,
} from '../plan/overcut'
import { misplacedCopyFindings } from '../plan/misplaced-copies'
import { maxOverreach, type Overreach } from '../toolpath/overreach'
import {
  idleSection,
  machiningSections,
  passName,
  sectionToolpath,
  wholeOperations,
  type MachiningSection,
} from '../plan/passes/sections'
import { isLaserType } from '../plan/passes/model'
import {
  exportingProgram,
  exportProgram,
  type ExportInput,
  type ExportLaser,
  type ExportOperation,
  type ExportPass,
  type ProgramExport,
  type TravelFit,
} from './export'
import { openWarningsAfter, OpenWarningsSchema } from './open-warnings'
import { gcodeFileStem } from './file-name'
import { keepingProgram, type ExportServices } from './kept-programs'
import { usesMachineCoordinates, type PostOptions } from './grbl/post'
import { splitAtLaser, type LaserSplit } from './laser-split'
import { fitName, MAX_LINE_BYTES, sanitizeComment } from './grbl/format'
import { machineKeyOf } from '../run/machine-key'
import { ranMoves } from '../run/moves-now'
import type { RanMoves } from '../run/ran-moves'
import { travelBox } from '../run/grbl/envelope'
import { holdsTool, spindleToolKey, type ToolInSpindle } from '../run/spindle-tool'
import { cachingSetupLinks, linkSettings } from '../plan/setup-links'
import { inSlices } from '../plan/slices'
import { aborted, finish, type Stepped } from '../workers/steps'
import type { LinkSettings, SetupLinks } from '../toolpath/links'
import type { Toolpath } from '../toolpath/model'
import { resolveHolder } from '../library/holder'
import type { Tool } from '../library/tool'
import {
  checkOperations,
  holderSizes,
  moveFindings,
  staticWorkholdingFindings,
} from '../plan/workholding/findings'
import type { HolderSizes } from '../plan/workholding/envelope'
import { stockChangedFindings } from '../plan/snapshot'
import { deviceLabel } from '../plan/workholding/devices'
import { itemSummary, lengthText } from '../plan/workholding/items'
import { setupWorkholding } from '../plan/workholding/setup'
import {
  earlierSetups,
  type Before,
  holderBefore,
  engagementFinding,
  exportTravel,
  materialMessage,
  materialRule,
  materialParams,
  rimGap,
  type RimGap,
  checkingSetupMaterial,
  unsureFinding,
} from '../plan/material-check'
import { earlierUnknownFinding, earlierUnknownText } from '../plan/earlier-unknown'
import { ownerFindings } from '../plan/passes/roughing'
import {
  standingFinding,
  standingMessage,
  standingParams,
  standingRule,
  stepdownOf,
} from '../plan/standing-material'
import type { MaterialStanding } from '../toolpath/standing-material'
import { entryHits } from '../toolpath/entry-guard'
import { deeperThanPlanned, type CutDepths, type MaterialHit } from '../toolpath/material-check'

/** The generator string of exported programs' header, without the app version. */
export const PROGRAM_GENERATOR = 'DFYOM'

/** `DFYOM <version>` (the app's version, injected as `services.appVersion`), else `DFYOM`. */
export function programGenerator(appVersion: string | undefined): string {
  return appVersion === undefined || appVersion === ''
    ? PROGRAM_GENERATOR
    : `${PROGRAM_GENERATOR} ${appVersion}`
}

/**
 * gCode with its `Generator:` header line reduced to `DFYOM` (no version), so golden files stay
 * the same for every version and commit (tests only compare programs this way).
 */
export function withoutAppVersion(gcode: string): string {
  return gcode.replace(/^\(Generator: DFYOM [^)]*\)$/m, `(Generator: ${PROGRAM_GENERATOR})`)
}

/** gCode file extensions `plan.export` writes (case-insensitive). */
export const GCODE_EXTENSIONS = ['.nc', '.gcode', '.ngc'] as const

/** The file name (last segment, `/` or `\\` separated) has a stem and a gCode extension. */
export function isGcodeFileName(path: string): boolean {
  const name = (path.split(/[\\/]/).at(-1) ?? '').toLowerCase()
  return GCODE_EXTENSIONS.some((ext) => name.endsWith(ext) && name.length > ext.length)
}

/** A `plan.export` target naming a folder: it ends in `/` or `\\` (DF62). */
export function isFolderTarget(path: string): boolean {
  return /[\\/]$/.test(path)
}

/**
 * Writes an exported text file; src/main implements it with an atomic write
 * (src/main/persistence/export-file.ts). Injected as `services.exportFiles`.
 */
export interface ExportFiles {
  /**
   * `target`: an absolute path. An existing file is replaced only with `confirm`
   * (`input.malformed`, rule `confirmOverwrite`); a directory is never replaced.
   */
  write(
    target: string,
    text: string,
    opts: {
      readonly confirm: boolean
      /** Files written right after it: one that exists refuses this one too, without `confirm`. */
      readonly free?: readonly string[]
    },
  ): AsyncAppResult<{ readonly filePath: string }>
}

export interface PlanExportOptions {
  /** The setup whose program to export; required when the plan has several (task E2). */
  readonly setupId?: string
  /** MPos of the work zero (the connected controller's G54): enables the soft-limit check. */
  readonly workZero?: Vec3
  /** DF174: the connected controller's travel box when not `[−travel, 0]` (`connectedTravelBox`). */
  readonly travelBox?: { readonly min: Vec3; readonly max: Vec3 }
  /** DF1587: `workZero` is the virtual machine's, whose tools are all of one length. */
  readonly sameZero?: boolean
  /** Header `Generator:` text; default `PROGRAM_GENERATOR`. */
  readonly generator?: string
  /** Aborts a running regeneration (`op.aborted`). */
  readonly signal?: AbortSignal
  /** Per plan operation while toolpaths are checked or regenerated. */
  readonly progress?: (p: JobProgress) => void
  /**
   * Section resume (hardening M5): the plan operation of the setup to start at, with the safe
   * re-entry (docs/modes/run-machine.md#section-resume-m5); another id is `input.malformed`, rule
   * `unknownOperation`.
   */
  readonly resumeFrom?: string
  /**
   * Hardening DF208: false = the first tool is not in the spindle (a setup change from another
   * tool): its tool change pauses like any other (`PostOptions.firstToolLoaded`). Default true.
   */
  readonly firstToolLoaded?: boolean
  /**
   * Hardening DF226 RO4: with `resumeFrom`, the operation's tool is still in the spindle (a start
   * at an operation of the stopped one's tool, `run.job.start { keepTool }`): its tool
   * change does not pause (DF69's off-top Z reference still does). The caller checks the tool.
   * Doc: docs/modes/run-operations.md#stop-this-operation-and-start-the-next
   */
  readonly keepTool?: boolean
  /**
   * Hardening DF712: what the spindle holds, for a run from the program's start: another tool than
   * the program's first, or none known, pauses at the first one as `firstToolLoaded: false` does.
   * Doc: docs/modes/run.md#the-tool-in-the-spindle-hardening-df712
   */
  readonly inSpindle?: ToolInSpindle
  /**
   * Hardening DF691: what is proven cut before the program starts (a run's start: `earlierCuts`).
   * A toolpath counts on an earlier operation only when the program cuts it first or it is proven.
   * Absent: with `resumeFrom` nothing is proven; else the program is the plan's in its order (a
   * saved file), the earlier setups cut.
   * Doc: docs/modes/run-operations.md#starting-past-an-unfinished-operation-hardening-df691
   */
  readonly earlier?: EarlierCuts
  /** v0.5 RV10: follow a surface map (`ExportInput.heightMap`, docs/modes/run-surface.md). */
  readonly heightMap?: ExportInput['heightMap']
  /** DF234 LZ6: laser work as a file of its own too (`PlanExport.split`), for a saved export. */
  readonly split?: boolean
  /** An air pass (`ExportInput.airPass`, docs/modes/run-air-pass.md); a run's, never a saved file's. */
  readonly airPass?: ExportInput['airPass']
  /**
   * Continue anyway: a program that cuts into the designed part is written, its overcuts among the
   * warnings (docs/architecture/stock-model.md#continue-anyway). Absent = `plan.overcut` fails it.
   */
  readonly acceptOvercut?: boolean
}

export interface PlanExport extends ProgramExport {
  /** The exported setup (one program per setup). */
  readonly setupId: string
  /**
   * DF234 LZ6: the program as two files for senders without DFYOM's head change; only with laser
   * work (docs/architecture/grbl.md#split-files).
   */
  readonly split?: LaserSplit
  /** Plan operations whose toolpath was missing or stale and was generated, in machining order. */
  readonly regenerated: readonly string[]
  /**
   * What the comparison with the design found, dismissed findings too (`none`: also when nothing
   * was compared); `unknown`: it could not be made.
   */
  readonly overcut: 'none' | 'found' | 'unknown'
  /** Whether the soft-limit check ran (only with `workZero`). */
  readonly softLimitChecked: boolean
  /** DF1388: why rapids at the tool's edge were not all checked; absent: all were. */
  readonly rimGap?: RimGap
  /** Links lowered below the clearance height (DF64). */
  readonly lowLinks: number
  /** The first line (1-based) of each plan operation in the program, in machining order. */
  readonly operationLines: readonly {
    readonly planOperationId: string
    readonly fromLine: number
  }[]
  /**
   * DF691: the plan operations whose moves are not the full program's, because an operation not
   * proven finished changed their toolpath or a link: their lines cannot be mapped to the full
   * program's.
   */
  readonly apart: readonly string[]
  /**
   * DF1167: the stretches of chamfer edges the program cuts, for the run marks
   * (docs/modes/cut-state.md#which-edges-a-run-cut-df1167).
   */
  readonly cutEdges: readonly OperationCutEdges[]
  /**
   * DF691: whether the program may start at `line` (1-based), up to line `until`: an operation
   * from there on that counts on one left out and not proven refuses it (`plan.check`, rule
   * `earlierUnfinished`). `whole`: the operation the line is in was cut up to the line.
   */
  startAtLine(
    line: number,
    until: number | undefined,
    whole: boolean,
    cuts: EarlierCuts,
  ): AppResult<void>
  /**
   * DF1186: what the plan cuts before this program starts (before `line`'s operation, for a start
   * at a line): the operations of the earlier setups and of this one, each with its own id when no
   * section of it is left, and its passes.
   */
  cutBeforeStart(line?: number): { readonly operationId: string; readonly ids: readonly string[] }[]
  /**
   * DF1121: the plan's own toolpath of each operation of the setup, as the run record keeps it (not
   * the one made without an unproven operation: the plan's says which version of the app cut).
   */
  ranMoves(): Readonly<Record<string, RanMoves>>
}

const neverAborted = new AbortController().signal

/**
 * `exportedPlan`, or the program kept of exactly the same inputs (alpha PF3, kept-programs.ts):
 * the one "Start run?" checked is the one Start runs.
 * Doc: docs/architecture/grbl.md#a-program-is-made-once-alpha-pf3
 */
export const exportPlan = (
  stored: ProjectDoc,
  planId: string,
  services: ExportServices,
  opts: PlanExportOptions = {},
): AsyncAppResult<PlanExport> => {
  // DF1532: every program of a plan comes through here, also one kept from before
  const shape = refuseStockShape(stored, planId, 'plan.export')
  if (shape.isErr()) return Promise.resolve(Err(shape.unwrapErr()))
  return keepingProgram(stored, planId, services, opts, (s) =>
    exportedPlan(stored, planId, s, opts),
  )
}

/**
 * The GRBL program of one setup of a plan (`opts.setupId`, or the only setup; `plan.setup`, rule
 * `setupRequired`, when the plan has several and none is named). Fails like
 * `plan.toolpath.generate` on the setup's plan findings, with `plan.status` for an archived plan, `post.noMachine` without a machine copy
 * (before any generator runs) and with the first generator error (context names the plan
 * operation); toolpaths generated before it stay cached.
 */
async function exportedPlan(
  stored: ProjectDoc,
  planId: string,
  services: ExportServices,
  opts: PlanExportOptions,
): AsyncAppResult<PlanExport> {
  const where = 'plan.export'
  const cache = cacheOf(services, where)
  if (cache.isErr()) return cache
  // RE4: chamfers whose edge is gone are not in the program (docs/modes/edge-chamfers.md)
  const machined = await awaitMachinedDoc(stored, planId, services, opts.signal ?? neverAborted)
  if (machined.isErr()) return Err(machined.unwrapErr().withContext(where, { planId }))
  const doc = machined.unwrap()
  // DF1435: the long checks give the event loop a turn in between (workers.md#an-export-in-slices)
  const sliced = async <T>(steps: Stepped<T>): AsyncAppResult<T> => {
    const done = await inSlices(steps, () => opts.signal?.aborted === true)
    return done === 'aborted' ? aborted(where) : Ok(done.value)
  }
  const loaded = loadPlan(doc, planId, where)
  if (loaded.isErr()) return loaded
  // DF234 LZ4: the laser marks are drawn after everything milled, which never sees them
  const whole = loaded.unwrap()
  const plan = millingPlan(whole)
  const allowed = checkAllowed(planId, plan.dto.status, where)
  if (allowed.isErr()) return allowed
  if (plan.machine.isNone())
    return fail('post.noMachine', 'gCode export needs a machine', { where, data: { planId } })
  // one program per setup (task E2, docs/modes/plan-v0.2.md#implementation-task-e2)
  const chosen = chooseSetup(plan.setups, opts.setupId, where)
  if (chosen.isErr()) return Err(chosen.unwrapErr().withContext(where, { planId }))
  const setup = chosen.unwrap().setup
  const setupIndex = plan.setups.findIndex((s) => s.id === setup.id)
  // DF1373: what tile 1 cuts and this tile has no copy of is never left out without a word
  const gaps = tileGaps(whole.dto, setup.id).map(({ planOperationId, label }) => ({
    path: [planOperationId],
    rule: 'tileGap',
    message: `${label} is cut in tile 1 but missing in ${setup.name}: remove it, or remove the tiling`,
    params: { setupId: setup.id, operation: label },
  }))
  if (gaps[0] !== undefined)
    return fail('plan.tiling', gaps[0].message, {
      where,
      data: { planId, setupId: setup.id },
      issues: gaps,
    })
  // only this setup's findings block its program (as plan.toolpath.generate per operation)
  const inputs = planOperationInputs(
    doc,
    planId,
    setup.operations.map((o) => o.id),
    services.region2d,
  )
  if (inputs.isErr()) return inputs
  const ops = [...inputs.unwrap()]
  const marked = laserOfSetup(whole, setup.id, opts, services.region2d)
  // PW7: a resume at an operation, or at one of its passes (that pass then starts a section)
  const resumePass = setup.passes.find((p) => p.id === opts.resumeFrom)
  const resumeOp = resumePass?.targets[0]?.op ?? opts.resumeFrom
  const resumeAt =
    opts.resumeFrom === undefined ? undefined : ops.findIndex((x) => x.planOperationId === resumeOp)
  // (a resume at a laser mark has its own refusal)
  if (resumeAt === -1 && marked.isErr())
    return Err(marked.unwrapErr().withContext(where, { planId }))
  const gone =
    resumeAt === -1 ? leftOutAt(stored, planId, opts.resumeFrom ?? '', services) : undefined
  if (gone !== undefined)
    return fail('input.malformed', gone, {
      where,
      data: { planId, setupId: setup.id },
      issues: [{ path: ['from'], rule: 'notCut', message: gone }],
    })
  if (resumeAt === -1 || (resumeAt !== undefined && ops[resumeAt]!.cut === true))
    return fail('input.malformed', `operation ${opts.resumeFrom} is not in this setup`, {
      where,
      data: { planId, setupId: setup.id },
      issues: [
        { path: ['from'], rule: 'unknownOperation', message: 'not an operation of the setup' },
      ],
    })
  // DF831: a setup that mills nothing is its laser work after the tool that takes Z0
  const drawnOnly =
    ops.length === 0 && laserMarksOf(whole.setups.find((s) => s.id === setup.id)!).length > 0
  if (ops.length === 0 && !drawnOnly) {
    // RE4: all it has is chamfers that are not cut
    const only = stored.plans[planId]?.setups.find((s) => s.id === setup.id)?.operations.length
    const message =
      only === undefined || only === 0
        ? 'the plan has no operations to export'
        : `${setup.name} cuts nothing: the edges of its chamfers are gone or cannot be cut yet`
    return fail('plan.check', message, {
      where,
      data: { planId },
      issues: [{ path: ['planId'], rule: 'empty', message }],
    })
  }
  // DF135: already-cut operations are generated (their removal counts for the links) but never
  // exported; a setup with only cut ones has no program (docs/modes/cut-state.md)
  if (!drawnOnly && ops.every((x) => x.cut === true))
    return fail('plan.check', `${setup.name} is cut: every operation is already cut`, {
      where,
      data: { planId, setupId: setup.id },
      issues: [
        {
          path: [setup.id],
          rule: 'allCut',
          message: 'every operation of the setup is already cut',
          params: { setupId: setup.id },
        },
      ],
    })
  if (marked.isErr()) return Err(marked.unwrapErr().withContext(where, { planId }))
  const laserOps = marked.unwrap()
  // DF69: the setup's Z references; their errors block its program like a plan finding
  const zRefs = setupZReferences(plan, setup.id, services.region2d)
  const zErrors = [...zRefs.values()].flatMap((r) =>
    r.findings.filter((f) => f.severity === 'error'),
  )
  const firstZ = zErrors[0]
  if (firstZ !== undefined)
    return fail('plan.check', firstZ.message, {
      where,
      data: { planId },
      issues: zErrors.map((f) => ({
        path: [f.planOperationId ?? planId, 'zRef'],
        rule: f.rule,
        message: f.message,
        params: f.params,
      })),
    })
  // alignment phase 1: the setup's alignment errors block its program like a plan finding
  const alignErrors = setupAlignmentErrors(plan, setup.id, services.region2d)
  const firstAlign = alignErrors[0]
  if (firstAlign !== undefined)
    return fail('plan.check', firstAlign.message, {
      where,
      data: { planId },
      issues: alignErrors.map((f) => ({
        path: [setup.id, 'alignment'],
        rule: f.rule,
        message: f.message,
        params: f.params,
      })),
    })
  if (drawnOnly)
    return exportDrawnOnly(stored, doc, plan, setup, setupIndex, laserOps, services, opts).mapErr(
      (e) => e.withContext(where, { planId }),
    )
  const total = ops.length
  const generatedOps: { toolpath: Toolpath; ids: string[]; label: string }[] = []
  const reachesOps: Overreach[] = []
  const regenerated: string[] = []
  // SM-8: what a pass that reads the truth is seeded from
  const upstream = planUpstream(doc, planId, services.region2d)
  const part = plan.dto.design.part
  for (const [i, input] of ops.entries()) {
    const id = input.planOperationId
    const ids = input.operations.map((o) => o.id)
    // progress names the operation, never its id (DF43: "Export: Pocket 1: pass 2/4")
    const label = passNamed(
      plan.setups,
      id,
      planOpLabel(part, { designOperationIds: ids, ...aidName(plan.dto, id) }),
    )
    opts.progress?.({ done: i, total, label })
    const tp = await ensureToolpath(
      cache.unwrap(),
      services.workers,
      input,
      {
        signal: opts.signal ?? neverAborted,
        progress: (p) =>
          opts.progress?.({
            done: i,
            total,
            label: p.label === undefined ? label : `${label}: ${p.label}`,
          }),
      },
      services.region2d,
      upstream,
    )
    if (tp.isErr()) return Err(tp.unwrapErr().withContext(where, { planId, planOperationId: id }))
    if (tp.unwrap().status === 'generated') regenerated.push(id)
    const toolpath = tp.unwrap().toolpath
    reachesOps.push(inputOverreach(input, toolpath))
    generatedOps.push({ toolpath, ids, label })
  }
  // DF691: an operation counts on an earlier one only when this program cuts it first or it is
  // proven; else it is generated as the plan would cut it without that one (`withoutCutsOf`)
  const sections = machiningSections(setup, resumePass?.id).filter((x) =>
    ops.some((o) => o.planOperationId === x.planOperationId),
  )
  const startSection =
    resumeAt === undefined
      ? 0
      : resumePass !== undefined
        ? sections.findIndex((x) => x.passes[0]?.id === resumePass.id)
        : sections.findIndex((x) => x.planOperationId === resumeOp)
  // (read as asked: an operation's toolpath may be exchanged below)
  const order = new SectionOrder(setup, ops, sections, (id) => {
    const i = ops.findIndex((x) => x.planOperationId === id)
    return generatedOps[i]?.toolpath
  })
  const inOrder = opts.earlier === undefined && resumeAt === undefined
  const earlier = opts.earlier ?? NOTHING_PROVEN
  const reads: ReadsBefore[] = []
  // DF1225: what the program's own toolpath of each operation was made without, and what it reads
  const made: { readonly without: ReadonlySet<string>; readonly reads: ReadsBefore }[] = []
  // the operations as the full program cuts them, before any is exchanged below
  const planned = { ops: [...ops], generated: [...generatedOps], reaches: [...reachesOps] }
  let exchanged = false
  const quiet = { signal: opts.signal ?? neverAborted, progress: () => undefined }
  // the plan's own order, each operation in one piece: everything before it is cut first
  const inPlace = inOrder && wholeOperations(setup, sections)
  for (const [i, input] of inPlace ? [] : ops.entries()) {
    const got = await readsBefore(
      cache.unwrap(),
      services.workers,
      input,
      generatedOps[i]!.toolpath,
      quiet,
      services.region2d,
      upstream,
    )
    if (got.isErr())
      return Err(
        got.unwrapErr().withContext(where, { planId, planOperationId: input.planOperationId }),
      )
    reads.push(got.unwrap())
    made.push({ without: new Set(), reads: got.unwrap() })
    const first = order.first(input.planOperationId, startSection)
    if (input.cut === true || first === undefined) continue
    const without = new Set(
      got
        .unwrap()
        .earlier.filter((id) => !order.cutBefore(id, first, startSection, earlier, inOrder)),
    )
    const own = withoutCutsOf(doc, input, got.unwrap(), without, services.region2d)
    const at = { planId, planOperationId: input.planOperationId }
    if (own.isErr()) return Err(own.unwrapErr().withContext(where, at))
    const other = own.unwrap()
    if (other === undefined) {
      made[i] = { without, reads: got.unwrap() }
      continue
    }
    const tp = await ensureToolpath(
      cache.unwrap(),
      services.workers,
      other.input,
      quiet,
      services.region2d,
      other.upstream,
    )
    if (tp.isErr()) return Err(tp.unwrapErr().withContext(where, at))
    const now = await readsBefore(
      cache.unwrap(),
      services.workers,
      other.input,
      tp.unwrap().toolpath,
      quiet,
      services.region2d,
      other.upstream,
    )
    if (now.isErr()) return Err(now.unwrapErr().withContext(where, at))
    made[i] = { without, reads: now.unwrap() }
    // the plan still shows the operation's served toolpath
    cache.unwrap().remember(planId, input.planOperationId, input.inputHash)
    exchanged = true
    ops[i] = other.input
    generatedOps[i] = { ...generatedOps[i]!, toolpath: tp.unwrap().toolpath }
    reachesOps[i] = inputOverreach(other.input, tp.unwrap().toolpath)
  }
  // PW7: the program is cut in sections, consecutive passes of one operation in the setup's pass
  // order; an operation whose passes are together is one section, its whole toolpath
  const units = machiningUnits(setup, ops, generatedOps, reachesOps, plan, resumePass?.id)
  const { all, generated, reaches } = units
  const kept = all.flatMap((x, i) => (x.cut === true ? [] : [i]))
  const resumeFrom = resumeAt === undefined ? undefined : startSection
  // tiling (DF184): an operation with nothing in this tile is left out of its program; so is a
  // section that cuts nothing (DF1160)
  const program = kept.filter(
    (i) =>
      !order.idle(i) &&
      (all[i]!.tileClip === undefined || generated[i]!.toolpath.passes.length > 0),
  )
  // a start at a pass that cuts nothing is one at what is cut next
  const exportedFrom =
    resumeFrom === undefined ? undefined : program.findIndex((i) => i >= resumeFrom)
  if (exportedFrom === -1) {
    const message = `${generated[resumeFrom!]!.label} cuts nothing and nothing is cut after it: start at an earlier operation`
    return fail('input.malformed', message, {
      where,
      data: { planId, setupId: setup.id },
      issues: [{ path: ['from'], rule: 'notCut', message }],
    })
  }
  // DF64: links between operations over the in-process stock (docs/modes/safe-links.md)
  const settings = linkSettings(setup, plan.stock, plan.machine, cache.unwrap().trustSetup)
  // DF224, DF225: the earlier setups of the face (other tiles included) seed the travel pass and
  // the material check
  const read = await earlierSetups(
    doc,
    plan,
    all,
    { workers: services.workers, toolpaths: cache.unwrap() },
    opts.signal ?? neverAborted,
    services.region2d,
  )
  // DF1317: without one that cannot be generated its cut is unknown
  const before = read.missing.length === 0 ? read.before : undefined
  // DF696: an earlier setup's operation not proven stands, as one of this setup left out does
  const provenBefore = (
    cuts: EarlierCuts,
    setups: readonly Before[] | undefined = before,
  ): readonly Before[] | undefined =>
    inOrder
      ? setups
      : setups?.filter(
          (b) => b.input.cut === true || operationProven(b.input.planOperationId, cuts),
        )
  const under = provenBefore(earlier)
  // a section resume (M5): the operations left out are cut, so they lower the field and the
  // resumed operation's re-entry is planned over what they left; it starts as generated, from the
  // clearance height (safe-links.md#travel-pass-df225-t2). The travel pass runs with full
  // retraction too.
  const from = resumeFrom ?? 0
  const travelSeed = (
    k: readonly number[],
    inputs: readonly PlanOperationInput[],
    setups: readonly Before[] | undefined,
  ) =>
    exportTravel(
      plan,
      k.map((i) => inputs[i]!),
      setups,
      services.region2d,
    )
  // (an operation the program leaves out is never linked into or out of, DF1397)
  const inProgramAt = new Set(program)
  const linksOver = function* (
    k: readonly number[],
    start: number,
    setups: readonly Before[] | undefined,
    { all, generated } = units,
  ): Stepped<ReturnType<typeof indexedLinks>> {
    return indexedLinks(
      k,
      yield* cachingSetupLinks(
        k.map((i) => {
          const x = all[i]!
          const out = i < start || !inProgramAt.has(i)
          return out && x.cut !== true ? { ...x, cut: true } : x
        }),
        k.map((i) => generated[i]!.toolpath),
        settings,
        travelSeed(k, all, setups),
      ),
    )
  }
  // DF691: an operation left out that is not proven finished stands: it does not lower the field,
  // so the rapids rise over it, and what still runs into it is refused
  const every = all.map((_, i) => i)
  const standing = every.filter((i) => i < from && !order.proven(i, earlier))
  const there = every.filter((i) => !standing.includes(i))
  const linked = await sliced(linksOver(there, from, under))
  if (linked.isErr()) return linked
  const links = linked.unwrap()
  const label = (id: string): string => {
    const own = plan.setups.find((x) => x.operations.some((o) => o.id === id))
    const o = own?.operations.find((x) => x.id === id)
    if (own === undefined || o === undefined) return UNKNOWN_OPERATION
    const name = passNamed(plan.setups, id, planOpLabel(part, { ...o, ...aidName(plan.dto, id) }))
    return own.id === setup.id ? name : `${name} in ${own.name}`
  }
  const readsOf = (i: number) =>
    reads[ops.findIndex((o) => o.planOperationId === all[i]!.planOperationId)]
  // DF696: the earlier setups' operations not proven that cut in the region of one of `among`
  const standingSetups = (among: readonly number[], cuts: EarlierCuts): string[] => {
    const ids = new Set(among.flatMap((i) => readsOf(i)?.meets ?? []))
    return inOrder
      ? []
      : plan.setups
          .slice(0, setupIndex)
          .flatMap((x) => x.operations.map((o) => o.id))
          .filter((id) => ids.has(id) && !operationProven(id, cuts))
  }
  // what is not known to be finished where `among` cut, in the order it would be cut
  const missing = (
    among: readonly number[],
    stands: readonly number[],
    cuts: EarlierCuts,
  ): string[] => {
    const known = provenBefore(cuts) ?? []
    const named = [
      ...standingSetups(among, cuts).map(label),
      ...stands.map((i) => generated[i]!.label),
    ]
    // a link may pass over an operation that none of them meets
    const any = (before ?? [])
      .filter((b) => !known.includes(b))
      .map((b) => label(b.input.planOperationId))
    return [...new Set(named.length > 0 ? named : any)]
  }
  // DF1121: finished, but by a toolpath of an earlier version of the app
  const changed = new Set([...(opts.earlier?.changed ?? [])].map(label))
  // DF1629: finished, and changed in the plan since
  const edited = new Set([...(opts.earlier?.edited ?? [])].map(label))
  const since = opts.earlier?.unsure === undefined ? '' : `. ${opts.earlier.unsure}`
  const finishedOtherwise = (names: readonly string[]): string =>
    since +
    changedToolpath(names.filter((n) => changed.has(n))) +
    editedSince(names.filter((n) => edited.has(n)))
  // DF1692: why an operation does not count as cut: the last run may well have finished it, on
  // another piece or at another zero for all the app knows
  const otherwise = new Set([...changed, ...edited])
  const notCounted = (name: string): string =>
    opts.earlier?.newPiece === true
      ? 'not cut on the new piece'
      : otherwise.has(name)
        ? 'not cut as the plan has it now'
        : opts.earlier === undefined
          ? 'not known to be finished'
          : 'not known to be cut on this piece, at this X/Y zero'
  // (in Run the operator can say it is cut, in the words of the tick there)
  const ticked = opts.earlier !== undefined && opts.earlier.newPiece !== true
  const whereUnfinished = (names: readonly string[]): string =>
    names.length === 0
      ? ''
      : ` where ${unfinishedAdvice(names, notCounted, ticked)}${finishedOtherwise(names)}`
  // the same for a client's own words (the pre-flight's "Earlier operation not finished")
  const afterOf = (names: readonly string[]) =>
    names.length === 0 ? {} : { after: names.join(', ') }
  const linkHits = links.collisions.filter((c) => c.travel === undefined)
  if (linkHits.length > 0) {
    const names = missing(
      linkHits.map((c) => c.index),
      standing,
      earlier,
    )
    const notFinished = whereUnfinished(names)
    return fail(
      'plan.links.collision',
      `a link between operations would hit the material${notFinished}`,
      {
        where,
        data: { planId, setupId: setup.id },
        issues: linkHits.map((c) => ({
          path: [all[c.index]!.planOperationId, 'link'],
          rule: 'collision',
          message: `the link into this operation runs at Z ${c.to[2]}, below the safe Z ${c.needed}${notFinished}`,
          params: { z: c.to[2], needed: c.needed, ...afterOf(names) },
        })),
      },
    )
  }
  // DF225 T2: a move of an operation's own that breaks TV-1 and that the travel pass cannot raise
  // (its descent ends in material, or it is fed): the export stops with the move
  const stuckIn = (over: typeof links): MaterialHit[] =>
    over.collisions.flatMap((c): MaterialHit[] =>
      c.travel === undefined
        ? []
        : [
            {
              index: c.index,
              kind: 'travel',
              role: c.travel.role,
              rapid: c.travel.rapid,
              at: c.to[2] <= c.from[2] ? c.to : c.from,
              material: c.travel.material,
              limit: Math.min(c.to[2], c.from[2]) - (c.needed - c.travel.material),
              ...(c.travel.raw === undefined ? {} : { raw: c.travel.raw }),
            },
          ],
    )
  const stuck = stuckIn(links)
  const linkedPath = (i: number) => links.toolpaths.get(i) ?? generated[i]!.toolpath
  // the operations of `among` whose moves are others than with the links `over` the toolpaths `of`;
  // the approach of the one at `start` is the re-entry's own
  const differing = (
    over: typeof links,
    among: readonly number[],
    start: number,
    of: typeof generated = generated,
  ) =>
    among.filter(
      (k) => !sameFrom(linkedPath(k), over.toolpaths.get(k) ?? of[k]!.toolpath, k === start),
    )
  const origin = exchanged
    ? machiningUnits(setup, planned.ops, planned.generated, planned.reaches, plan, resumePass?.id)
    : units
  const asPlanned =
    exchanged || standing.length > 0 || under?.length !== before?.length
      ? await sliced(linksOver(every, from, before, origin))
      : undefined
  if (asPlanned?.isErr() === true) return Err(asPlanned.unwrapErr())
  const apart =
    asPlanned === undefined
      ? []
      : differing(
          asPlanned.unwrap(),
          program.filter((k) => k >= from),
          from,
          origin.generated,
        ).map((k) => all[k]!.planOperationId)
  // DF224, DF225 T1: no cutting or travel move into material still there (other tiles, earlier
  // setups); travel by role (TV-1), unplanned cuts of leads and links a warning (TV-2); after the
  // travel pass (T2) a travel hit of the check is a bug
  const inProgramSet = new Set(program.filter((i) => i >= from))
  const materialRun = await sliced(
    checkingSetupMaterial(
      plan,
      there.map((i) => all[i]!),
      there.map((i) => (inProgramSet.has(i) ? linkedPath(i) : undefined)),
      there.map((i) => generated[i]!.toolpath),
      provenBefore(earlier, read.before),
      services.region2d,
    ),
  )
  if (materialRun.isErr()) return materialRun
  const materialResult = materialRun.unwrap()
  if (materialResult.isErr())
    return Err(materialResult.unwrapErr().withContext(where, { planId, setupId: setup.id }))
  const checkedMoves = materialResult.unwrap()
  // DF1317: checked with the metal of an earlier cut that cannot be generated still there: a hit is
  // refused as ever, but what it leaves over a floor or beside a link says nothing
  const found =
    read.missing.length === 0
      ? checkedMoves
      : { hits: checkedMoves.hits, engagements: [], standing: [] }
  // DF1388: said in the result, not as a warning: nothing is wrong with the program
  const unread = rimGap(plan, all, found, read.missing.length > 0)
  const hits = found.hits.map((h) => ({ ...h, index: there[h.index]! }))
  // DF1314: a chamfer or Line cut again, where the run's mark does not settle it: said, not refused
  const unsure = hits.filter((h) => h.unsure === true)
  const material = {
    hits: hits.filter((h) => h.unsure !== true),
    engagements: found.engagements.map((g) => ({ ...g, index: there[g.index]! })),
    // DF1115: what the program's clearing and slope finishes leave above their floors
    standing: found.standing.map((s) => ({ ...s, index: there[s.index]! })),
  }
  // DF691: whatever an unproven operation was to clear, no cut goes deeper for it than planned:
  // than the operation goes in the full program, or than its stepdown
  const measured = function* (
    u: Pick<MachiningUnits, 'all' | 'generated'>,
    k: readonly number[],
    over: typeof links,
    setups: readonly Before[] | undefined,
  ): Stepped<AppResult<{ hits: MaterialHit[]; deepest: ReadonlyMap<number, CutDepths> }>> {
    const checked = yield* checkingSetupMaterial(
      plan,
      k.map((i) => u.all[i]!),
      k.map((i) =>
        u.all[i]!.cut === true ? undefined : (over.toolpaths.get(i) ?? u.generated[i]!.toolpath),
      ),
      k.map((i) => u.generated[i]!.toolpath),
      setups,
      services.region2d,
      true,
    )
    return checked.map((c) => ({
      hits: c.hits.flatMap((h) => (h.unsure === true ? [] : [{ ...h, index: k[h.index]! }])),
      deepest: new Map([...(c.deepest ?? [])].map(([n, d]) => [k[n]!, d])),
    }))
  }
  // a move into material still there (travel by TV-1, a cut above the cutting height)
  const intoMaterial = (
    blocked: readonly MaterialHit[],
    stands: readonly number[],
    cuts: EarlierCuts,
  ): AppResult<void> => {
    // a travel hit first: the code says what kind of move (plan.travel.collision, else plan.check)
    const first = blocked.find((h) => h.kind === 'travel') ?? blocked[0]
    if (first === undefined) return Ok(undefined)
    const names = missing([first.index], stands, cuts)
    const unknown = read.missing.length === 0 ? '' : ` (${earlierUnknownText(plan, read.missing)})`
    // DF1169: a chamfer beside a slope left in steps says so
    const messageOf = (h: MaterialHit) =>
      materialMessage(h, chamferSteps(plan, all[h.index]!) !== undefined, all[h.index]!.setup)
    return fail(
      first.kind === 'travel' ? 'plan.travel.collision' : 'plan.check',
      `${generated[first.index]!.label}: ${messageOf(first)}${whereUnfinished(names)}${unknown}`,
      {
        where,
        data: { planId, setupId: setup.id },
        issues: blocked.map((h) => ({
          path: [all[h.index]!.planOperationId, h.kind === 'travel' ? 'travel' : 'cut'],
          rule: materialRule(h, all[h.index]!.setup),
          message: `${generated[h.index]!.label}: ${messageOf(h)}`,
          params: { ...materialParams(h, all[h.index]!.setup), ...afterOf(names) },
        })),
      },
    )
  }
  /** `among` in the stock as it stands without `stands` and the earlier setups not proven. */
  const inStandingStock = function* (
    among: readonly number[],
    stands: readonly number[],
    cuts: EarlierCuts,
    over: typeof links,
  ): Stepped<AppResult<void>> {
    const setups = provenBefore(cuts)
    if (stands.length === 0 && setups?.length === before?.length) return Ok(undefined)
    const full = yield* measured(origin, every, yield* linksOver(every, 0, before, origin), before)
    if (full.isErr()) return full
    const now = yield* measured(
      units,
      every.filter((i) => !stands.includes(i)),
      over,
      setups,
    )
    if (now.isErr()) return now
    const into = intoMaterial(
      [...stuckIn(over), ...now.unwrap().hits].filter((h) => among.includes(h.index)),
      stands,
      cuts,
    )
    if (into.isErr()) return into
    for (const i of among) {
      const deeper = deeperThanPlanned(
        now.unwrap().deepest.get(i),
        full.unwrap().deepest.get(i),
        stepdownOf(all[i]!),
      )
      if (deeper === undefined) continue
      const { depth, limit } = deeper
      const names = missing([i], stands, cuts)
      const mm = (v: number) => Math.round(v * 10) / 10
      const message = `${generated[i]!.label} would cut ${mm(depth)} mm deep (planned ${mm(limit)} mm)${whereUnfinished(names)}`
      return fail('plan.check', message, {
        where,
        data: { planId, setupId: setup.id },
        issues: [
          {
            path: [all[i]!.planOperationId, 'cut'],
            rule: 'earlierUnfinished',
            message,
            params: { depth: mm(depth), planned: mm(limit), ...afterOf(names) },
          },
        ],
      })
    }
    return Ok(undefined)
  }
  // DF1397: the program read as one path, whatever made its links; before the
  // material's own refusals, whose advice (regenerate) would not help here
  const slanted = entryHits(
    program.flatMap((i) =>
      i < from ? [] : [{ toolpath: linkedPath(i), generated: generated[i]!.toolpath }],
    ),
  )
  if (slanted.length > 0) {
    const own = program.filter((i) => i >= from)
    const mm = (v: number) => Math.round(v * 10) / 10
    const issues = slanted.map((h) => {
      const [x, y, z] = h.to.map(mm) as [number, number, number]
      return {
        path: [all[own[h.index]!]!.planOperationId, 'link'],
        rule: 'slantedEntry',
        message: `${generated[own[h.index]!]!.label}: the tool would come down sideways to X ${x} Y ${y} Z ${z}, over what stands between: set Retraction to Full and export again`,
        params: { x, y, z },
      }
    })
    return fail('plan.links.collision', issues[0]!.message, {
      where,
      data: { planId, setupId: setup.id },
      issues,
    })
  }
  const into = intoMaterial([...stuck, ...material.hits], standing, earlier)
  if (into.isErr()) return Err(into.unwrapErr())
  const deepRun = await sliced(inStandingStock([...inProgramSet], standing, earlier, links))
  if (deepRun.isErr()) return deepRun
  const deep = deepRun.unwrap()
  if (deep.isErr()) return Err(deep.unwrapErr().withContext(where, { planId }))
  // DF1115: a clearing that leaves more than its stepdown, or cuts nothing
  const uncleared = material.standing.filter((s) => s.blocks)
  if (uncleared.length > 0) {
    const names = missing(
      uncleared.map((s) => s.index),
      standing,
      earlier,
    )
    const text = (s: MaterialStanding) =>
      `${generated[s.index]!.label}: ${standingMessage(all[s.index]!, s, setup.name)}`
    return fail('plan.check', `${text(uncleared[0]!)}${whereUnfinished(names)}`, {
      where,
      data: { planId, setupId: setup.id },
      issues: uncleared.map((s) => ({
        path: [all[s.index]!.planOperationId, 'cut'],
        rule: standingRule(s),
        message: text(s),
        params: { ...standingParams(s), ...afterOf(names) },
      })),
    })
  }
  // SM-9: the nut, body and a wider shank of the program's operations against the stock as cut
  // (the earlier setups of the face, what runs cut, the program's own moves in order); without
  // the earlier setups (one cannot be generated) the truth starts at the stock top (only more hits)
  const swept = await sliced(
    checkingHolderStock(
      plan,
      [
        ...holderBefore(all[0]?.setup, under).map((b) => ({ ...b, check: false })),
        ...there.map((i) => ({
          input: all[i]!,
          toolpath: inProgramSet.has(i) ? linkedPath(i) : generated[i]!.toolpath,
          check: inProgramSet.has(i),
        })),
      ],
      asCutStamps(plan, services.region2d),
    ),
  )
  if (swept.isErr()) return swept
  const holder = swept.unwrap()
  const holderHits = holderStockFindings(setup.id, all, holder)
  const firstHolder = holderHits[0]
  if (firstHolder !== undefined)
    return fail(
      'plan.check',
      `${generated[all.findIndex((x) => x.planOperationId === firstHolder.planOperationId)]!.label}: ${firstHolder.message}`,
      {
        where,
        data: { planId, setupId: setup.id },
        issues: holderHits.map((f) => ({
          path: [f.planOperationId ?? setup.id, f.field ?? 'stickout'],
          rule: f.rule,
          message: f.message,
          params: f.params,
        })),
      },
    )
  const engagements = material.engagements.map((g) =>
    engagementFinding(setup.id, all[g.index]!.planOperationId, g),
  )
  // DF1115: what does not block (`blocks`), after TV-2's
  const leftStanding = material.standing.flatMap((s) =>
    s.blocks ? [] : [standingFinding(setup.id, all[s.index]!, s, setup.name)],
  )
  // DF691: an operation whose region an unproven one was to cut first may meet more material
  const overStanding = [...new Set(program.filter((i) => i >= from))].flatMap((i) => {
    const id = all[i]!.planOperationId
    const meets = readsOf(i)?.meets ?? []
    const after = [
      ...standingSetups([i], earlier),
      ...meets.filter((x) => standing.some((k) => all[k]!.planOperationId === x)),
    ]
    return after.length === 0
      ? []
      : [unfinishedFinding(id, label(id), after.map(label), notCounted)]
  })
  const unfinishedWarnings = overStanding.filter(
    (w, i) => overStanding.findIndex((x) => x.planOperationId === w.planOperationId) === i,
  )
  // from here on the exported operations only (DF135: cut ones left out)
  const inProgram = program.map((i) => all[i]!)
  const finalPath = (k: number) => linkedPath(program[k]!)
  // the items are in the setup frame, the moves in the WCS: a moved work zero is added back
  // (docs/modes/alignment.md S12, as workholdingFindings does)
  const zero = all[0]!.setup.zero ?? [0, 0]
  const checked = checkOperations(
    inProgram.map((input, i) => ({ input, toolpath: finalPath(i) })),
    zero,
  )
  // H6: each operation's holder (its tool's own, else the machine's)
  const holderOf = inProgram.map((input) =>
    resolveHolder(input.tool, plan.machine).map(holderSizes),
  )
  const ownHolder = inProgram.map((input) => input.tool.holder.isSome())
  // DF712: which tool, set to which stickout, sits in the spindle during an operation
  const keyOf = (input: PlanOperationInput) => {
    const copy = plan.dto.snapshots.find((s) => s.id === input.toolSnapshotId)
    return copy === undefined ? undefined : spindleToolKey(copy, [input.stickout])
  }
  const programUnits = plan.machine.unwrap().programUnits
  const pauseAt = skinPauseAt(
    plan.dto,
    inProgram.map((x) => x.planOperationId),
    exportedFrom,
  )
  // DF978: where Run says to touch off on the stock top, per tool run of this program
  const places = touchOffPlaces(plan, setup, services.region2d)
  const steps = machiningSections(setup)
  const stepOf = (i: number) => {
    const s = units.sections[program[i]!]!
    const of = steps.filter((x) => x.planOperationId === s.planOperationId)
    const own = of.find((x) => x.passes.some((p) => p.id === s.passes[0]?.id)) ?? of[0]
    return own === undefined ? -1 : steps.indexOf(own)
  }
  const startsRun = (i: number): boolean =>
    i === (exportedFrom ?? 0) || inProgram[i - 1]?.toolSnapshotId !== inProgram[i]!.toolSnapshotId
  const runPlace = (i: number): { place?: TouchOffPlace } => {
    const tool = inProgram[i]!.toolSnapshotId
    const z = zRefs.get(inProgram[runStart(i)]!.planOperationId)?.zRef
    if (!startsRun(i) || places === undefined || z?.top !== true) return {}
    let end = i
    while (inProgram[end + 1]?.toolSnapshotId === tool) end++
    const place = places.run(stepOf(i), stepOf(end), z.blocked === true ? undefined : z.at)
    return place === undefined ? {} : { place }
  }
  // DF1692: where the operation that cuts a floor starts, when all of it runs before operation `i`
  const floorFrom = (planOperationId: string, i: number): number | undefined => {
    const own = units.sections.flatMap((s, k) => (s.planOperationId === planOperationId ? [k] : []))
    const at = own.map((k) => program.indexOf(k))
    return at.length > 0 && at.every((k) => k >= (exportedFrom ?? 0) && k < i)
      ? Math.min(...at)
      : undefined
  }
  // DF996: the pause names the stock top beside a faced surface
  const pauseZRef = (i: number): Pick<ExportOperation, 'zRef' | 'onPlane'> => {
    const run = zRefs.get(inProgram[i]!.planOperationId)
    const { zRef: bare } = programZRef(run?.zRef)
    const from = run?.floor?.clear === true ? floorFrom(run.floor.planOperationId, i) : undefined
    const zRef = bare === undefined || from === undefined ? bare : { ...bare, floorFrom: from }
    if (zRef === undefined) return run?.onPlane === undefined ? {} : { onPlane: { ...run.onPlane } }
    const stockTop = zRef.top && startsRun(i) ? places?.pause(stepOf(i), zRef.at) : undefined
    return { zRef: stockTop === undefined ? zRef : { ...zRef, stockTop } }
  }
  const runStart = (i: number): number => {
    let k = i
    while (k > 0 && inProgram[k - 1]!.toolSnapshotId === inProgram[i]!.toolSnapshotId) k--
    return k
  }
  const operations: ExportOperation[] = inProgram.map((input, i) => {
    const key = keyOf(input)
    const { ids, label } = generated[program[i]!]!
    const toolpath = finalPath(i)
    const positions: Record<string, string> = {}
    for (const id of ids) {
      const text = positionComment(part, id)
      if (text !== undefined) positions[id] = text
    }
    // a plan operation of one design operation: its passes name it (joined ones already do)
    const only = ids.length === 1 ? ids[0]! : undefined
    // PW7: each toolpath pass names the setup's pass that cut it (Run's Passes list)
    const section = units.sections[program[i]!]!
    const byType = new Map(section.passes.map((p) => [p.type as string, p.id]))
    return {
      toolpath: {
        ...toolpath,
        passes: toolpath.passes.map((p) => {
          const passId = p.passId === undefined ? undefined : byType.get(p.passId)
          const operationId = p.operationId ?? only
          return {
            ...p,
            ...(operationId === undefined ? {} : { operationId }),
            ...(passId === undefined ? {} : { passId }),
          }
        }),
      },
      passes: units.passLabels(program[i]!),
      tool: {
        name: input.tool.name,
        ...(key === undefined ? {} : { key }),
        ...toolFacts(input.tool),
        stickout: input.stickout,
        // DF945: a laser's focus counts from its tip, here or in a later setup
        ...(focusCountsFrom(plan, input.toolSnapshotId, input.stickout, services.region2d)
          ? { stickoutExact: true as const }
          : {}),
        // H6: the tool's own holder for the header (the machine's is the workholding line)
        ...(ownHolder[i] && holderOf[i]!.isSome()
          ? { holder: holderLine(holderOf[i]!.unwrap(), programUnits, 'Holder T99: ') }
          : {}),
      },
      stickout: input.stickout,
      ...(input.recommendedStickout === undefined
        ? {}
        : { recommendedStickout: input.recommendedStickout }),
      label,
      ...textNote(part, ids),
      ...(i === pauseAt ? { pauseBefore: SKIN_PAUSE } : {}),
      ...pauseZRef(i),
      ...runPlace(i),
      ...(Object.keys(positions).length === 0 ? {} : { positions }),
      ...facingRows(input),
    }
  })
  opts.progress?.({ done: total, total })
  const laser = exportLaser(laserOps, inProgram.at(-1), setup.moduleOff === true)
  if (laser.isErr()) return Err(laser.unwrapErr().withContext(where, { planId, setupId: setup.id }))
  // the export guard (WH-E): the final moves, links included, against the setup's workholding
  const guard = [
    ...staticWorkholdingFindings(plan, setup.id),
    // DF812: a cut into a standing dowel
    ...pinHoleFindings(plan, services.region2d, setup.id),
    ...moveFindings(plan, setup, checked, zero),
    // DF832: the laser module beside the spindle (docs/modes/module-clearance.md)
    ...moduleFindings(
      plan,
      setup,
      holder.module,
      inProgram.map((x, i) => ({ input: x, toolpath: finalPath(i) })),
    ).map((f) =>
      f.planOperationId === undefined
        ? f
        : { ...f, message: `${label(f.planOperationId)}: ${f.message}` },
    ),
  ].filter((f) => f.severity === 'error')
  const firstHit = guard[0]
  if (firstHit !== undefined)
    return fail('plan.check', firstHit.message, {
      where,
      data: { planId, setupId: setup.id },
      issues: guard.map((f) => ({
        path: [f.planOperationId ?? setup.id, ...(f.field === undefined ? [] : [f.field])],
        rule: f.code,
        message: f.message,
        params: f.params,
      })),
    })
  const input: ExportInput = {
    name: plan.dto.name,
    ...pieceLine(doc, plan.dto.design.part),
    setup: {
      name: setup.name,
      id: setup.id,
      clearanceHeight: all[0]!.setup.clearanceHeight,
      // SM-10c: a tilted setup's material below Z0 (the plane); SM-10d: on its fixture
      stockThickness:
        all[0]?.setup.tilt === undefined
          ? setupStockSize(plan.stock, setup).z[1]
          : all[0].setup.tilt.stock.thickness + (setupFixtureHeight(setup) ?? 0),
      // DF198 SP3: the toolpaths against the placed stock's reach
      ...(setup.placement === undefined
        ? {}
        : { placement: { at: setup.placement, zero: placementZero(plan, setup, zero) } }),
      header: programHeader(plan, setup, setupIndex, services.region2d, zero, {
        overreach: maxOverreach(kept.map((i) => reaches[i]!)),
        machineHolder: ownHolder.some((own) => !own),
        settings,
        tilt: all[0]?.setup.tilt,
        onPlane:
          inProgram[0] === undefined ? undefined : zRefs.get(inProgram[0].planOperationId)?.onPlane,
        // DF832: only where there is a module to take off
        moduleOff: setup.moduleOff === true,
      }),
    },
    operations,
    ...laser.unwrap(),
    machine: plan.machine,
    ...(opts.workZero === undefined ? {} : { workZero: opts.workZero }),
    ...(opts.travelBox === undefined ? {} : { travelBox: opts.travelBox }),
    ...(opts.sameZero === true ? { sameZero: true } : {}),
    ...(exportedFrom === undefined ? {} : { resumeFrom: exportedFrom }),
    ...(opts.heightMap === undefined ? {} : { heightMap: opts.heightMap }),
    ...(opts.airPass === undefined ? {} : { airPass: opts.airPass }),
  }
  const post: PostOptions = {
    generator: opts.generator ?? programGenerator(services.appVersion),
    // a resume always waits at its tool (run-machine.md#section-resume-m5) unless the tool is
    // still in the spindle (DF226 RO4 keepTool); so does a setup started with another tool in
    // the spindle (DF208) or with none known (DF712)
    ...((exportedFrom === undefined || opts.keepTool === true) &&
    opts.firstToolLoaded !== false &&
    holdsTool(opts.inSpindle, operations[0]?.tool.key)
      ? {}
      : { firstToolLoaded: false }),
  }
  const posted = await sliced(exportingProgram(input, post))
  if (posted.isErr()) return posted
  const exported = posted.unwrap()
  // DF1293: a part that cannot be evaluated never blocks its program, but it is said
  const partFailed = await awaitPartFailed(stored, planId, services, opts.signal ?? neverAborted)
  // DF255: a program longer than the travel, or past the travel's ends of a placed stock, runs
  // at no work zero: refused like a collision (docs/architecture/grbl.md#export-checks)
  const beyond = exported.isOk()
    ? exported.unwrap().warnings.filter((w) => w.severity === 'error')
    : []
  const firstBeyond = beyond[0]
  if (firstBeyond !== undefined)
    return fail('plan.check', firstBeyond.message, {
      where,
      data: { planId, setupId: setup.id },
      issues: beyond.map((f) => ({
        path: [f.planOperationId ?? setup.id, ...(f.field === undefined ? [] : [f.field])],
        rule: f.rule,
        message: f.message,
        params: f.params,
      })),
    })
  // an air pass cuts nothing
  const overcut =
    exported.isErr() || opts.airPass !== undefined
      ? Ok([])
      : await programOvercuts({
          stored,
          plan,
          setup,
          program: inProgram.flatMap((x, i) =>
            i < (exportedFrom ?? 0)
              ? []
              : [
                  {
                    input: x,
                    tool: toolpathTool(x.tool, x.toolSnapshotId),
                    toolpath: finalPath(i),
                  },
                ],
          ),
          alreadyCut: () => cutAlready(doc, plan, cache.unwrap(), services, upstream, quiet),
          label,
          services,
          signal: opts.signal ?? neverAborted,
          accept: opts.acceptOvercut === true,
        })
  if (overcut.isErr()) return Err(overcut.unwrapErr().withContext(where, { planId }))
  // LZ6: a saved file never holds the head change; a run's program does
  const split =
    opts.split === true && exported.isOk() && plan.machine.isSome()
      ? splitAtLaser(input, exported.unwrap().program, plan.machine.unwrap(), post)
      : Ok(undefined)
  if (split.isErr()) return Err(split.unwrapErr().withContext(where, { planId }))
  const files = split.unwrap()
  // DF1399: what the setup leaves uncut, from the toolpaths as they are cut here; an operation of
  // another setup without one counts as cutting what its tool enters
  const machining = loadMachiningPlan(doc.plans[planId]!, doc.unitSystem, where)
  if (machining.isErr()) return Err(machining.unwrapErr().withContext(where, { planId }))
  const paths = new Map<string, Toolpath>([
    ...(before ?? []).map((b) => [b.input.planOperationId, b.toolpath] as const),
    ...ops.map((o, i) => [o.planOperationId, generatedOps[i]!.toolpath] as const),
  ])
  const uncut =
    services.region2d === undefined
      ? []
      : setupUncutFindings(
          machining.unwrap(),
          setup.id,
          ops,
          (id) => paths.get(id),
          services.region2d,
        )
  return exported
    .map((e) => ({
      ...e,
      ...(files === undefined ? {} : { split: files }),
      // DF702: first that the program is for another stock than the part now has; TV-2's warnings
      // (DF225 T1) after the machine checks; they never block. DF893 PR2: not the dismissed
      // DF1411: one per pair of V-bits, after the dismissed are out
      warnings: foldVBitPairs(
        splitDismissed(
          [
            ...stockChangedFindings(plan.dto, doc, services.region2d),
            ...partFailed,
            ...overcut.unwrap(),
            ...ownerFindings(uncut),
            ...(read.missing.length === 0
              ? []
              : [earlierUnknownFinding(plan, setup, read.missing)]),
            ...e.warnings,
            ...engagements,
            ...unsure.map((h) => unsureFinding(setup.id, all[h.index]!.planOperationId, h)),
            // as Plan's own list says them: at the operation they belong to (PW8)
            ...ownerFindings(leftStanding),
            ...unfinishedWarnings,
            ...vBitAngleFindings(machining.unwrap(), services.region2d).filter((w) =>
              ops.some((o) => o.planOperationId === w.planOperationId),
            ),
          ],
          plan.dto.dismissed,
        ).active,
      ).concat(
        // DF1187: never dismissed: only the operator sees which piece is clamped
        cutPassMarkedFinding(
          stored.plans[planId]!,
          plan.setups.slice(0, setupIndex + 1).map((s) => s.id),
        ),
      ),
      apart: [...new Set(apart)],
      cutEdges: inProgram.flatMap((x, i) =>
        exportedFrom !== undefined && i < exportedFrom ? [] : planCutEdges(x, finalPath(i)),
      ),
      startAtLine: (
        line: number,
        until: number | undefined,
        whole: boolean,
        cuts: EarlierCuts,
      ): AppResult<void> => {
        // a line of no operation (before the first, in a tool change): the next one's
        const at = program[e.lineOps.subarray(Math.max(0, line - 1)).find((k) => k >= 0) ?? -1]
        // none after it: nothing is cut
        if (at === undefined) return Ok(undefined)
        // (a laser mark's line comes after every operation)
        const untilOp = until === undefined ? program.length : e.lineOps[until - 1]!
        const last = untilOp >= program.length ? all.length - 1 : (program[untilOp] ?? at)
        const refuse = (i: number, on: string) =>
          fail(
            'plan.check',
            `${generated[i]!.label} counts on ${on}, which is ${notCounted(on)}: start at the operation ${generated[at]!.label} instead of a line${finishedOtherwise([on])}`,
            {
              where,
              data: { planId, setupId: setup.id, line },
              issues: [
                {
                  path: ['fromLine'],
                  rule: 'earlierUnfinished',
                  message: `${generated[i]!.label} counts on ${on}`,
                },
              ],
            },
          )
        for (const [k, x] of ops.entries()) {
          const first = order.first(x.planOperationId, at)
          if (x.cut === true || first === undefined || first > last) continue
          const known = made[k]?.reads
          if (known === undefined) continue
          // DF1225: not what the program's toolpath was made without: an operation cut in passes
          // apart, some after this one
          const absent = known.earlier.filter(
            (id) =>
              !made[k]!.without.has(id) &&
              !order.cutBefore(id, first, whole ? at : at + 1, cuts, inOrder),
          )
          if (absent.length === 0) continue
          const all = new Set([...made[k]!.without, ...absent])
          const own = withoutCutsOf(doc, x, known, all, services.region2d)
          const on = known.meets.find((id) => absent.includes(id)) ?? absent[0]
          // only its claims (a start height, a rest): what it cuts too deep is measured below
          if (on !== undefined && (own.isErr() || own.unwrap()?.truth === true))
            return refuse(first, label(on))
        }
        // the links and travel from there on, with what is not proven standing
        const stands = every.filter((i) => i < at && !order.proven(i, cuts))
        const setups = provenBefore(cuts)
        if (stands.length === 0 && setups?.length === before?.length) return Ok(undefined)
        const over = finish(
          linksOver(
            every.filter((i) => !stands.includes(i)),
            at,
            setups,
          ),
        )
        const among = program.filter((k) => k >= at && k <= last)
        const [i] = differing(over, among, at)
        if (i !== undefined) return refuse(i, missing([i], stands, cuts)[0] ?? UNKNOWN_OPERATION)
        return finish(inStandingStock(among, stands, cuts, over))
      },
      ranMoves: () =>
        Object.fromEntries(
          planned.ops.map((x, i) => [
            x.planOperationId,
            ranMoves(cache.unwrap(), x, planned.generated[i]!.toolpath),
          ]),
        ),
      cutBeforeStart: (line?: number) => {
        // as `startAtLine`: a line of no operation is the next one's
        const at =
          line === undefined
            ? from
            : (program[
                e.lineOps.subarray(Math.max(0, line - 1)).find((k) => k >= 0) ?? program.length
              ] ?? all.length)
        const enabled = new Set(setup.passes.filter((p) => p.enabled).map((p) => p.id))
        const own = new Map<string, string[]>()
        units.sections.slice(0, at).forEach((s) => {
          const passes = s.passes.filter((p) => enabled.has(p.id)).map((p) => p.id)
          own.set(s.planOperationId, [...(own.get(s.planOperationId) ?? []), ...passes])
        })
        const left = new Set(
          units.sections.flatMap((s, i) => (i < at || order.idle(i) ? [] : [s.planOperationId])),
        )
        return [
          ...plan.setups
            .slice(0, setupIndex)
            .flatMap((s) => s.operations.map((o) => ({ operationId: o.id, ids: [o.id] }))),
          ...[...own].map(([id, passes]) => ({
            operationId: id,
            ids: left.has(id) ? passes : [...passes, id],
          })),
        ]
      },
      setupId: setup.id,
      regenerated,
      overcut: overcutState(overcut.unwrap()),
      softLimitChecked: opts.workZero !== undefined,
      ...(unread === undefined ? {} : { rimGap: unread }),
      lowLinks: links.summary.low,
      operationLines: operationLines(
        e.lineOps,
        [...inProgram, ...laserOps].map((x) => x.planOperationId),
      ),
    }))
    .mapErr((e) => e.withContext(where, { planId }))
}

const overcutState = (found: readonly PlanWarning[]): PlanExport['overcut'] =>
  found.length === 0 ? 'none' : found.some((f) => f.rule === 'failed') ? 'unknown' : 'found'

/** What the plan's design has wrong itself: an old split's holes, mirrored copies, a bevel. */
const misplacedFindings = (
  stored: ProjectDoc,
  plan: LoadedPlan['dto'],
  setup: SetupDTO,
  services: Pick<Services, 'evaluations' | 'region2d'>,
) => [
  ...oldSplitFindings(stored, plan, setup),
  ...misplacedCopyFindings(stored, plan.id, setup, services.region2d),
  ...bevelOvercutFindings(stored, plan.id, setup, services),
]

/** `findings` of a program that stop it with `plan.overcut` unless accepted (Continue anyway). */
function answeredOvercuts(
  findings: PlanWarning[],
  planId: string,
  setupId: string,
  accept: boolean,
): AppResult<PlanWarning[]> {
  const first = findings[0]
  if (first === undefined || accept) return Ok(findings)
  return fail('plan.overcut', first.message, {
    where: 'plan.overcut',
    data: { planId, setupId },
    issues: findings.map((f) => ({
      path: [f.planOperationId ?? setupId, 'overcut'],
      rule: f.rule,
      message: f.message,
      params: f.params,
    })),
  })
}

/**
 * The overcut check of the program (docs/architecture/stock-model.md#overcut-check): what it
 * removes that the design keeps fails it with `plan.overcut`, unless accepted (Continue anyway):
 * then its findings. So does a check that could not be made (DF1482). Nothing without the services
 * (core tests).
 */
async function programOvercuts(o: {
  readonly stored: ProjectDoc
  readonly plan: LoadedPlan
  readonly setup: SetupDTO
  readonly program: Parameters<typeof overcutAsk>[2]
  readonly alreadyCut: () => AsyncAppResult<Parameters<typeof overcutAsk>[3]>
  readonly label: (planOperationId: string) => string
  readonly services: Pick<Services, 'evaluations' | 'overcut' | 'region2d'>
  readonly signal: AbortSignal
  readonly accept: boolean
}): AsyncAppResult<PlanWarning[]> {
  const { stored, plan, setup, program, services } = o
  const planId = plan.dto.id
  // from the documents alone, so also without the comparison
  const wrong = misplacedFindings(stored, plan.dto, setup, services)
  const answered = (compared: PlanWarning[]) =>
    answeredOvercuts([...wrong, ...compared], planId, setup.id, o.accept)
  if (program.length === 0 || services.overcut === undefined) return answered([])
  const part = overcutPart(stored, planId, services)
  if (part === undefined) return answered([])
  // `awaitPartFailed` has waited: an edit since then, whose program this is not any more
  if (part === 'pending')
    return fail('op.aborted', 'the part changed while its program was compared with it', {
      where: 'plan.overcut',
    })
  if (part instanceof AppError) return answered([failedFinding(setup, part, true)])
  const cut = await o.alreadyCut()
  if (cut.isErr()) return cut
  const ask = overcutAsk(stored, plan, program, cut.unwrap(), part, services.region2d)
  const r = await services.overcut.wait(ask, o.signal)
  if (r.isErr())
    return r.unwrapErr().code === 'op.aborted' ? r : answered([failedFinding(setup, r.unwrapErr())])
  return answered(
    overcutFindings(
      setup,
      program.map((x) => x.input),
      r.unwrap(),
      overcutHints(plan, setup.id, services),
    ).map((f) => ({ ...f, message: `${o.label(f.planOperationId!)} ${f.message}` })),
  )
}

/** The plan's already-cut operations with their toolpaths. */
async function cutAlready(
  doc: ProjectDoc,
  plan: LoadedPlan,
  cache: ToolpathCache,
  services: Pick<Services, 'workers' | 'region2d'>,
  upstream: ReturnType<typeof planUpstream>,
  control: Parameters<typeof ensureToolpath>[3],
): AsyncAppResult<{ input: PlanOperationInput; toolpath: Toolpath }[]> {
  const isCut = cutTest(plan.dto.design.part)
  const ids = plan.setups.flatMap((s) => s.operations.filter(isCut).map((o) => o.id))
  if (ids.length === 0) return Ok([])
  const { region2d, workers } = services
  const inputs = planOperationInputs(doc, plan.dto.id, ids, region2d)
  if (inputs.isErr()) return inputs
  const out: { input: PlanOperationInput; toolpath: Toolpath }[] = []
  for (const input of inputs.unwrap()) {
    const tp = await ensureToolpath(cache, workers, input, control, region2d, upstream)
    if (tp.isErr()) return tp
    out.push({ input, toolpath: tp.unwrap().toolpath })
  }
  return Ok(out)
}

/**
 * The setup instructions of a program's header (DF58, docs/architecture/grbl.md#setup-header-hardening-df58):
 * the stock, faces, zero and alignment points, the reach past the stock, the workholding and the
 * holder, the clamp line, a tilt and a module taken off.
 */
function programHeader(
  plan: LoadedPlan,
  setup: SetupDTO,
  setupIndex: number,
  port: Region2dPort | undefined,
  zero: readonly [number, number],
  facts: {
    readonly overreach?: Overreach
    /** Some operation runs in the machine's holder (H6), not in its tool's own. */
    readonly machineHolder: boolean
    readonly settings: LinkSettings
    readonly tilt: Parameters<typeof setupTiltLines>[2]
    /** DF1562: the first tool's Z0 on the plane, below what earlier cuts left. */
    readonly onPlane?: ToolRunZRef['onPlane']
    readonly moduleOff: boolean
  },
): SetupHeader {
  const holding = setupWorkholding(setup, plan)
  const programUnits = plan.machine.unwrap().programUnits
  return {
    ...setupHeader(
      plan.setups,
      setupIndex,
      {
        length: plan.stock.length.canonical,
        width: plan.stock.width.canonical,
        thickness: plan.stock.thickness.canonical,
      },
      facts.overreach,
      headerAlignment(plan, setup, port),
      holding.items.length === 0
        ? undefined
        : {
            // in the WCS like every other coordinate of the program: what the DRO
            // shows (DF81, docs/modes/alignment.md S12)
            // a device from the user's library is named so the operator picks the right
            // clamp (workholding-library.md § Snapshots and persistence); a line too long
            // for GRBL names it on the next one instead of being cut
            items: holding.items.flatMap((i) => {
              const device = deviceLabel(
                plan.dto.snapshots,
                setup.workholding?.find((w) => w.id === i.id) ?? {},
              )
              const line = namedText(
                'Workholding: ',
                i.name,
                `: ${itemSummary(i, programUnits, zero)}`,
              )
              if (device === undefined) return [line]
              const one = `${line} · ${device}`
              return sanitizeComment(`Workholding: ${one}`).length <= MAX_LINE_BYTES - 2
                ? [one]
                : [line, `${i.name} device: ${device}`]
            }),
            margin: holding.margin,
            // DF132 H3: the holder the program was checked with (tool-holder.md#run-mode)
            // (H6: only while an operation runs in it; a tool's own holder is its line)
            ...plan.machine
              .andThen((m) => m.holder)
              .filter(() => facts.machineHolder)
              .mapOr<{ holder?: string }>({}, (h) => ({
                holder: holderLine(holderSizes(h), programUnits),
              })),
          },
    ),
    ...(hasBase(setup) ? { base: true as const } : {}),
    ...clampLine(facts.settings),
    ...setupTiltLines(plan, setup, facts.tilt, facts.onPlane),
    // DF832: only where there is a module to take off
    ...(facts.moduleOff && planLaser(plan).isSome() ? { moduleOff: true } : {}),
  }
}

/**
 * DF831: the program of a setup that mills nothing (docs/modes/laser-passes.md#a-setup-that-mills-nothing-df831):
 * the header, its zeroing tool as tool 1 and the laser's part; the spindle never starts. No
 * milled toolpath, link, stock or module check: only the laser's own, made in Plan.
 */
function exportDrawnOnly(
  stored: ProjectDoc,
  doc: ProjectDoc,
  plan: LoadedPlan,
  setup: SetupDTO,
  setupIndex: number,
  marks: readonly LaserMark[],
  services: Pick<Services, 'region2d' | 'appVersion' | 'evaluations'>,
  opts: PlanExportOptions,
): AppResult<PlanExport> {
  const zeroing = marks[0]!.tool
  const leg = zeroing.zeroing === 'leg'
  const tool = plan.tools.get(zeroing.snapshotId)
  const copy = plan.dto.snapshots.find((s) => s.id === zeroing.snapshotId)
  const stickout = zeroing.stickout
  if ((!leg && (tool === undefined || copy === undefined)) || stickout === undefined)
    return fail('plan.check', 'no tool takes Z0 for the laser', {
      data: { setupId: setup.id },
      issues: [
        {
          path: [setup.id, 'zeroTool'],
          rule: 'noZero',
          message: 'no tool takes Z0 for the laser',
        },
      ],
    })
  // the workholding's own errors block the program as in every setup (WH-E)
  const held = staticWorkholdingFindings(plan, setup.id).filter((f) => f.severity === 'error')
  const firstHeld = held[0]
  if (firstHeld !== undefined)
    return fail('plan.check', firstHeld.message, {
      data: { setupId: setup.id },
      issues: held.map((f) => ({
        path: [f.planOperationId ?? setup.id, ...(f.field === undefined ? [] : [f.field])],
        rule: f.code,
        message: f.message,
        params: f.params,
      })),
    })
  // DF831: the laser's leg, or a tool put in only to zero Z
  const zero: ProgramTool | 'leg' = leg
    ? 'leg'
    : {
        name: tool!.name,
        key: spindleToolKey(copy!, [stickout]),
        ...toolFacts(tool!),
        stickout,
        stickoutExact: true,
      }
  const laser = exportLaser(marks, { toolSnapshotId: zeroing.snapshotId, stickout }, false, zero)
  if (laser.isErr()) return laser
  const at = setupZero(plan, setup, services.region2d)
  const input: ExportInput = {
    name: plan.dto.name,
    ...pieceLine(doc, plan.dto.design.part),
    setup: {
      name: setup.name,
      id: setup.id,
      clearanceHeight: setupWorkholding(setup, plan).clearance,
      stockThickness: setupStockSize(plan.stock, setup).z[1],
      ...(setup.placement === undefined
        ? {}
        : { placement: { at: setup.placement, zero: placementZero(plan, setup, at) } }),
      // (nothing milled reaches past the stock, and no module is taken off)
      header: programHeader(plan, setup, setupIndex, services.region2d, at, {
        machineHolder: false,
        settings: linkSettings(setup, plan.stock, plan.machine, false),
        tilt: undefined,
        moduleOff: false,
      }),
    },
    operations: [],
    ...laser.unwrap(),
    machine: plan.machine,
    ...(opts.workZero === undefined ? {} : { workZero: opts.workZero }),
    ...(opts.travelBox === undefined ? {} : { travelBox: opts.travelBox }),
    ...(opts.heightMap === undefined ? {} : { heightMap: opts.heightMap }),
  }
  const post: PostOptions = {
    generator: opts.generator ?? programGenerator(services.appVersion),
    // DF712: waits at the tool unless it is known to be in the spindle (the leg has none)
    ...(zero === 'leg' || (opts.firstToolLoaded !== false && holdsTool(opts.inSpindle, zero.key))
      ? {}
      : { firstToolLoaded: false }),
  }
  const exported = exportProgram(input, post)
  if (exported.isErr()) return exported
  const e = exported.unwrap()
  // DF255: past the travel is refused as in every program
  const beyond = e.warnings.filter((w) => w.severity === 'error')
  const firstBeyond = beyond[0]
  if (firstBeyond !== undefined)
    return fail('plan.check', firstBeyond.message, {
      data: { setupId: setup.id },
      issues: beyond.map((f) => ({
        path: [f.planOperationId ?? setup.id, ...(f.field === undefined ? [] : [f.field])],
        rule: f.rule,
        message: f.message,
        params: f.params,
      })),
    })
  // nothing milled to compare; copies in the wrong place are drawn there all the same
  const copies = answeredOvercuts(
    misplacedFindings(stored, plan.dto, setup, services),
    plan.dto.id,
    setup.id,
    opts.acceptOvercut === true,
  )
  if (copies.isErr()) return copies
  const split =
    opts.split === true
      ? splitAtLaser(input, e.program, plan.machine.unwrap(), post)
      : Ok(undefined)
  if (split.isErr()) return split
  const files = split.unwrap()
  return Ok({
    ...e,
    ...(files === undefined ? {} : { split: files }),
    warnings: [
      ...stockChangedFindings(plan.dto, doc, services.region2d),
      ...partFailedFindings(doc, plan.dto.id, services),
      ...e.warnings,
      ...copies.unwrap(),
    ],
    apart: [],
    cutEdges: [],
    // a line inside the laser's part is refused by Run's head change check (headOrder)
    startAtLine: () => Ok(undefined),
    ranMoves: () => ({}),
    cutBeforeStart: () =>
      plan.setups
        .slice(0, setupIndex)
        .flatMap((s) => s.operations.map((o) => ({ operationId: o.id, ids: [o.id] }))),
    setupId: setup.id,
    regenerated: [],
    overcut: overcutState(copies.unwrap()),
    softLimitChecked: opts.workZero !== undefined,
    lowLinks: 0,
    operationLines: operationLines(
      e.lineOps,
      marks.map((m) => m.planOperationId),
    ),
  })
}

/**
 * What the program says of a tool besides its name: its Ø, type and a tapered ball's tip; and
 * its caps, which it holds (DF860).
 */
function toolFacts(
  tool: Tool,
): Pick<ProgramTool, 'diameter' | 'type' | 'tipDiameter' | 'taperAngle' | 'maxFeed' | 'maxPlunge'> {
  return {
    diameter: tool.diameter.canonical,
    type: tool.type,
    // DF860: the program's last guard of the tool's caps
    ...(tool.maxFeedRate.isSome() && { maxFeed: tool.maxFeedRate.unwrap().canonical }),
    ...(tool.maxPlungeRate.isSome() && { maxPlunge: tool.maxPlungeRate.unwrap().canonical }),
    ...(tool.type === 'taperedBallEndMill' && {
      tipDiameter: tool.tipDiameterMm,
      ...(tool.taperAngle.isSome() && { taperAngle: tool.taperAngle.unwrap().canonical }),
    }),
  }
}

/**
 * The laser marks of a setup for its program (DF234 LZ4, docs/architecture/grbl.md#laser-marks):
 * every one must be runnable (its errors refuse the program, as a plan finding does), there is no
 * air pass over a head change, and no start at a mark: Z0 and the focus come from the cut before.
 */
function laserOfSetup(
  plan: LoadedPlan,
  setupId: string,
  opts: PlanExportOptions,
  port: Region2dPort | undefined,
): AppResult<readonly LaserMark[]> {
  const setup = plan.setups.find((s) => s.id === setupId)
  const ops = setup === undefined ? [] : laserMarksOf(setup)
  if (setup === undefined || ops.length === 0) return Ok([])
  const pass = setup.passes.find((p) => p.id === opts.resumeFrom)
  if ((pass !== undefined && isLaserType(pass.type)) || ops.some((o) => o.id === opts.resumeFrom))
    return fail('plan.check', 'a program does not start at a laser mark', {
      data: { setupId },
      issues: [
        {
          path: ['from'],
          rule: 'laserStart',
          message: 'start at the last cut of the setup: its tool gives the focus height',
        },
      ],
    })
  if (opts.airPass !== undefined)
    return fail('run.airPass', 'a program with head changes has no air pass', {
      data: { setupId },
      issues: [
        {
          path: ['airPass'],
          rule: 'airPassHead',
          message: 'a program with head changes has no air pass',
        },
      ],
    })
  const all = laserMarks(plan, port)
  const results = ops.map((o) => all.get(o.id)!)
  const errors = results.flatMap((r) => r.findings.filter((f) => f.severity === 'error'))
  const first = errors[0]
  if (first !== undefined)
    return fail('plan.check', first.message, {
      data: { setupId },
      issues: errors.map((f) => ({
        path: [f.planOperationId ?? setupId, ...(f.field === undefined ? [] : [f.field])],
        rule: f.rule,
        message: f.message,
        params: f.params,
      })),
    })
  return Ok(results.flatMap((r) => r.mark.mapOr<LaserMark[]>([], (m) => [m])))
}

/**
 * The laser stretch after the program's last operation, whose tool the focus heights count from;
 * DF831: in a setup that mills nothing after `zero`, the zeroing tool, which `last` then is.
 */
function exportLaser(
  marks: readonly LaserMark[],
  last: { readonly toolSnapshotId: string; readonly stickout: number } | undefined,
  moduleOff: boolean,
  zero?: ProgramTool | 'leg',
): AppResult<{ laser?: ExportLaser }> {
  const first = marks[0]
  if (first === undefined) return Ok({})
  const other = marks.find(
    (m) =>
      m.tool.snapshotId !== last?.toolSnapshotId ||
      Math.abs((m.tool.stickout ?? Number.NaN) - last.stickout) > 1e-6,
  )
  if (other !== undefined || first.tool.stickout === undefined)
    return fail('plan.check', 'the tool before the laser marks is not the planned one', {
      issues: [
        {
          path: [(other ?? first).planOperationId, 'stickout'],
          rule: 'laserTool',
          message: `the focus height was planned with ${first.tool.name}; the program ends with another tool or stickout`,
        },
      ],
    })
  return Ok({
    laser: {
      name: first.laser.name,
      tool: first.tool.name,
      stickout: first.tool.stickout,
      travelZ: Math.max(...marks.map((m) => m.travelZ)),
      toolOut: marks.some((m) => m.toolOut),
      ...(moduleOff ? { moduleOff } : {}),
      ...(zero === undefined ? {} : { zero }),
      marks: marks.map((m) => ({
        toolpath: m.toolpath,
        label: m.name,
        pass: { id: m.passId, label: m.name, planOperationId: m.planOperationId },
        travelZ: m.travelZ,
        s: m.params.s,
        power: m.params.power,
        speed: m.params.speed,
        passes: m.params.passes,
        ...(m.fill?.interval === undefined
          ? {}
          : { fill: { interval: m.fill.interval, angle: m.fill.angle } }),
        ...(m.params.air === undefined ? {} : { air: m.params.air }),
      })),
    },
  })
}

/** DF691: what is not known to be finished (in program order), and what to do about it. */
function unfinishedAdvice(
  labels: readonly string[],
  why: (name: string) => string,
  ticked: boolean,
): string {
  const names = [...new Set(labels)]
  const orElse = ticked
    ? 'tick “Everything before this start is cut”'
    : `mark ${names.length === 1 ? 'it' : 'them'} as already cut`
  return `${unfinished(names, why)}: start at ${names[0]}, or ${orElse}`
}

/** "Facing 1 is not known to be finished", the names with the same reason together. */
function unfinished(names: readonly string[], why: (name: string) => string): string {
  const by = new Map<string, string[]>()
  for (const n of names) by.set(why(n), [...(by.get(why(n)) ?? []), n])
  return [...by]
    .map(([reason, of]) => `${of.join(', ')} ${of.length === 1 ? 'is' : 'are'} ${reason}`)
    .join(' and ')
}

/** DF1121: why what a run finished does not count. */
export const changedToolpath = (labels: readonly string[]): string =>
  labels.length === 0
    ? ''
    : `. The last run cut ${[...new Set(labels)].join(', ')} by the toolpath of an earlier version of the app; it is another one now`

/** DF1629: the same, where the plan changed after the run. */
const editedSince = (labels: readonly string[]): string =>
  labels.length === 0
    ? ''
    : `. Changed after the last run cut it: ${[...new Set(labels)].join(', ')}`

/** The sections of a setup in its machining order, and what is cut before each (DF691). */
class SectionOrder {
  private readonly enabled: ReadonlySet<string>
  constructor(
    setup: SetupDTO,
    private readonly ops: readonly PlanOperationInput[],
    private readonly sections: readonly MachiningSection[],
    private readonly toolpathOf: (planOperationId: string) => Toolpath | undefined,
  ) {
    this.enabled = new Set(setup.passes.filter((p) => p.enabled).map((p) => p.id))
  }

  /** DF1160: section `i` cuts nothing: not in the program, and nothing waits for it. */
  idle(i: number): boolean {
    const tp = this.toolpathOf(this.sections[i]!.planOperationId)
    return tp !== undefined && idleSection(this.sections, i, tp)
  }

  /** The operation's first section at or after `from` that cuts something. */
  first(id: string, from: number): number | undefined {
    const i = this.sections.findIndex(
      (x, k) => k >= from && x.planOperationId === id && !this.idle(k),
    )
    return i < 0 ? undefined : i
  }

  /** Section `i`, left out by the start: cut before it (marked, proven or said to be). */
  proven(i: number, cuts: EarlierCuts): boolean {
    return (
      cuts.all === true ||
      this.marked(i) ||
      this.idle(i) ||
      sectionProven(this.sections[i]!, this.enabled, cuts)
    )
  }

  /** Section `i` is of an operation marked as cut. */
  private marked(i: number): boolean {
    const id = this.sections[i]!.planOperationId
    return this.ops.some((o) => o.planOperationId === id && o.cut === true)
  }

  /**
   * Whether the earlier operation `id` is cut before section `at` of a program that starts at
   * section `start`: every section of it by the program before `at`, or left out by the start and
   * proven. A section the program cuts later is not, whatever the record says of it (DF1225): the
   * program's lines stay the same after a stop, and a start from the beginning may be a new piece.
   * An operation of an earlier setup: proven, or the plan's order holds (`inOrder`).
   */
  cutBefore(id: string, at: number, start: number, cuts: EarlierCuts, inOrder: boolean): boolean {
    const own = this.sections.flatMap((x, i) => (x.planOperationId === id ? [i] : []))
    if (own.length === 0) return inOrder || operationProven(id, cuts)
    return own.every((i) =>
      i >= start ? i < at || this.marked(i) || this.idle(i) : this.proven(i, cuts),
    )
  }
}

/** `planLinks` over some of the sections (`at`), its results by the section's own index. */
function indexedLinks(at: readonly number[], links: SetupLinks) {
  return {
    toolpaths: new Map(links.toolpaths.map((t, k) => [at[k]!, t])),
    collisions: links.collisions.map((c) => ({ ...c, index: at[c.index]! })),
    summary: links.summary,
  }
}

/** Whether two linked toolpaths make the same moves (`skipApproach`: from the first feed move on). */
function sameFrom(a: Toolpath, b: Toolpath, skipApproach: boolean): boolean {
  const moves = (t: Toolpath) => {
    const all = t.passes.flatMap((p) => p.moves)
    const first = skipApproach ? all.findIndex((m) => m.kind !== 'rapid') : 0
    return JSON.stringify(all.slice(Math.max(0, first)))
  }
  return a === b || moves(a) === moves(b)
}

/**
 * DF1186: a slope's finish is an operation of its own with its pocket's name: named with its pass
 * ("Pocket 1 · Slope finish"), so the two can be told apart in a program and in Run. A later tile
 * stores no passes: its copy is named by the pass of the operation it copies.
 */
function passNamed(setups: readonly SetupDTO[], id: string, label: string): string {
  const of = setups.flatMap((s) => s.operations).find((o) => o.id === id)?.tileOf ?? id
  const own = setups
    .flatMap((s) => s.passes)
    .filter((p) => p.enabled && p.targets.some((t) => t.op === of))
  return own.length === 1 && own[0]!.type === 'slope'
    ? `${label} · ${passName('slope', undefined)}`
    : label
}

/**
 * DF1198: the pass of Lines stored as cut reads "Slot" in program comments. A through Line of
 * before the choice (no `cut` in its record) keeps "Engraving", so its program does not change.
 */
const slotName = (input: PlanOperationInput): 'slot' | undefined =>
  input.operations.every((o) => o.kind === 'line' && o.cut === true) ? 'slot' : undefined

/** What a text operation writes, for its comment (docs/modes/text.md#cutting). */
function textNote(part: PartDTO, ids: readonly string[]): { note?: string } {
  const note = planOpText(part, ids)
  return note === undefined ? {} : { note }
}

/** DF691: the operation starts where an unfinished one was to cut first. */
function unfinishedFinding(
  id: string,
  label: string,
  after: readonly string[],
  why: (name: string) => string,
): PlanWarning {
  const names = after.join(', ')
  return {
    code: 'plan.check',
    severity: 'warning',
    message: `${label} starts where ${unfinished([...new Set(after)], why)}: it may cut more material than planned`,
    planOperationId: id,
    rule: 'earlierUnfinished',
    params: { after: names },
  }
}

/** A setup's export units (PW7): its sections with their inputs, toolpaths and reach. */
interface MachiningUnits {
  readonly sections: readonly MachiningSection[]
  /** One input per section: the operation's, with its own hash when it is cut in sections. */
  readonly all: readonly PlanOperationInput[]
  readonly generated: readonly { toolpath: Toolpath; ids: string[]; label: string }[]
  readonly reaches: readonly Overreach[]
  /** The section's enabled passes with their labels (`ExportOperation.passes`). */
  passLabels(k: number): ExportPass[]
}

/**
 * The export units of `setup` (PW7, docs/plans/proposal-plan-workbench.md#ripple-passes-as-the-unit-of-machining):
 * one per section of its pass order (`machiningSections`). An operation whose passes are together
 * is one section with its own input, toolpath and label, so a setup in the default order exports
 * as before; an operation cut in sections gives each its passes' toolpath (`sectionToolpath`), an
 * input of its own hash (the links' cache) and the label "Pocket 1 · Walls". A pass's label is
 * its operation's, with the pass's name when the operation has several enabled passes.
 */
function machiningUnits(
  setup: SetupDTO,
  ops: readonly PlanOperationInput[],
  generated: readonly { toolpath: Toolpath; ids: string[]; label: string }[],
  reaches: readonly Overreach[],
  plan: LoadedPlan,
  splitAt: string | undefined,
): MachiningUnits {
  const sections = machiningSections(setup, splitAt)
  const index = new Map(ops.map((x, i) => [x.planOperationId, i]))
  const enabled = new Map(setup.passes.map((p) => [p.id, p.enabled]))
  const named = (k: number) => {
    const section = sections[k]!
    const i = index.get(section.planOperationId)!
    const own = setup.passes.filter(
      (p) => p.enabled && p.targets.some((t) => t.op === section.planOperationId),
    ).length
    return section.passes
      .filter((p) => enabled.get(p.id) === true)
      .map((p) => ({
        id: p.id,
        planOperationId: section.planOperationId,
        label:
          own > 1
            ? `${generated[i]!.label} · ${passName(p.type, ops[i]!.kind, slotName(ops[i]!))}`
            : generated[i]!.label,
      }))
  }
  if (splitAt === undefined && wholeOperations(setup, sections))
    return { sections, all: ops, generated, reaches, passLabels: named }
  const machine = plan.machine.isSome() ? plan.machine.unwrap() : undefined
  const all: PlanOperationInput[] = []
  const out: { toolpath: Toolpath; ids: string[]; label: string }[] = []
  const reach: Overreach[] = []
  for (const section of sections) {
    const i = index.get(section.planOperationId)
    if (i === undefined) continue
    const input = ops[i]!
    const g = generated[i]!
    reach.push(reaches[i]!)
    if (section.whole) {
      all.push(input)
      out.push(g)
      continue
    }
    const ids = section.passes.map((p) => p.id)
    all.push({ ...input, inputHash: `${input.inputHash}#${ids.join(',')}` })
    const names = section.passes
      .filter((p) => enabled.get(p.id) === true)
      .map((p) => passName(p.type, input.kind, slotName(input)))
    out.push({
      toolpath: sectionToolpath(g.toolpath, section, machine),
      ids: g.ids,
      label: names.length === 0 ? g.label : `${g.label} · ${names.join(', ')}`,
    })
  }
  const kept = sections.filter((x) => index.has(x.planOperationId))
  return { sections: kept, all, generated: out, reaches: reach, passLabels: named }
}

/**
 * The header's holder line (DF132 H3, tool-holder.md#run-mode) after the workholding lines:
 * "ER11 nut dia 19 x 12 mm, body dia 52 mm" (program units; "dia" as the tool lines, ASCII).
 */
function holderLine(h: HolderSizes, units: 'mm' | 'in', head = 'Holder: '): string {
  const l = (v: number) => lengthText(v, units)
  const sizes = ` dia ${l(h.nutDiameter)} x ${l(h.nutLength)} ${units}, body dia ${l(h.bodyDiameter)} ${units}`
  return h.name === undefined ? `Nut${sizes}` : namedText(head, h.name, ` nut${sizes}`)
}

/** `name + tail` of a header comment that starts with `head`: too long, the name is cut (DF1552). */
function namedText(head: string, name: string, tail: string): string {
  const room = MAX_LINE_BYTES - 2 - head.length
  return sanitizeComment(name + tail).length <= room ? name + tail : fitName('', name, tail, room)
}

/**
 * The header's clamp line (DF64, safe-links.md#clamps): only when links fly over the clamps,
 * i.e. with `minimum` and a clamp height whose margin stays below the clearance height.
 */
/**
 * A split piece's header line (split parts 4a): "Piece 3 of 8 of Enclosure 1", its name after a
 * colon when renamed (the default "<source> · <n>" is not repeated); the count and the source name
 * from the document, the piece itself from the plan's part copy. Docs:
 * docs/modes/split-parts.md#plan-export-and-run-per-piece, docs/architecture/grbl.md
 */
function pieceLine(doc: ProjectDoc, part: PartDTO): { piece?: string } {
  const from = part.derivedFrom
  if (from === undefined) return {}
  const source = Object.hasOwn(doc.parts, from.partId) ? doc.parts[from.partId] : undefined
  const count = Object.values(doc.parts).filter((p) => p.derivedFrom?.partId === from.partId).length
  // numbers of their own are not "n of m"
  const of = source?.split?.numbers === undefined ? ` of ${Math.max(count, from.index)}` : ''
  const sourceName = source?.name ?? part.name
  const renamed = part.name !== `${sourceName} · ${from.index}`
  return {
    piece: `Piece ${from.index}${of} of ${sourceName}${renamed ? `: ${part.name}` : ''}`,
  }
}

function clampLine(s: LinkSettings): Pick<SetupHeader, 'clamp' | 'trusted'> {
  // DF1157: what is not in the setup is taken for air
  if (s.trustSetup === true) return { trusted: true }
  const h = s.clampHeight
  if (s.retraction === 'full' || h === undefined || h + s.margin >= s.clearance - 1e-9) return {}
  return { clamp: { height: h, margin: s.margin } }
}

/** The header's zero and alignment points (alignment phase 1, docs/modes/alignment.md#export). */
function headerAlignment(
  plan: LoadedPlan,
  setup: SetupDTO,
  port: Region2dPort | undefined,
): Pick<SetupHeader, 'zero' | 'zeroOn' | 'zeroPart' | 'alignment'> {
  const a = setupAlignment(plan, setup, port)
  return {
    ...headerZero(plan, a),
    alignment: a.points.flatMap((p) =>
      p.wcs === undefined ? [] : [{ name: p.name, at: [p.wcs[0], p.wcs[1]] as const }],
    ),
  }
}

/** The program's view of a tool run's Z reference (DF69); none without one. */
function programZRef(
  z: Pick<ZRefCandidate, 'label' | 'level' | 'at' | 'top' | 'blocked'> | undefined,
): { zRef?: NonNullable<ExportOperation['zRef']> } {
  if (z === undefined) return {}
  // DF1592: no spot rather than one on a clamp
  const spot = z.blocked === true ? {} : { at: [z.at[0], z.at[1]] as const }
  return { zRef: { label: zRefText(z), level: z.level, ...spot, top: z.top } }
}

/**
 * Each operation's first line (1-based), in machining order: the first line the line map gives
 * the export operation (DF225 R2; its label comment). `ids`: the plan operation of each export
 * operation; operations left out (a resume) have no lines.
 */
function operationLines(
  lineOps: Int32Array,
  ids: readonly string[],
): { planOperationId: string; fromLine: number }[] {
  const out: { planOperationId: string; fromLine: number }[] = []
  let last = -1
  lineOps.forEach((k, i) => {
    if (k <= last) return
    last = k
    const id = ids[k]
    if (id !== undefined) out.push({ planOperationId: id, fromLine: i + 1 })
  })
  return out
}

/**
 * The connected controller's G54 when it can check this plan's soft limits: a connection is open,
 * homed, and emulates the plan's machine copy (docs/modes/run-v0.1.md#work-zero-and-the-soft-limit-check).
 */
export function connectedWorkZero(
  doc: ProjectDoc,
  planId: string,
  services: Pick<Services, 'machine'>,
): Vec3 | undefined {
  const m = services.machine
  if (m?.target === undefined || m.machineKey === undefined) return undefined
  const status = m.status()
  if (status.connection.state !== 'open' || !status.homed) return undefined
  const key = machineKeyOf(doc, planId, 'plan.export')
  return key.isOk() && key.unwrap() === m.machineKey ? status.workZero : undefined
}

/**
 * Hardening DF174: the open connection's travel box when its build puts it elsewhere than
 * `[−travel, 0]` (HOMING_FORCE_SET_ORIGIN, docs/architecture/grbl.md#build-options-df174), for the
 * soft-limit check with `connectedWorkZero`; undefined otherwise.
 */
export function connectedTravelBox(
  services: Pick<Services, 'machine'>,
): { readonly min: Vec3; readonly max: Vec3 } | undefined {
  const env = services.machine?.status().envelope
  return env?.forcedOrigin === true ? travelBox(env) : undefined
}

/**
 * `plan.export`'s note when the soft limits were not checked (hardening DF58): where to check them.
 * Doc: docs/architecture/grbl.md#plan-export-command
 */
const round3 = (v: number) => Math.round(v * 1000) / 1000 + 0

/** A `TravelFit` rounded to 0.001 mm for the result. */
function roundFit(f: TravelFit): TravelFit {
  const ends = (e: Pick<TravelFit, 'min' | 'max' | 'from' | 'to'>) => ({
    min: round3(e.min),
    max: round3(e.max),
    from: round3(e.from),
    to: round3(e.to),
  })
  return {
    axis: f.axis,
    ...ends(f),
    travel: round3(f.travel),
    ...(f.tools === undefined
      ? {}
      : {
          tools: f.tools.map((t) => ({
            n: t.n,
            name: t.name,
            ...(t.stickout === undefined ? {} : { stickout: round3(t.stickout) }),
            ...ends(t),
          })),
        }),
  }
}

export const SOFT_LIMIT_NOTE =
  "Soft limits not checked: no homed connection to this plan's machine. Before running, set the work zero and check with run.job.check (or the Run pre-flight); run.job.start checks too."

/** `plan.export`'s note where rapids at the tool's edge were not checked (DF1388), by reason. */
export const EDGE_RAPIDS_NOTES: Readonly<Record<RimGap, string>> = {
  tilted:
    'Rapids into stock at the edge of the tool were not checked: the setup is tilted. Look at the rapids in Simulation before running.',
  otherFace:
    'Rapids into stock at the edge of the tool were not checked: an earlier setup cuts from another side. Look at the rapids in Simulation before running.',
  earlierUnknown:
    'Rapids into stock at the edge of the tool were not checked: an earlier operation cannot be generated, so the stock is not known.',
  recut:
    'Rapids into stock at the edge of the tool were not checked where an earlier run already cut: what it left is not known exactly.',
}

/**
 * `plan.export`'s note when links run below the clearance height (DF64, Q105): one air pass before
 * the first real cut. Doc: docs/modes/safe-links.md#verification-on-the-virtual-machine
 */
export const LINKS_NOTE =
  'Links between operations run low over the stock (minimum retraction). Before the first real cut with such a program, run it once in the air with Z0 set 30 mm above the stock.'

const ProgramStatsSchema = z.object({
  cutLength: z.number().describe('mm'),
  rapidLength: z.number().describe('mm'),
  estimatedSeconds: z.number().describe('Machine acceleration if set, incl. dwells'),
  dwellSeconds: z.number(),
  toolChanges: z.number().int().describe('Tool changes that pause the program (M0)'),
})

/**
 * SF1: the note on an exported file with a `G53` lift: another sender runs it on a machine that
 * was not homed too. DFYOM's own runs are homed.
 * Doc: docs/architecture/grbl.md#tool-change-position-hardening-df169
 */
const HOMING_NOTE =
  'The program lifts in machine coordinates at each stop. Home the machine before running it in another sender: unhomed, the lift can go down into the stock.'

export const planExport = defineCommand({
  kind: 'effect',
  name: 'plan.export',
  summary:
    "Export a setup's GRBL gCode: regenerates stale toolpaths, writes it, returns stats and warnings.",
  title: () => 'Export gCode',
  machine: false,
  // apply first: docs/architecture/apply.md#implicit-apply
  applyFirst: true,
  args: z.object({
    planId: PlanIdSchema,
    target: z
      .string()
      .min(1)
      .refine(
        (t) => isGcodeFileName(t) || isFolderTarget(t),
        `must be a ${GCODE_EXTENSIONS.join(', ')} file or a folder ending in /`,
      )
      .describe('Absolute path, or folder ending in / (project-s1.nc)'),
    setupId: PlanRecordIdSchema.optional().describe('Required if several setups'),
    confirm: z.boolean().default(false).describe('Replace an existing file'),
    acceptOvercut: z.boolean().optional().describe('Despite plan.overcut, if the user agreed'),
  }),
  result: z.object({
    filePath: z.string(),
    laserFile: z
      .object({
        filePath: z.string(),
        lines: z.number().int(),
        stats: ProgramStatsSchema,
        sendBefore: z.array(z.string()),
        sendAfter: z.array(z.string()),
      })
      .optional()
      .describe(
        'Laser work goes to its own file, run after filePath; a person sends the setting lines by hand',
      ),
    setupId: z.string(),
    uncut: z
      .object({ count: z.number().int(), first: z.array(z.string()) })
      .optional()
      .describe('Places the design removes that stay uncut: tell the user before cutting'),
    lines: z.number().int().describe('gCode lines (what a sender streams)'),
    stats: ProgramStatsSchema,
    warnings: z
      .array(PlanWarningSchema)
      .describe(
        'plan.stockChanged (the program is for another stock than the part now has), plan.restMaterial and plan.workholding.unmachined (what stays uncut), plan.machine, plan.travel.engagement and plan.check (rules recutUnsure, earlierUnknown, rapidIntoRim) findings; they never block the export',
      ),
    planWarnings: OpenWarningsSchema.optional(),
    softLimitChecked: z
      .boolean()
      .describe('Whether the soft-limit check ran (needs the work zero of a connected machine)'),
    softLimitNote: z
      .string()
      .optional()
      .describe('Without the check: how to check the soft limits before running'),
    edgeRapidsNote: z
      .string()
      .optional()
      .describe('Where the check for rapids into stock at the edge of the tool did not look'),
    travelFit: z
      .array(
        z.object({
          axis: z.enum(['x', 'y', 'z']),
          min: z.number(),
          max: z.number(),
          travel: z.number(),
          from: z.number(),
          to: z.number(),
          // several tools, output only: docs/architecture/grbl.md#every-tools-z-travel-df1587
          tools: z
            .array(
              z.object({
                n: z.number().int(),
                name: z.string(),
                stickout: z.number().optional(),
                min: z.number(),
                max: z.number(),
                from: z.number(),
                to: z.number(),
              }),
            )
            .optional(),
        }),
      )
      .optional()
      .describe(
        "Without the check, per axis: extent of the whole program (work coords, mm) and the work-zero machine positions [from, to] that stay within soft limits [-travel, 0]; from > to: none fits. Z covers every tool: from/to is the first tool's Z zero, the later ones by the plan's stickouts; tools: each with its own Z zero",
      ),
    belowStock: z
      .number()
      .optional()
      .describe('mm the cuts go below the stock, with no base declared: it needs a spoilboard'),
    regenerated: z
      .array(z.string())
      .describe('Plan operations whose toolpath was missing or stale and was generated'),
    linksNote: z
      .string()
      .optional()
      .describe('With links lowered over the stock (DF64): the air pass advice'),
    homingNote: z
      .string()
      .optional()
      .describe('With stops that lift in machine coordinates: home the machine first'),
  }),
  async run(doc, args, ctx) {
    // the app's mode may be switched while this waits (workers.md#changes-during-an-export)
    const services = inOneMode(ctx.services)
    const files = services.exportFiles
    if (files === undefined)
      return fail('internal.unexpected', 'no export file service', { where: 'plan.export' })
    const workZero = connectedWorkZero(doc, args.planId, services)
    const box = workZero === undefined ? undefined : connectedTravelBox(services)
    const exported = await exportPlan(doc, args.planId, services, {
      split: true,
      ...(args.acceptOvercut === true ? { acceptOvercut: true } : {}),
      ...(args.setupId === undefined ? {} : { setupId: args.setupId }),
      ...(workZero === undefined ? {} : { workZero }),
      ...(box === undefined ? {} : { travelBox: box }),
      ...(services.machine?.target === 'virtual' ? { sameZero: true } : {}),
    })
    if (exported.isErr()) return exported
    const e = exported.unwrap()
    const target = isFolderTarget(args.target)
      ? `${args.target}${gcodeFileStem(doc, args.planId, e.setupId)}.nc`
      : args.target
    // LZ6: never one file that another sender would run the laser's part of with the spindle
    const laser = e.split?.laser
    // DF831: nothing milled: the laser's file alone
    const only = laser !== undefined && e.split?.milling === undefined
    const out = e.split?.milling ?? (only ? laser : e)
    const write = async (path: string, text: string, free: readonly string[] = []) =>
      (await files.write(path, text, { confirm: args.confirm, free })).mapErr((x) =>
        x.withContext('plan.export', { planId: args.planId }),
      )
    // both or none: a laser file already there refuses the milling file too
    const written = await write(
      only ? laserFilePath(target) : target,
      out.text,
      laser === undefined || only ? [] : [laserFilePath(target)],
    )
    if (written.isErr()) return Err(written.unwrapErr())
    const second =
      laser === undefined
        ? undefined
        : only
          ? written
          : await write(laserFilePath(target), laser.text)
    if (second?.isErr() === true) return Err(second.unwrapErr())
    const plan = doc.plans[args.planId]
    const uncut = plan === undefined ? undefined : uncutSummary(plan, e.warnings)
    // SF5: the toolpaths are current now, so the plan says all it has to
    const open = await openWarningsAfter(doc, args.planId, e, { ...ctx, services })
    return Ok({
      ...(uncut === undefined ? {} : { uncut }),
      filePath: written.unwrap().filePath,
      ...(laser === undefined || second === undefined
        ? {}
        : {
            laserFile: {
              filePath: second.unwrap().filePath,
              lines: laser.lines.length,
              stats: laser.stats,
              sendBefore: [...laser.before],
              sendAfter: [...laser.after],
            },
          }),
      setupId: e.setupId,
      lines: out.lines.length,
      stats: out.stats,
      warnings: [...e.warnings],
      ...(open === undefined ? {} : { planWarnings: open }),
      softLimitChecked: e.softLimitChecked,
      ...(e.softLimitChecked
        ? {}
        : { softLimitNote: SOFT_LIMIT_NOTE, travelFit: e.travelFit.map(roundFit) }),
      ...(e.rimGap === undefined ? {} : { edgeRapidsNote: EDGE_RAPIDS_NOTES[e.rimGap] }),
      ...(e.program.setup?.belowStock === undefined
        ? {}
        : { belowStock: round3(e.program.setup.belowStock) }),
      regenerated: [...e.regenerated],
      ...(e.lowLinks > 0 ? { linksNote: LINKS_NOTE } : {}),
      ...([...out.lines, ...(laser?.lines ?? [])].some(usesMachineCoordinates)
        ? { homingNote: HOMING_NOTE }
        : {}),
    })
  },
})
