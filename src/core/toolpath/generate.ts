/**
 * `plan.toolpath.generate` (job) and `plan.toolpath.get` (query): generators run on the
 * `toolpath` worker lane, one plan operation after another; results go to the project's
 * `ToolpathCache`. Docs: docs/architecture/workers.md#toolpath-cache,
 * docs/modes/plan-v0.1.md#toolpath-generation-job
 */
import { machiningDTO } from '../plan/passes/roughing'
import { z } from 'zod'
import type { AppError } from '../../shared/errors/app-error'
import { AppErrorDataSchema } from '../../shared/errors/schema'
import { Err, fail, Ok, tryAsync, type AppResult, type AsyncAppResult } from '../../shared/result'
import type { JobContext, QueryContext } from '../commands/context'
import type { WorkerControl, WorkerPort } from '../commands/jobs'
import type { Region2dPort } from '../geometry/2d/port'
import { isRegion2dTrap } from '../geometry/2d/traps'
import type { PlanOperationInput } from '../plan/inputs'
import { defineCommand, defineQuery } from '../commands/define'
import { planErrorSplit, planOperationInputs } from '../plan/inputs'
import { aidName, planOpLabel, UNKNOWN_OPERATION } from '../plan/labels'
import { leavesSkin } from '../plan/order'
import { derivePasses } from '../plan/passes/derive'
import { tagPasses } from '../plan/passes/tag'
import { planPendingApply } from '../plan/pending'
import { PlanIdSchema, PlanRecordIdSchema } from '../plan/plan.dto'
import { toolpathGenerate, toolpathSeedTask, toolpathTrimTask } from '../workers/tasks'
import type { Operation } from '../design/operation'
import { airTrimFlag } from '../plan/flags'
import { operationEnvelope } from '../plan/holder-stock'
import type { StockSize } from '../geometry/face'
import {
  AIR_MARGIN,
  AIR_MARGIN_OTHER,
  mayHoldAir,
  removalTouches,
  trimmablePass,
  trimRegion,
  type AirMargin,
  type EarlierReading,
  type TrimBox,
} from '../stock/air-trim'
import { engagementFeedTool } from './engagement-feed'
import { seedCell, setupsOf } from '../plan/truth-before'
import { resolveSetupFrame } from './setup-frame'
import { simulateTilt } from './simulate'
import { toolpathTool } from './inputs'
import type { ProjectDoc } from '../project/document'
import { checkOnLane } from '../plan/lane-check'
import { laserError, laserMarks } from '../plan/laser-marks'
import { PlanWarningSchema } from '../plan/checks'
import { awaitMachinedDoc, awaitPartFailed, isLeftOut, machinedDoc } from '../plan/left-out'
import { loadPlan } from '../plan/plan'
import { asCutStamps, type AsCutStamp } from '../plan/in-process-stock'
import { truthBeforeInput, type UpstreamEntry } from '../plan/truth-before'
import { mayReadSlopeTruth, readsSlopeTruth, slopeTruth, tiltTruth } from '../plan/tilt-truth'
import { hashJson } from '../plan/snapshot'
import { readsSeed, readsTruth } from '../stock/adaptive-seed'
import type { Box } from './beside-stock'
import { trusting, type GeneratorRequest } from './request'
import { holderReach } from './keep-out'
import { resolveHolder } from '../library/holder'
import { toolEnvelope } from '../plan/workholding/envelope'
import { holderSizes } from '../plan/workholding/findings'
import { footprintBounds } from '../plan/workholding/obstacles'
import { CLAMPS_STATED, type ToolpathCache } from './cache'
import { toGeneratorInputs } from './inputs'
import { capToolFeeds } from './tool-cap'
import type { Toolpath } from './model'
import { toolpathOverreach, type Overreach } from './overreach'
import { restShading } from './rest-shading'
import { roughTrials, trialInputs } from '../plan/rough-suggestion'
import {
  FLAT_MIN_SECONDS,
  secondsOf,
  slopeTrialInputs,
  slopeTrials,
  type SlopeTrial,
} from '../plan/slope-suggestion'
import { keepPlain, plainTrialInputs, plainTrials } from '../plan/slow-adaptive'
import { Tool } from '../library/tool'
import { ToolpathSchema } from './schemas'
import { setupOrientation } from './wcs'

const ErrorSchema = AppErrorDataSchema

export const OPERATION_OUTCOMES = ['generated', 'cached', 'failed', 'skipped'] as const

const OperationOutcome = z.object({
  planOperationId: z.string(),
  status: z.enum(OPERATION_OUTCOMES),
  error: ErrorSchema.optional().describe('Only when failed or skipped (its error findings)'),
})
type OperationOutcome = z.output<typeof OperationOutcome>

/** The project's toolpath cache, pinned to the mode of the moment (DF1157) for the caller's job. */
export function cacheOf(
  services: QueryContext['services'],
  where: string,
): AppResult<ToolpathCache> {
  return services.toolpaths === undefined
    ? fail('internal.unexpected', 'no toolpath cache configured', { where })
    : Ok(services.toolpaths.pinned())
}

/** What to try when the geometry kernel fails on an operation (llm-api.md#a7-refusals-that-say-what-to-do). */
const GEOMETRY_HINT =
  'the 2D offset failed at this geometry: change a size, offset or stepover of the operation slightly (e.g. 0.01 mm) and generate again'

/**
 * How far the tool of `input` reaches past the stock sides along `toolpath` (hardening DF59):
 * docs/modes/plan-v0.2.md#tool-reach-past-the-stock-and-clamps-hardening-df59-interim
 */
export function inputOverreach(input: PlanOperationInput, toolpath: Toolpath): Overreach {
  const stock = {
    length: input.stock.length.canonical,
    width: input.stock.width.canonical,
    thickness: input.stock.thickness.canonical,
  }
  const size = setupOrientation(input.setup.direction, input.setup.rotation, stock).size
  // the stock's front-left corner sits at −zero in a WCS with a moved zero (alignment phase 1)
  const z = input.setup.zero ?? [0, 0]
  return toolpathOverreach(
    toolpath,
    input.tool.diameter.canonical,
    [size[0], size[1]],
    [-z[0] || 0, -z[1] || 0],
  )
}

const OverreachSchema = z
  .object({ xMin: z.number(), xMax: z.number(), yMin: z.number(), yMax: z.number() })
  .describe('mm the tool reaches past the stock left, right, front, back on the machine')

const RestSchema = z
  .object({
    level: z.number().describe('Z of the roughing’s lowest level, setup WCS mm'),
    area: z.number().describe('mm²'),
    patch: z
      .array(
        z.object({
          outer: z.array(z.tuple([z.number(), z.number()])),
          holes: z.array(z.array(z.tuple([z.number(), z.number()]))),
        }),
      )
      .describe('Setup WCS mm (left out of agents’ results)'),
  })
  .describe('What the roughing left for this operation’s tool (DF122)')

/**
 * Errors of an upstream generation that a fallback must not hide: a cancel, and a 2D-library trap
 * (a different toolpath without it, D-df629: docs/architecture/shapes.md#traps-of-the-library).
 */
const passedOn = (e: AppError): boolean => e.code === 'op.aborted' || isRegion2dTrap(e)

/**
 * The rest region of an operation cut after its roughing (DF122), for the Plan viewport's
 * shading: docs/modes/roughing.md#plan-viewport-rest-shading. Null without a roughing before it,
 * without the 2D port, or when the 2D library fails (the preview just shows no shading); a
 * 2D-library trap is passed on (DF630: the shading must not change with it).
 */
function inputRest(
  input: PlanOperationInput,
  port: Region2dPort | undefined,
): AppResult<z.output<typeof RestSchema> | null> {
  if (input.restAfter === undefined || port === undefined) return Ok(null)
  const rest = toGeneratorInputs(input, port).andThen((r) => restShading(r, port))
  if (rest.isErr()) return isRegion2dTrap(rest.unwrapErr()) ? Err(rest.unwrapErr()) : Ok(null)
  if (rest.unwrap() === undefined) return Ok(null)
  const s = rest.unwrap()!
  return Ok({
    level: s.level,
    area: s.area,
    patch: s.patch.map((p) => ({
      outer: p.outer.map((q): [number, number] => [q[0], q[1]]),
      holes: p.holes.map((h) => h.map((q): [number, number] => [q[0], q[1]])),
    })),
  })
}

const failed = (planOperationId: string, e: AppError): OperationOutcome => ({
  planOperationId,
  status: 'failed',
  error: (e.code === 'geometry.evaluation'
    ? e.withContext('plan.toolpath.generate', { planOperationId, hint: GEOMETRY_HINT })
    : e
  ).toWireData(),
})

/**
 * What a pass that reads the truth (SM-8) is seeded from: the plan's operations before one in
 * machining order and its as-cut stamps, computed on first use per operation.
 * Doc: docs/architecture/stock-model.md#adaptive-seeding-sm-8
 */
export interface PlanUpstream {
  before(
    planOperationId: string,
  ): AppResult<{ inputs: readonly PlanOperationInput[]; stamps: readonly AsCutStamp[] }>
}

/**
 * The upstream of `planId` in `doc`: an operation's earlier inputs come from `planOperationInputs`
 * over the operations up to it (findings of later ones do not reach it).
 */
export function planUpstream(
  doc: ProjectDoc,
  planId: string,
  port?: Region2dPort,
  /** DF691: operations not known to be cut, left out. */
  absent?: ReadonlySet<string>,
): PlanUpstream {
  const where = 'planUpstream'
  const memo = new Map<
    string,
    AppResult<{ inputs: readonly PlanOperationInput[]; stamps: readonly AsCutStamp[] }>
  >()
  return {
    before(planOperationId) {
      let got = memo.get(planOperationId)
      if (got === undefined) {
        got = loadPlan(doc, planId, where).andThen((plan) => {
          const order = plan.setups.flatMap((s) => s.operations.map((o) => o.id))
          const at = order.indexOf(planOperationId)
          const ids = at < 0 ? order : order.slice(0, at + 1)
          return planOperationInputs(doc, planId, ids, port).map((all) => {
            const k = all.findIndex((i) => i.planOperationId === planOperationId)
            const before = k < 0 ? all : all.slice(0, k)
            return {
              inputs: before.filter((i) => absent?.has(i.planOperationId) !== true),
              stamps: asCutStamps(plan, port),
            }
          })
        })
        memo.set(planOperationId, got)
      }
      return got
    },
  }
}

/**
 * SM-8: `request` with its seeds read from the truth before `input` (the earlier operations'
 * toolpaths ensured first, in machining order); an error when the truth is unknown (an earlier
 * operation fails), and the pass is then cut from its assumed rest (P3) as before SM-8.
 */
async function seeded(
  cache: ToolpathCache,
  workers: WorkerPort,
  input: PlanOperationInput,
  request: GeneratorRequest,
  ctl: WorkerControl,
  region2d: Region2dPort | undefined,
  upstream: PlanUpstream,
): AsyncAppResult<GeneratorRequest> {
  const before = upstream.before(input.planOperationId)
  if (before.isErr()) return before
  const { inputs, stamps } = before.unwrap()
  const earlier: UpstreamEntry[] = []
  const quiet: WorkerControl = { signal: ctl.signal, progress: () => undefined }
  for (const e of inputs) {
    const tp = await ensureToolpath(cache, workers, e, quiet, region2d, upstream)
    if (tp.isErr()) return tp
    earlier.push({ input: e, toolpath: tp.unwrap().toolpath })
  }
  const stock = {
    length: input.stock.length.canonical,
    width: input.stock.width.canonical,
    thickness: input.stock.thickness.canonical,
  }
  const truth = truthBeforeInput(earlier, stamps, stock)
  return workers.run(
    toolpathSeedTask,
    { request, stock, direction: input.setup.direction, ...truth, stamps },
    ctl,
  )
}

/**
 * SM-10h: `input` with the truth before it when it is on a tilted setup (the earlier setups and
 * the setup's own earlier operations; their toolpaths ensured first, in machining order), so each
 * operation starts at the material left (`tiltedTargets`). Unknown (an earlier operation fails, the plan cannot be read): the input as
 * it is (the stock box, as before SM-10h); an abort aborts.
 * Doc: docs/architecture/stock-model.md#sm-10h-implemented
 */
async function withTiltTruth(
  cache: ToolpathCache,
  workers: WorkerPort,
  input: PlanOperationInput,
  ctl: WorkerControl,
  region2d: Region2dPort | undefined,
  upstream: PlanUpstream,
): AsyncAppResult<PlanOperationInput> {
  // DF280 slice 2: an axis pocket or facing on a face with a sloped floor reads it too
  const axis = input.setup.tilt === undefined
  if (axis && !mayReadSlopeTruth(input)) return Ok(input)
  const before = upstream.before(input.planOperationId)
  if (before.isErr()) return Ok(input)
  if (axis && !readsSlopeTruth(input, before.unwrap().inputs)) return Ok(input)
  const earlier: UpstreamEntry[] = []
  const quiet: WorkerControl = { signal: ctl.signal, progress: () => undefined }
  for (const e of before.unwrap().inputs) {
    const tp = await ensureToolpath(cache, workers, e, quiet, region2d, upstream)
    if (tp.isErr()) return passedOn(tp.unwrapErr()) ? tp : Ok(input)
    earlier.push({ input: e, toolpath: tp.unwrap().toolpath })
  }
  const stock = {
    length: input.stock.length.canonical,
    width: input.stock.width.canonical,
    thickness: input.stock.thickness.canonical,
  }
  if (axis) {
    const truth = slopeTruth(input.setup, stock, earlier)
    return Ok(truth === undefined ? input : { ...input, slopeTruth: truth })
  }
  const truth = tiltTruth(input.setup, stock, earlier)
  return Ok(truth === undefined ? input : { ...input, tiltTruth: truth })
}

/** A plan operation's WCS in the stock frame (`resolveSetupFrame`). */
function wcsOf(input: PlanOperationInput, stock: StockSize) {
  const tilt = input.setup.tilt
  return resolveSetupFrame(
    {
      direction: input.setup.direction,
      rotation: input.setup.rotation,
      zero: input.setup.zero,
      ...(tilt === undefined ? {} : { tilt: simulateTilt(tilt) }),
    },
    stock,
  ).wcs
}

/** Whether an earlier operation's cuts can have reached `region` (in `input`'s WCS). */
function reachTest(input: PlanOperationInput, region: TrimBox): (e: UpstreamEntry) => boolean {
  const stock = {
    length: input.stock.length.canonical,
    width: input.stock.width.canonical,
    thickness: input.stock.thickness.canonical,
  }
  const frame = wcsOf(input, stock)
  return (e) => {
    const radius = toolpathTool(e.input.tool, e.input.toolSnapshotId).diameter / 2
    return removalTouches(e.toolpath, radius, wcsOf(e.input, stock), frame, stock, region)
  }
}

/** A through cut: the piece it frees may lie in its kerf (T1's pinning). */
const freesPieces = (op: Operation): boolean =>
  (op.kind === 'profile' && op.depth.isNone() && !leavesSkin(op)) ||
  (op.kind === 'pocket' && op.through === true) ||
  (op.kind === 'drilling' && op.bottom === 'through') ||
  (op.kind === 'line' && op.depth.kind === 'through')

/**
 * SM-13: `toolpath` with the air the truth before `input` proves re-linked (`toolpath.trim`, after
 * the earlier operations' toolpaths are ensured): a facing, pocket or profile with an offset clearing pass
 * and something before it. Anything unknown (an earlier operation fails, the sweep fails): the
 * toolpath as generated; an abort aborts.
 * Doc: docs/architecture/stock-model.md#air-cut-trimming-sm-13
 */
async function airTrimmed(
  cache: ToolpathCache,
  workers: WorkerPort,
  input: PlanOperationInput,
  toolpath: Toolpath,
  request: GeneratorRequest,
  ctl: WorkerControl,
  region2d: Region2dPort | undefined,
  upstream: PlanUpstream,
): AsyncAppResult<Toolpath> {
  if (
    !airTrimFlag.on ||
    (input.kind !== 'facing' && input.kind !== 'pocket' && input.kind !== 'profile')
  )
    return Ok(toolpath)
  // the user's way out (as DF165's): a feed rate entered or locked runs as entered, untrimmed
  const feed = input.feeds.fields.feedRate.mapOr<string | undefined>(undefined, (f) => f.source)
  if ((feed !== 'calculator' && feed !== 'preset') || input.feeds.locked.includes('feedRate'))
    return Ok(toolpath)
  // a side setup: the travel check's field for a side face ignores the other faces' cuts (its
  // links over them would read as fed through material)
  const d = input.setup.direction
  if (input.setup.tilt === undefined && d !== '+z' && d !== '-z') return Ok(toolpath)
  const tool = toolpathTool(input.tool, input.toolSnapshotId)
  if (!engagementFeedTool(tool) || !toolpath.passes.some(trimmablePass)) return Ok(toolpath)
  const before = upstream.before(input.planOperationId)
  if (before.isErr()) return Ok(toolpath)
  const { inputs, stamps } = before.unwrap()
  if (inputs.length === 0 && stamps.length === 0) return Ok(toolpath)
  const stock = {
    length: input.stock.length.canonical,
    width: input.stock.width.canonical,
    thickness: input.stock.thickness.canonical,
  }
  const frame = wcsOf(input, stock)
  const region = trimRegion(toolpath, tool.diameter / 2 + AIR_MARGIN_OTHER.xy + 1)
  if (region === undefined) return Ok(toolpath)
  const reaches = reachTest(input, region)
  // the early-out (before any truth is built): only the earlier operations whose cuts reach the
  // region are swept (leaving one out only leaves material: less air, never more); none and no
  // stamp, nothing to trim
  const earlier: UpstreamEntry[] = []
  const quiet: WorkerControl = { signal: ctl.signal, progress: () => undefined }
  for (const e of inputs) {
    const tp = await ensureToolpath(cache, workers, e, quiet, region2d, upstream)
    if (tp.isErr()) return passedOn(tp.unwrapErr()) ? tp : Ok(toolpath)
    const entry = { input: e, toolpath: tp.unwrap().toolpath }
    if (reaches(entry)) earlier.push(entry)
  }
  if (earlier.length === 0 && stamps.length === 0) return Ok(toolpath)
  const first = (request.kind === 'group' ? request.parts[0] : request)?.inputs[0]
  const machine = input.machine.isSome() ? input.machine.unwrap() : undefined
  const envelope = operationEnvelope(input)
  // DF1179: another setup's cuts, or an earlier run's, are air only at a larger margin
  const here = earlier.filter((e) => e.input.setup.id === input.setup.id)
  const others = stamps.length > 0 || here.length < earlier.length
  // the second early-out: the sweep below is the cost, and most operations cross no earlier cut
  const reading = (entries: readonly UpstreamEntry[], margin: AirMargin) => ({
    cuts: entries.map((e) => ({
      toolpath: e.toolpath,
      radius: toolpathTool(e.input.tool, e.input.toolSnapshotId).diameter / 2,
      frame: wcsOf(e.input, stock),
    })),
    margin,
  })
  const may = (readings: readonly EarlierReading[], point = false) =>
    mayHoldAir(toolpath, tool.diameter / 2, readings, frame, stock, region, {
      keepDescents: input.kind === 'profile',
      point,
    })
  const near = reading(here, AIR_MARGIN)
  if (stamps.length === 0 && !may(others ? [near, reading(earlier, AIR_MARGIN_OTHER)] : [near]))
    return Ok(toolpath)
  // DF1179: a through profile's part may be loose once it is cut through
  const loose = input.kind === 'profile' && input.operations.some(freesPieces)
  // this setup's cuts are swept apart only where they can prove anything; the whole then goes on
  // from them (what is left does not depend on the order), so they are swept once
  const apart =
    others && here.length > 0 && (stamps.length > 0 || may([near], true))
      ? setupsOf(here)
      : undefined
  const swept =
    apart === undefined
      ? setupsOf(earlier)
      : [...apart, ...setupsOf(earlier.filter((e) => !here.includes(e)))]
  const got = await workers.run(
    toolpathTrimTask,
    {
      toolpath,
      simulate: { stock, cell: seedCell(stock), setups: swept },
      ...(apart === undefined ? {} : { own: { stock, cell: seedCell(stock), setups: apart } }),
      stamps,
      frame,
      loose,
      // a stamped (cut) operation is not known: pinned (any earlier through cut: its piece)
      pinned: stamps.length > 0 || inputs.some((e) => e.operations.some(freesPieces)),
      options: {
        tool,
        ...(others ? { margin: AIR_MARGIN_OTHER } : {}),
        ...(input.kind === 'profile' ? { keepDescents: true } : {}),
        ...(machine === undefined
          ? {}
          : {
              maxFeed: Math.min(machine.maxFeedRate.x.canonical, machine.maxFeedRate.y.canonical),
            }),
        ...(envelope.length === 0 ? {} : { envelope }),
        // the setup's workholding: never air within the check's margin of an item (the
        // generator went round it)
        ...(input.keepOut === undefined || input.keepOut.zones.length === 0
          ? {}
          : {
              workholding: {
                zones: input.keepOut.zones.map((z) => ({ footprint: z.footprint, zMax: z.zMax })),
                margin: input.keepOut.margin,
                radius:
                  Math.max(
                    tool.diameter,
                    input.tool.shankDiameter.isSome()
                      ? input.tool.shankDiameter.unwrap().canonical
                      : 0,
                  ) / 2,
              },
            }),
        ...(first?.maxFeedRate === undefined ? {} : { maxFeedRate: first.maxFeedRate }),
        ...(first?.planner === undefined ? {} : { planner: first.planner }),
      },
    },
    quiet,
  )
  if (got.isErr()) return got.unwrapErr().code === 'op.aborted' ? got : Ok(toolpath)
  return Ok(got.unwrap())
}

/**
 * DF860: `tp` with its tool's max feed and max plunge rate held on every move (`capToolFeeds`),
 * timed as the generator timed it (the request's machine rates and planner).
 * Doc: docs/architecture/feeds-speeds.md#tool-max-feed-hardening-df860
 */
function toolCapped(input: PlanOperationInput, request: GeneratorRequest, tp: Toolpath): Toolpath {
  const first = (request.kind === 'group' ? request.parts[0] : request)?.inputs[0]
  const t = input.tool
  return capToolFeeds(
    tp,
    {
      ...(t.maxFeedRate.isSome() ? { feed: t.maxFeedRate.unwrap().canonical } : {}),
      ...(t.maxPlungeRate.isSome() ? { plunge: t.maxPlungeRate.unwrap().canonical } : {}),
    },
    first?.maxFeedRate,
    first?.planner,
  )
}

/**
 * DF1157: whether an operation's setup is trusted: the app's mode, not tilted, no unmodelled clamp
 * stated. Doc: docs/modes/safe-links.md#nothing-but-the-setup-df1157
 */
const trustedInput = (cache: ToolpathCache, input: PlanOperationInput): boolean =>
  cache.trustSetup && input.setup.tilt === undefined && !input.inputHash.endsWith(CLAMPS_STATED)

/**
 * DF1163: in a trusted setup the keep-out knows the stated holder, by the collision check's own
 * envelope (`checkOperations`: the tool's holder, else the machine's, at the plan's stickout). Not
 * in the hash: that holds the tool, the machine and the stickout already.
 */
export function withHolder(input: PlanOperationInput, trusted: boolean): PlanOperationInput {
  if (!trusted || input.keepOut === undefined) return input
  const sizes = resolveHolder(input.tool, input.machine).mapOr(undefined, holderSizes)
  if (sizes === undefined) return input
  const t = input.tool
  const holder = toolEnvelope(
    {
      diameter: t.diameter.canonical,
      ...(t.shankDiameter.isSome() ? { shankDiameter: t.shankDiameter.unwrap().canonical } : {}),
    },
    input.stickout,
    sizes,
  ).map(({ radius, zFrom }) => ({ radius, zFrom }))
  return { ...input, keepOut: { ...input.keepOut, holder } }
}

/** The request of an operation, as its setup's trust has it (DF1157, DF1158, DF1163). */
function requestOf(
  cache: ToolpathCache,
  input: PlanOperationInput,
  region2d: Region2dPort | undefined,
): AppResult<GeneratorRequest> {
  const trusted = trustedInput(cache, input)
  const own = withHolder(input, trusted)
  return toGeneratorInputs(own, region2d).map((r) => (trusted ? trusting(r, holderBoxes(own)) : r))
}

/**
 * DF1158: where the holder could meet the setup's workholding, for the kinds that are told of it
 * (facing, pocket): the items' boxes grown by their margin and the holder's reach.
 */
export const holderBoxes = (
  input: Pick<PlanOperationInput, 'kind' | 'keepOut'>,
): readonly Box[] | undefined =>
  input.kind === 'facing' || input.kind === 'pocket'
    ? (input.keepOut?.zones ?? []).map((z) =>
        // (an entry may go as deep as the operation: every part of the holder counts)
        footprintBounds(
          z.footprint,
          holderReach(input.keepOut!, -Infinity) + input.keepOut!.margin,
        ),
      )
    : undefined

/**
 * The current toolpath of one plan operation: the cache entry for its `inputHash`, else
 * generated on the `toolpath` lane and stored. Shared by the job and the export.
 *
 * SM-8: a pass that reads the truth (`readsTruth`: adaptive clearing after a rest) is seeded
 * first (`toolpath.seed`, after the operations before it); its seeded request keys the early
 * cutoff (`ToolpathCache.view`), so an upstream edit that leaves its region of interest alone
 * reuses the toolpath ('cached').
 */
export async function ensureToolpath(
  cache: ToolpathCache,
  workers: WorkerPort,
  input: PlanOperationInput,
  ctl: WorkerControl,
  region2d: Region2dPort | undefined,
  upstream: PlanUpstream,
): AsyncAppResult<{ toolpath: Toolpath; status: 'generated' | 'cached' }> {
  const got = await cachedOrGenerated(cache, workers, input, ctl, region2d, upstream)
  // DF1335: Plan says of the setups after it that they count on it
  if (got.isErr() && !passedOn(got.unwrapErr())) cache.setFailed(input.inputHash)
  return got
}

async function cachedOrGenerated(
  cache: ToolpathCache,
  workers: WorkerPort,
  input: PlanOperationInput,
  ctl: WorkerControl,
  region2d: Region2dPort | undefined,
  upstream: PlanUpstream,
): AsyncAppResult<{ toolpath: Toolpath; status: 'generated' | 'cached' }> {
  const hit = cache.get(input.inputHash)
  if (hit !== undefined) {
    cache.remember(input.planId, input.planOperationId, input.inputHash)
    return Ok({ toolpath: hit, status: 'cached' })
  }
  // SM-13 (DF419): the truth changed, not the generator's input: trim the cached generation again
  const generated =
    input.generationHash === input.inputHash ? undefined : cache.get(input.generationHash)
  if (generated !== undefined) {
    const request = requestOf(cache, input, region2d)
    if (request.isErr()) return request
    const trimmed = await airTrimmed(
      cache,
      workers,
      input,
      generated,
      request.unwrap(),
      ctl,
      region2d,
      upstream,
    )
    if (trimmed.isErr()) return trimmed
    const capped = toolCapped(input, request.unwrap(), trimmed.unwrap())
    cache.set(input.planId, input.planOperationId, input.inputHash, capped)
    return Ok({ toolpath: capped, status: 'generated' })
  }
  // SM-10h: a tilted setup's operation starts at what the earlier setups left
  const truthful = await withTiltTruth(cache, workers, input, ctl, region2d, upstream)
  if (truthful.isErr()) return truthful
  const request = requestOf(cache, truthful.unwrap(), region2d)
  if (request.isErr()) return request
  let req = request.unwrap()
  let view: string | undefined
  // DF995: what the truth says of the cut a pocket crosses is in the toolpath, not in its
  // generation key
  const crossing = seeds(input, req) && !readsSeed(req)
  // SM-10c: on a tilted setup the seed is not read (its field is a face frame's): the pass is cut
  // from its assumed rest (P3), as before SM-8
  if (seeds(input, req)) {
    const got = await seeded(cache, workers, input, req, ctl, region2d, upstream)
    if (got.isErr() && passedOn(got.unwrapErr())) return got
    if (got.isOk()) {
      req = got.unwrap()
    }
    if (got.isOk() && !crossing) {
      // the generator's whole input: equal keys, equal toolpaths
      view = hashJson({ request: req, passes: derivePasses(input), kind: input.strategy.kind })
      const was = cache.view(view)
      const found = was === undefined ? undefined : cache.get(was)
      const old = found === undefined ? undefined : toolCapped(input, req, found)
      if (old !== undefined) {
        cache.set(input.planId, input.planOperationId, input.inputHash, old)
        cache.setView(view, input.inputHash)
        return Ok({ toolpath: old, status: 'cached' })
      }
    }
  }
  const tp = await workers.run(toolpathGenerate, req, ctl)
  if (tp.isErr()) return tp
  // each pass names the plan pass that cut it (PW2)
  let toolpath = tagPasses(tp.unwrap(), derivePasses(input), input.strategy.kind)
  // SM-13: the air the truth before it proves re-linked (not a seeded request: its view key
  // reuses a toolpath across upstream edits)
  if (view === undefined) {
    // the generation on its own key: a change of the truth alone only trims again
    if (input.generationHash !== input.inputHash && !crossing)
      cache.set(input.planId, input.planOperationId, input.generationHash, toolpath)
    const trimmed = await airTrimmed(cache, workers, input, toolpath, req, ctl, region2d, upstream)
    if (trimmed.isErr()) return trimmed
    toolpath = trimmed.unwrap()
  }
  // DF860: last, so nothing scaled after the feeds' resolution runs above the tool's caps
  toolpath = toolCapped(input, req, toolpath)
  cache.set(input.planId, input.planOperationId, input.inputHash, toolpath)
  if (view !== undefined) cache.setView(view, input.inputHash)
  return Ok({ toolpath, status: 'generated' })
}

/** The laser marks among `ids` (all by default) as outcomes: there, or failed with their errors. */
function laserOutcomes(
  doc: ProjectDoc,
  planId: string,
  ids: readonly string[] | undefined,
  port: Region2dPort | undefined,
): AppResult<OperationOutcome[]> {
  return loadPlan(doc, planId, 'plan.toolpath.generate').map((plan) =>
    [...laserMarks(plan, port)].flatMap(([id, m]): OperationOutcome[] => {
      if (ids !== undefined && !ids.includes(id)) return []
      if (m.mark.isSome()) return [{ planOperationId: id, status: 'cached' }]
      return [failed(id, laserError(m))]
    }),
  )
}

/** The job's progress label while the roughing suggestions' trials generate (FR3). */
export const ROUGH_TRIALS_LABEL = 'Roughing suggestions'
/** The same while the pockets' other pairs generate (DF1159, DF1177). */
export const SLOPE_TRIALS_LABEL = 'Cuts compared'

/**
 * FR3, DF1159: generates the toolpaths of plan `planId`'s trials into the cache, after the plan's
 * own operations: the pockets' other pairs (`slopeTrials`, a flat pocket's when it cuts for
 * `FLAT_MIN_SECONDS`), the plain passes beside slow adaptive ones (DF1279, `plainTrials`), then the
 * roughing suggestions' (`roughTrials`). A trial that fails is left (no finding), an abort aborts.
 * Doc: docs/modes/rough-suggestion.md#generating-the-best-one
 */
async function generateTrials(
  doc: ProjectDoc,
  planId: string,
  cache: ToolpathCache,
  ctx: Pick<JobContext, 'services' | 'signal' | 'checkpoint' | 'progress'>,
  total: number,
  generated: readonly PlanOperationInput[],
): Promise<'aborted' | undefined> {
  const region2d = ctx.services.region2d
  const tools =
    ctx.services.library?.list('tool').items.filter((i) => i.values instanceof Tool) ?? []
  const pairs = slopeTrials(doc, planId)
  const own = pairs.some((t) => t.flat === true)
    ? planOperationInputs(doc, planId, undefined, region2d).unwrapOr([])
    : []
  const worth = (t: SlopeTrial) =>
    t.flat !== true || (secondsOf(cache, t.planOperationId, own) ?? 0) >= FLAT_MIN_SECONDS
  const trials: {
    readonly doc: ProjectDoc
    readonly trialPlanId: string
    readonly label: string
    readonly inputs: () => AppResult<PlanOperationInput[]>
    readonly done?: (inputs: readonly PlanOperationInput[]) => void
  }[] = [
    ...pairs.filter(worth).map((t) => ({
      ...t,
      label: SLOPE_TRIALS_LABEL,
      inputs: () => slopeTrialInputs(t, region2d),
    })),
    ...plainTrials(doc, planId, cache, generated, ctx.services.library?.lookup).map((t) => ({
      ...t,
      label: SLOPE_TRIALS_LABEL,
      inputs: () => plainTrialInputs(t, region2d),
      done: (inputs: readonly PlanOperationInput[]) => keepPlain(t, cache, inputs),
    })),
    ...roughTrials(doc, planId, { cache, tools, region2d }).map((t) => ({
      ...t,
      label: ROUGH_TRIALS_LABEL,
      inputs: () => trialInputs(t, region2d),
    })),
  ]
  const quiet: WorkerControl = { signal: ctx.signal, progress: () => undefined }
  for (const t of trials) {
    const inputs = t.inputs()
    if (inputs.isErr()) continue
    const upstream = planUpstream(t.doc, t.trialPlanId, region2d)
    for (const input of inputs.unwrap()) {
      const cp = await tryAsync(() => ctx.checkpoint(), 'op.aborted', 'checkpoint')
      if (cp.isErr()) return 'aborted'
      ctx.progress({ done: total, total, label: t.label })
      const tp = await ensureToolpath(cache, ctx.services.workers, input, quiet, region2d, upstream)
      if (tp.isErr()) {
        if (tp.unwrapErr().code === 'op.aborted') return 'aborted'
        break
      }
    }
    // (nothing is kept unless every one is cached)
    t.done?.(inputs.unwrap())
  }
  return undefined
}

export const toolpathGenerateJob = defineCommand({
  kind: 'job',
  name: 'plan.toolpath.generate',
  summary:
    "Generate a plan's toolpaths (or some plan operations') in machining order; reports each as generated, cached or failed.",
  title: () => 'Generate toolpaths',
  machine: false,
  args: z.object({
    planId: PlanIdSchema,
    planOperationIds: z
      .array(PlanRecordIdSchema)
      .optional()
      .describe('Only these plan operations; default all'),
    skipErrors: z
      .boolean()
      .optional()
      .describe(
        'Generate operations without error findings, report the others skipped with their errors; default false fails the job on any error finding',
      ),
  }),
  result: z.object({
    operations: z.array(OperationOutcome),
    warnings: z
      .array(PlanWarningSchema)
      .optional()
      .describe('plan.partFailed: the part cannot be evaluated (toolpaths made all the same)'),
  }),
  async run(stored, args, ctx) {
    const where = 'plan.toolpath.generate'
    const cache = cacheOf(ctx.services, where)
    if (cache.isErr()) return cache
    // RE4: chamfers whose edge is gone are not cut (docs/modes/edge-chamfers.md)
    const machined = await awaitMachinedDoc(stored, args.planId, ctx.services, ctx.signal)
    if (machined.isErr()) return Err(machined.unwrapErr().withContext(where))
    const doc = machined.unwrap()
    // DF305: with skipErrors the operations with error findings are left out and reported
    const split =
      args.skipErrors === true
        ? planErrorSplit(doc, args.planId, args.planOperationIds, ctx.services.region2d)
        : undefined
    if (split?.isErr() === true) return split
    const skipped = split?.unwrap().skipped ?? []
    // plan.check / plan.order findings fail the job before any worker runs
    const inputs = planOperationInputs(
      doc,
      args.planId,
      skipped.length === 0 ? args.planOperationIds : split!.unwrap().ready,
      ctx.services.region2d,
    )
    if (inputs.isErr()) return inputs
    const all = inputs.unwrap()
    // DF234 LZ4: the laser marks asked for; nothing to compute, their errors are their own
    const laser = laserOutcomes(doc, args.planId, args.planOperationIds, ctx.services.region2d)
    if (laser.isErr()) return laser
    const upstream = planUpstream(doc, args.planId, ctx.services.region2d)
    const total = all.length
    const operations: OperationOutcome[] = skipped.map((s) => ({
      planOperationId: s.planOperationId,
      status: 'skipped',
      error: s.error.toWireData(),
    }))
    const completed: string[] = []
    const abortedJob = () =>
      fail('op.aborted', `${where} was aborted`, { where, data: { completed } })
    // PW8: a roughing pass's operations are named after the machining view's part
    const part = Object.hasOwn(doc.plans, args.planId)
      ? machiningDTO(doc.plans[args.planId]!).design.part
      : undefined
    for (const [i, input] of all.entries()) {
      const id = input.planOperationId
      // progress names the operation, never its id (DF43)
      const label =
        part === undefined
          ? UNKNOWN_OPERATION
          : planOpLabel(part, {
              designOperationIds: input.operations.map((o) => o.id),
              ...aidName(doc.plans[args.planId]!, id),
            })
      const cp = await tryAsync(() => ctx.checkpoint(), 'op.aborted', 'checkpoint')
      if (cp.isErr()) return abortedJob()
      ctx.progress({ done: i, total, label })
      const tp = await ensureToolpath(
        cache.unwrap(),
        ctx.services.workers,
        input,
        {
          // no `pause`: a paused job parks between plan operations (`ctx.checkpoint()`), never
          // the single toolpath worker, which other jobs share
          signal: ctx.signal,
          progress: (p) =>
            ctx.progress({
              done: i,
              total,
              label: p.label === undefined ? label : `${label}: ${p.label}`,
            }),
        },
        ctx.services.region2d,
        upstream,
      )
      if (tp.isErr()) {
        if (tp.unwrapErr().code === 'op.aborted') return abortedJob()
        operations.push(failed(id, tp.unwrapErr()))
        continue
      }
      operations.push({ planOperationId: id, status: tp.unwrap().status })
      completed.push(id)
    }
    // FR3, DF1159: the suggestions' trials, after every operation (docs/modes/rough-suggestion.md)
    const suggested = await generateTrials(doc, args.planId, cache.unwrap(), ctx, total, all)
    if (suggested === 'aborted') return abortedJob()
    // KE5: their checks too, or the first query of the findings would compute them (KEQ2)
    const checked = await checkOnLane(doc, args.planId, cache.unwrap(), ctx, (label) =>
      ctx.progress({ done: total, total, label }),
    )
    if (checked === 'aborted') return abortedJob()
    ctx.progress({ done: total, total })
    const known = new Set(operations.map((o) => o.planOperationId))
    operations.push(...laser.unwrap().filter((o) => !known.has(o.planOperationId)))
    // DF1293: the toolpaths come from the design's values, whether or not its part can be made
    const warnings = await awaitPartFailed(stored, args.planId, ctx.services, ctx.signal)
    return Ok({ operations, ...(warnings.length === 0 ? {} : { warnings }) })
  },
})

export const toolpathGet = defineQuery({
  name: 'plan.toolpath.get',
  summary:
    "Get a plan operation's toolpath for preview: the current one (stale: false), else the last generated (stale: true), else null.",
  args: z.object({ planId: PlanIdSchema, planOperationId: PlanRecordIdSchema }),
  result: z.object({
    toolpath: ToolpathSchema.nullable(),
    stale: z.boolean().describe('True unless the toolpath matches the current inputs'),
    pendingApply: z
      .boolean()
      .describe("The plan's inputs have changes not applied yet: regenerated on Apply"),
    overreach: OverreachSchema.nullable().describe('Of the current toolpath; null when stale'),
    rest: RestSchema.nullable().describe(
      'After its roughing: the rest region; null without one or when stale',
    ),
  }),
  run(stored, args, ctx) {
    const where = 'plan.toolpath.get'
    const cache = cacheOf(ctx.services, where)
    if (cache.isErr()) return cache
    const plan = stored.plans[args.planId]
    if (plan === undefined || !Object.hasOwn(stored.plans, args.planId))
      return fail('input.malformed', `plan ${args.planId} does not exist`, {
        issues: [
          { path: ['planId'], rule: 'unknownPlan', message: 'no such plan; plan_list lists them' },
        ],
        where,
      })
    // PW8: a roughing pass's operations (`<op>_rough`) are the machining view's
    if (
      !machiningDTO(plan).setups.some((s) =>
        s.operations.some((o) => o.id === args.planOperationId),
      )
    )
      return fail('input.malformed', `plan operation ${args.planOperationId} does not exist`, {
        issues: [
          {
            path: ['planOperationId'],
            rule: 'unknownPlanOperation',
            message: 'no such plan operation; plan_operation_list lists them',
          },
        ],
        where,
      })
    const doc = machinedDoc(stored, args.planId, ctx.services)
    // RE4: chamfers that are not cut have no toolpath, never the one of before
    if (isLeftOut(stored, args.planId, args.planOperationId, ctx.services))
      return Ok({
        toolpath: null,
        stale: false,
        pendingApply: planPendingApply(plan, ctx.apply?.pending() ?? []),
        overreach: null,
        rest: null,
      })
    // DF234 LZ4: a laser mark's moves are derived, never stale; null with an error finding
    const laser = loadPlan(doc, args.planId, where).map((p) =>
      laserMarks(p, ctx.services.region2d).get(args.planOperationId),
    )
    if (laser.isErr()) return laser
    const marked = laser.unwrap()
    if (marked !== undefined)
      return Ok({
        toolpath: marked.mark.mapOr<Toolpath | null>(null, (m) => m.toolpath),
        stale: marked.mark.isNone(),
        pendingApply: planPendingApply(plan, ctx.apply?.pending() ?? []),
        overreach: marked.mark.isNone() ? null : { xMin: 0, xMax: 0, yMin: 0, yMax: 0 },
        rest: null,
      })
    // inputs with error findings have no current toolpath: fall back to the last one
    const inputs = planOperationInputs(
      doc,
      args.planId,
      [args.planOperationId],
      ctx.services.region2d,
    )
    // DF630: a 2D-library trap is passed on, never read as "no current toolpath"
    if (inputs.isErr() && isRegion2dTrap(inputs.unwrapErr()))
      return Err(inputs.unwrapErr().withContext(where))
    const input = inputs.isOk() ? inputs.unwrap()[0] : undefined
    const current = input === undefined ? undefined : cache.unwrap().get(input.inputHash)
    const pendingApply = planPendingApply(plan, ctx.apply?.pending() ?? [])
    if (input !== undefined && current !== undefined) {
      const rest = inputRest(input, ctx.services.region2d)
      if (rest.isErr()) return Err(rest.unwrapErr().withContext(where))
      return Ok({
        toolpath: current,
        stale: false,
        pendingApply,
        overreach: inputOverreach(input, current),
        rest: rest.unwrap(),
      })
    }
    const last = cache.unwrap().last(args.planId, args.planOperationId)
    return Ok({
      toolpath: last?.toolpath ?? null,
      stale: true,
      pendingApply,
      overreach: null,
      rest: null,
    })
  },
})

/** What comes before an operation in its plan (hardening DF691). */
export interface ReadsBefore {
  /** Earlier plan operations (every setup) not marked as already cut. */
  readonly earlier: readonly string[]
  /** Those of them that cut anywhere in the operation's own region. */
  readonly meets: readonly string[]
  /** The served toolpath's links or passes were made from the truth (SM-13, SM-8). */
  readonly fromTruth: boolean
}

/**
 * What the served `toolpath` of `input` may have been made after (DF691); `meets` by the same test
 * as the trim's early-out (`removalTouches`).
 * Doc: docs/modes/run-operations.md#starting-past-an-unfinished-operation-hardening-df691
 */
export async function readsBefore(
  cache: ToolpathCache,
  workers: WorkerPort,
  input: PlanOperationInput,
  toolpath: Toolpath,
  ctl: WorkerControl,
  region2d: Region2dPort | undefined,
  upstream: PlanUpstream,
): AsyncAppResult<ReadsBefore> {
  const before = upstream.before(input.planOperationId)
  if (before.isErr()) return before
  const inputs = before.unwrap().inputs.filter((e) => e.cut !== true)
  const earlier = inputs.map((e) => e.planOperationId)
  if (inputs.length === 0) return Ok({ earlier, meets: [], fromTruth: false })
  const request = toGeneratorInputs(input, region2d)
  if (request.isErr()) return request
  const fromTruth = toolpath.trimmed !== undefined || seeds(input, request.unwrap())
  const reach =
    toolpathTool(input.tool, input.toolSnapshotId).diameter / 2 + AIR_MARGIN_OTHER.xy + 1
  const region = trimRegion(toolpath, reach, true)
  // nothing cut: the earlier operations may have left it nothing (a tile's: it has no part there)
  if (region === undefined)
    return Ok({ earlier, meets: input.tileClip === undefined ? earlier : [], fromTruth })
  const reaches = reachTest(input, region)
  const meets: string[] = []
  for (const e of inputs) {
    const tp = await ensureToolpath(cache, workers, e, ctl, region2d, upstream)
    if (tp.isErr()) return tp
    if (reaches({ input: e, toolpath: tp.unwrap().toolpath })) meets.push(e.planOperationId)
  }
  return Ok({ earlier, meets, fromTruth })
}

/** Whether `ensureToolpath` seeds the request from the truth (SM-8; not on a tilted setup). */
const seeds = (input: PlanOperationInput, request: GeneratorRequest): boolean =>
  readsTruth(request) && input.setup.tilt === undefined

/** What an input says of the cuts before it (`planOperationInputs`' claims). */
const claimsOf = (i: PlanOperationInput): string =>
  hashJson({
    material: i.material,
    materials: i.materials === undefined ? undefined : [...i.materials],
    planeFaced: i.planeFaced,
    restAfter: i.restAfter,
    instances: i.instances === undefined ? undefined : [...i.instances],
  })

/**
 * DF691: `input` as its plan would cut it without the operations `absent` (not known to be cut),
 * with the upstream to generate it by: the claims of `planOperationInputs`, the truths (SM-10h,
 * DF280), the seed (SM-8) and the trim (SM-13) all count the other operations only. Undefined when
 * the served toolpath counts on none of them; `truth`: it was made from the truth after one of them
 * (fast links, levels), not only from their claims (start height, rest). Whatever else ever takes something from the cuts
 * before an operation must go through its input or its upstream, so that this covers it.
 * Err `plan.check` (rule `earlierUnfinished`) for a bevel's finishing pass without its roughing:
 * it has no other way to be cut.
 */
export function withoutCutsOf(
  doc: ProjectDoc,
  input: PlanOperationInput,
  reads: ReadsBefore,
  absent: ReadonlySet<string>,
  region2d: Region2dPort | undefined,
): AppResult<{ input: PlanOperationInput; upstream: PlanUpstream; truth: boolean } | undefined> {
  const where = 'withoutCutsOf'
  if (absent.size === 0) return Ok(undefined)
  if (input.bevelRough?.role === 'finish' && absent.has(`${input.planOperationId}_rough`))
    return fail('plan.check', 'its roughing is not known to be finished: start at the roughing', {
      where,
      data: { planOperationId: input.planOperationId },
      issues: [
        {
          path: [input.planOperationId],
          rule: 'earlierUnfinished',
          message: 'its roughing is not known to be finished',
        },
      ],
    })
  return planOperationInputs(doc, input.planId, [input.planOperationId], region2d, absent).map(
    (got) => {
      const own = got[0]!
      // a tilted setup's start and a sloped floor's levels come from the truth itself
      const levels = input.setup.tilt !== undefined || mayReadSlopeTruth(input)
      const claims = levels || claimsOf(own) !== claimsOf(input)
      const truth = levels || (reads.fromTruth && reads.meets.some((id) => absent.has(id)))
      if (!claims && !truth) return undefined
      return {
        // the same claims: the cached generation, only trimmed by what is proven
        input: claims ? own : { ...own, generationHash: input.generationHash },
        upstream: planUpstream(doc, input.planId, region2d, absent),
        truth,
      }
    },
  )
}
