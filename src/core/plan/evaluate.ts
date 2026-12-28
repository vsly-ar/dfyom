/**
 * Evaluation of a plan: per plan operation its tool, preset, stickout, resolved strategy and
 * feeds, and every finding of `plan.warning.list`. Derived on every call, never stored.
 * Doc: docs/modes/plan-v0.1.md (Tool assignment and checks, Feeds and speeds, Pass strategies)
 */
import { flooredPlanOperation } from './passes/floor-tool'
import { neighbourSlotFindings } from './neighbour-findings'
import { faceNeighbourFindings } from './face-neighbours'
import { planeNeighbourFindings } from './plane-neighbours'
import { None, Option, Some } from '../../shared/result'
import { partIssueText } from '../design/issue-text'
import { chamferEdge } from '../design/geometry-input'
import { flatDepth, roughingOwnerId, type Operation } from '../design/operation'
import { cutFindings } from './cut'
import type { OperationKind } from '../design/part.dto'
import { SPOT_ANGLE, spotDepth } from '../design/spot'
import { edgeRunsOf } from './edge-runs'
import { helixPitchCap, machineLimits } from '../feeds-speeds/suggest'
import { ADAPTIVE_METAL_START_LOAD } from '../feeds-speeds/levels'
import { helixDescent } from '../toolpath/drilling'
import type { MaterialRow } from '../feeds-speeds/data'
import type { FlatWork } from '../feeds-speeds/flat-time'
import type { SlopeWork } from '../feeds-speeds/slope-time'
import { CuttingPreset, type Tool } from '../library/tool'
import { HOLDER_PRESET_NAMES, resolveHolder, type Holder } from '../library/holder'
import { Quantity } from '../quantity/quantity'
import {
  feedFindings,
  deepestHole,
  neededStickout,
  reachFinding,
  rigidityFindings,
  stockFindings,
  toolFindings,
  type PlanWarning,
} from './checks'
import {
  calculatorNoData,
  farAbove,
  FEED_FIELD_LABEL,
  pickPreset,
  resolvePassFeeds,
  type FeedsInput,
  type OperationFeeds,
  type Overrides,
  type PassFeeds,
  type ResolvedFeeds,
} from './feeds'
import { passShapes } from './passes/derive'
import { clearingTool, coverFindings, pocketCoverFindings } from './cover-findings'
import {
  coverStepover,
  coverStepoverIssue,
  isCoverPattern,
  type CoverPattern,
} from './passes/cover'
import { brushIssues } from './passes/brush'
import { decorIssues, resolveDecor } from './passes/decor'
import { decorPlanOperationId, roughPlanOperationId } from './passes/roughing'
import {
  chosenPair,
  slopeOffer,
  slopeOwn,
  type SlopeRival,
  slopeWork,
  type SlopeFinish,
} from './passes/slope-pair'
import { flatWork } from './passes/flat-pair'
import { skinFindings } from './passes/skin'
import type { DecorType } from './passes/model'
import { toolpathTool } from '../toolpath/inputs'
import { operationBase, operationCut, type EvaluatedOperation } from './operation-cut'
import { stickoutIssue } from './set-stickout'
import { cutCheckInput, machinedPlan, operationStickout, type PlanStickout } from './stickout'
import { orderFindings } from './order'
import { placementFindings, type ToolpathExtent } from './placement'
import { setupFindings } from './setups'
import { setupPosedSize } from './posed-size'
import type { SetupDTO } from './plan.dto'
import type { Machine } from '../library/machine'
import { clipShortfall, setupWindow } from '../toolpath/facing-clip'
import { bothAxesFinding, freesProfileInTile, isTileAid, tileReach, tilingFindings } from './tiling'
import { holdsOnSurface } from './workholding/items'
import { planFaceWaste } from './through'
import { zHeadroomFindings, zHeadroomUnknown, type ZHeadroomTool } from './z-headroom'
import { checkPartFits } from './validity'
import { shapeToolFindings } from './shape-checks'
import { overSlot, slotLimitOf, solidSlotOf } from './slot-chamfer'
import type { Region2dPort } from '../geometry/2d/port'
import { portMemo } from '../geometry/2d/traps'
import { laserFindings } from './laser-marks'
import { keepsDerived } from './kept-plan'
import { designOperations, setupOf, type LoadedPlan } from './plan'
import { bevelCutBefore } from './as-cut'
import { aidPlacementFindings, isLaserMark } from './aids'
import { setupWorkholding } from './workholding/setup'
import { FEED_FIELDS, type AppliedPresetDTO, type PlanOperationDTO } from './plan.dto'
import {
  bevelRoughables,
  bevelTerraces,
  cutPassOf,
  operationPasses,
  targetOf,
  type OperationSettings,
} from './passes/persisted'
import {
  defaultHelixPitch,
  materialBelow,
  METALS,
  peckedBore,
  strategyIssues,
  type ResolvedStrategy,
} from './strategy'

export type { EvaluatedOperation } from './operation-cut'

export interface OperationEvaluation {
  readonly planOperation: PlanOperationDTO
  readonly kind: OperationKind
  readonly ops: readonly Operation[]
  readonly tool: Option<Tool>
  /** The preset in use: None in auto mode. */
  readonly preset: Option<CuttingPreset>
  /** Auto mode requested: chosen, or the default because the tool has no preset. */
  readonly autoRequested: boolean
  /** The stickout the operation runs with (mm): the set one, else the recommended one (`plan/stickout.ts`). */
  readonly stickout: Option<number>
  /** How the stickout came about (set or recommended, the need, the tool's range). */
  readonly stickoutPlan: Option<PlanStickout>
  /**
   * Minimum stickout (mm, DF130): the deepest cut + the collet nut clearance (`neededStickout`);
   * None without a tool. Doc: docs/modes/plan-v0.1.md#minimum-stickout-hardening-df130
   */
  readonly stickoutNeeded: Option<number>
  readonly strategy: ResolvedStrategy
  readonly feeds: Option<ResolvedFeeds>
  /**
   * Each derived pass's feeds (PW3, `resolvePassFeeds`); empty without a tool.
   * Doc: docs/plans/proposal-plan-workbench.md#per-pass-feeds
   */
  readonly passFeeds: readonly PassFeeds[]
  /**
   * PW11: the cutting pass's feeds inputs (`resolveFeeds`'), for its values at another level
   * (`feedsLevels`, the level chart); None without a tool.
   */
  readonly feedsInput: Option<FeedsInput>
  readonly findings: readonly PlanWarning[]
  /** DF1159: a slope's other pair, to compare by generated time (`slope-suggestion.ts`). */
  readonly slopeRival?: SlopeRival
  /** DF1143: the feeds with the entered stepdown reset; absent without one (`slow-stepdown.ts`). */
  readonly resetFeeds?: OperationFeeds
  /**
   * PW14: a machining-view decorative operation's (`<op>_<type>`) pass type and resolved params;
   * absent on every other operation and without a tool.
   */
  readonly decor?: DecorSpec
}

/** PW14: what a decorative operation cuts (`OperationEvaluation.decor`). */
export interface DecorSpec {
  readonly type: DecorType
  readonly params: ReturnType<typeof resolveDecor>
}

/** DF280: a sloped floor's angle (degrees), undefined when flat. */
function slopeAngle(plan: LoadedPlan, op: Operation | undefined): number | undefined {
  const id = op?.kind === 'pocket' || op?.kind === 'facing' ? op.slope : undefined
  return id === undefined ? undefined : plan.part.planes?.find((p) => p.id === id)?.angle.canonical
}

/**
 * PW14: the material under the surface a decorative pass cuts (mm): a pocket's below its floor,
 * a facing's below its face; undefined for other kinds.
 */
function materialUnder(plan: LoadedPlan, op: Operation | undefined): number | undefined {
  if (op?.kind === 'facing') return plan.stock.thickness.canonical - flatDepth(op)
  if (op?.kind === 'pocket' && op.through !== true)
    return materialBelow(op.on, plan.part.operations, plan.stock, plan.part.planes) - flatDepth(op)
  if (op?.kind === 'surfaceFinish')
    return materialBelow(op.on, plan.part.operations, plan.stock, plan.part.planes)
  return undefined
}

/** Whether a finish stands on a pocket's floor: walls on every side of it. */
const onPocketFloor = (plan: LoadedPlan, op: Operation | undefined): boolean =>
  op?.kind === 'surfaceFinish' &&
  plan.part.operations.some((o) => o.kind === 'pocket' && o.id === op.on.split('.')[0])

/**
 * PW12: an applied cutting preset's copy as the pass's preset (its stored values: their speed and
 * feeds were adapted to the plan machine's limits when applied; one saved from the calculator,
 * provenance `recommended`, is also fitted to the power at resolution, `FeedsInput.presetAdapts`).
 * None when the copy lacks a speed, feed or plunge rate (a finishing preset's copy on a cutting
 * pass: an edited file).
 */
export function appliedPreset(p: AppliedPresetDTO): Option<CuttingPreset> {
  const v = overridesOf({ overrides: p.values })
  const { spindleSpeed, feedRate, plungeRate } = v
  if (spindleSpeed === undefined || feedRate === undefined || plungeRate === undefined) return None
  return CuttingPreset.create({
    name: p.name,
    materialClass: None,
    spindleSpeed,
    feedRate,
    plungeRate,
    stepdown: Option.nonNull(v.stepdown),
    stepover: Option.nonNull(v.stepover),
  }).ok()
}

/** The entered feeds values of an operation's settings (`settingsOf`) as quantities. */
export function overridesOf(settings: Pick<OperationSettings, 'overrides'>): Overrides {
  const out: Partial<Record<(typeof FEED_FIELDS)[number], Quantity>> = {}
  for (const f of FEED_FIELDS) {
    const dto = settings.overrides[f]
    if (dto === undefined) continue
    const q = Quantity.fromDTO(dto)
    if (q.isOk()) out[f] = q.unwrap()
  }
  return out
}

/**
 * DF601 (BR-F): `roughSlot` when chamfer `op`'s edge is a profile cut by a tool narrower than the
 * roughing end mill's Ø `d` (edge-chamfers.md § Roughing a wide bevel).
 */
function bevelSlotFinding(
  plan: LoadedPlan,
  op: Operation | undefined,
  d: number,
): Omit<PlanWarning, 'code' | 'severity' | 'planOperationId'> | undefined {
  if (op?.kind !== 'chamfer') return undefined
  const edge = plan.part.operations.find((o) => o.id === op.edgeOf)
  if (edge?.kind !== 'profile') return undefined
  const cut = plan.operations.find(
    (p) => p.designOperationIds.includes(edge.id) && !p.id.endsWith('_rough'),
  )
  const slot = cut?.tool === undefined ? undefined : plan.tools.get(cut.tool)?.diameter.canonical
  if (slot === undefined || d <= slot + 1e-9) return undefined
  return {
    field: 'tool',
    rule: 'roughSlot',
    message: `the roughing end mill (Ø ${+d.toFixed(4)} mm) is wider than the profile's slot (Ø ${+slot.toFixed(4)} mm): it plunges into the material across the slot`,
    params: { diameter: d, slotWidth: slot },
  }
}

/** OP1: the work a sloped pocket's pair is timed on (`slopeWork`), its slope finish's feeds read. */
function slopeWorkOf(
  plan: LoadedPlan,
  op: EvaluatedOperation,
  tool: Tool,
  strategy: ResolvedStrategy,
  settings: OperationSettings,
  data: readonly MaterialRow[] | undefined,
  reach: number,
): SlopeWork | undefined {
  const targets = designOperations(plan, op)
  if (targets.length === 0 || strategy.kind !== 'pocket') return undefined
  if (!targets.every((o) => o.kind === 'pocket' && o.slope !== undefined)) return undefined
  // a roughing of its own before it leaves levels of another number
  if (roughed(plan, op)) return undefined
  // the stored plan and its machining view must choose alike: the finish is read in the view
  const view = machinedPlan(plan)
  const id = op.tileOf ?? op.id
  const setup = setupOf(view, id)
  const place = view.operations.findIndex((o) => o.id === id)
  const finish =
    settings.slopeLeave === undefined
      ? undefined
      : view.operations.find((o) => o.id === decorPlanOperationId(id, 'slope'))
  const at = {
    allowance: settings.wallsOff === true ? 0 : strategy.finishAllowance,
    reach,
    tilted: setup.plane !== undefined || setup.tile !== undefined,
    cutBefore: view.operations
      .slice(0, Math.max(0, place))
      .flatMap((o) => (o.laser === undefined ? designOperations(view, o) : [])),
    ...(settings.slopeLeave === undefined ? {} : { leave: settings.slopeLeave }),
    ...(finish === undefined ? {} : slopeFinishOf(view, finish, data)),
  }
  // DF1194: a clone group cuts its source and its (mirrored) copies with one pair: only where each
  // is timed, by the longest slope of them
  const works = targets.map((o) => slopeWork(plan, o, tool, at))
  return works.reduce((a, b) =>
    a === undefined || b === undefined ? undefined : b.run > a.run + 1e-6 ? b : a,
  )
}

/** DF1178: a facing over a whole face, a band or a rectangle: every row in one piece. */
const plainFace = (o: Operation): boolean =>
  o.kind === 'facing' &&
  (o.region === undefined || o.region.kind === 'band' || o.region.shape.kind === 'rectangle')

/** Whether a roughing pass of its own runs before the operation's clearing. */
function roughed(plan: LoadedPlan, op: EvaluatedOperation): boolean {
  const rough = roughPlanOperationId(op.tileOf ?? op.id)
  return machinedPlan(plan).operations.some((o) => o.id === rough)
}

/** The slope finish's tool, params and feeds; nothing while one of them is missing. */
function slopeFinishOf(
  view: LoadedPlan,
  op: PlanOperationDTO,
  data: readonly MaterialRow[] | undefined,
): { readonly finish?: SlopeFinish } {
  const e = evaluateOperation(view, op, undefined, data)
  if (e.decor === undefined || e.tool.isNone() || e.feeds.isNone()) return {}
  const { feedRate, plungeRate } = e.feeds.unwrap().fields
  if (feedRate.isNone() || plungeRate.isNone()) return {}
  return {
    finish: {
      tool: e.tool.unwrap(),
      toolId: op.tool ?? '',
      params: e.decor.params,
      feedRate: feedRate.unwrap().value,
      plungeRate: plungeRate.unwrap().value,
    },
  }
}

/**
 * OP1: the feeds with the pair a sloped pocket takes in auto mode (entered values stay, the
 * calculator rates the pair again and may only lower it), or under a proven preset its own pair and
 * the faster one it offers. `rival`: the pair to generate beside it (DF1159).
 * Doc: docs/plans/proposal-optimal-paths.md#depth-and-width-by-time-op1
 */
function pairedFeeds(
  own: FeedsInput,
  work: SlopeWork | FlatWork | undefined,
  settings: OperationSettings,
  shapes: Parameters<typeof resolvePassFeeds>[1],
  data: readonly MaterialRow[] | undefined,
): {
  readonly feedsInput: FeedsInput
  readonly resolved: ReturnType<typeof resolvePassFeeds>
  readonly rival?: SlopeRival | undefined
} {
  const resolved = resolvePassFeeds(own, shapes, data)
  const today = { feedsInput: own, resolved }
  if (work === undefined) return today
  const D = own.tool.diameter.canonical
  const free = {
    stepdown: own.overrides.stepdown === undefined,
    stepover: own.overrides.stepover === undefined,
  }
  if (resolved.feeds.auto !== 'on') {
    if (settings.preset?.provenance !== 'proven' || !free.stepdown || !free.stepover) return today
    return { ...today, rival: slopeOffer(work, resolved.feeds, D) }
  }
  if (!free.stepdown && !free.stepover) return today
  const found = chosenPair(work, resolved.feeds, D, free)
  if (found === undefined) return today
  const { pair, own: before } = found
  const feedsInput: FeedsInput = {
    ...own,
    slopePair: {
      // a flat pocket takes the deepest the calculator rates at the stepover (no finish to count)
      ...(work.kind === 'flat' ? { flat: true as const } : {}),
      ...(free.stepdown && work.kind !== 'flat' ? { stepdown: pair.stepdown } : {}),
      ...(free.stepover ? { stepover: pair.stepover } : {}),
      ...(pair.stepUp === undefined ? {} : { stepUp: pair.stepUp }),
      seconds: pair.seconds,
      before: before.seconds,
    },
  }
  const chosen = resolvePassFeeds(feedsInput, shapes, data)
  // a pair that brings a finding the calculator's own does not have is not taken
  const codes = new Set(resolved.feeds.warnings.map((w) => w.code))
  return chosen.feeds.warnings.every((w) => codes.has(w.code))
    ? { feedsInput, resolved: chosen, rival: slopeOwn(resolved.feeds, free) }
    : today
}

/**
 * DF1123: `bevelNoRough` when a bevel wider than the V-bit's cutting edge has no roughing: the V-bit
 * then cuts it all, in levels (of a bevel already cut narrower, the strip still to cut counts).
 * `canRough`: a rough pass can be added (`bevelRoughables`); a stock face's
 * edges and a circle cut out along its line take none. A rough pass that waits for a tool has its own finding.
 * Doc: docs/modes/edge-chamfers.md#a-wide-bevel-without-a-roughing-df1123
 */
function bevelUnroughed(
  plan: LoadedPlan,
  op: EvaluatedOperation,
  ops: readonly Operation[],
  settings: OperationSettings,
  tool: Tool,
): Omit<PlanWarning, 'code' | 'severity' | 'planOperationId'> | undefined {
  if (settings.bevelRough !== undefined || tool.type !== 'chamferMill') return undefined
  const edge = (tool.diameter.canonical - tool.tipDiameterMm) / 2
  const wide = ops.filter((o) => {
    if (o.kind !== 'chamfer' || o.radius !== undefined || o.stepdown.isSome()) return false
    // a groove's one-sided chamfer is cut in one ring or refused
    const e = plan.part.operations.find((x) => x.id === o.edgeOf)
    if (e?.kind === 'line' || (e?.kind === 'profile' && e.side === 'on')) return false
    const d = plan.dto.design.part.operations.find((x) => x.id === o.id)
    const before = d?.kind === 'chamfer' ? bevelCutBefore(plan.dto.design.part, d) : 0
    return o.width.canonical - before > edge + 1e-9
  })
  if (wide.length === 0) return undefined
  const waits = plan.dto.setups.some((s) =>
    s.passes.some((p) => p.type === 'rough' && p.enabled && targetOf(p, op.id) !== undefined),
  )
  if (waits) return undefined
  const roughable = new Set(bevelRoughables(plan.dto, op).map((d) => d.id))
  const canRough = wide.some((o) => roughable.has(o.id))
  const width = Math.max(...wide.map((o) => (o.kind === 'chamfer' ? o.width.canonical : 0)))
  return {
    field: 'passes',
    rule: 'bevelNoRough',
    message:
      `the bevel (${+width.toFixed(4)} mm wide) is wider than the V-bit's cutting edge ` +
      `(${+edge.toFixed(4)} mm) and has no roughing, so the V-bit cuts all of it in levels: ` +
      (canRough
        ? 'add a roughing pass with a flat end mill'
        : 'this edge takes no roughing pass; a wider V-bit cuts it in fewer levels'),
    params: { width, cuttingEdge: edge, canRough: canRough ? 1 : 0 },
  }
}

/**
 * Evaluates one plan operation with `tool` (its own, or a candidate for `plan.tool.suggest`).
 * With the 2D port the tool checks of general shapes run too (`shapeToolFindings`); `wallsPort`
 * alone reads the walls around chamfers of parts with such shapes (DF679), without those checks.
 */
export function evaluateOperation(
  plan: LoadedPlan,
  op: EvaluatedOperation,
  candidate?: Tool,
  data?: readonly MaterialRow[],
  port?: Region2dPort,
  wallsPort: Region2dPort | undefined = port,
): OperationEvaluation {
  const compute = () => evaluated(plan, op, candidate, data, port, wallsPort)
  // DF1212: one evaluation per committed plan, whichever query asks (kept-plan.ts)
  if (candidate !== undefined || data !== undefined || !keepsDerived(plan, op)) return compute()
  return evaluations(
    plan,
    wallsPort ?? port,
    compute,
    // DF1168: a round chamfer's entry follows its real edges, known once the part is evaluated
    `${op.id}|${port !== undefined}|${wallsPort !== undefined}|${edgeRunsOf(plan.dto) !== undefined}`,
  )
}

const evaluations = portMemo<LoadedPlan, OperationEvaluation>()

function evaluated(
  plan: LoadedPlan,
  op: EvaluatedOperation,
  candidate: Tool | undefined,
  data: readonly MaterialRow[] | undefined,
  port: Region2dPort | undefined,
  wallsPort: Region2dPort | undefined,
): OperationEvaluation {
  const base = operationBase(plan, op)
  const { settings, stored, aid, setup, ops, kind } = base
  const tool: Option<Tool> =
    candidate !== undefined
      ? Some(candidate)
      : op.tool === undefined
        ? None
        : Option.nonNull(plan.tools.get(op.tool))
  const materialClass = plan.stock.material.class
  const machine = plan.machine.map(machineLimits)
  const chosen = candidate === undefined ? settings.presetName : undefined
  // PW12: an applied cutting preset (its copy in the pass) is the preset; a candidate tool (plan.tool.suggest) has its own
  const applied: Option<CuttingPreset> =
    candidate === undefined && settings.preset !== undefined ? appliedPreset(settings.preset) : None
  const named = applied.isSome()
    ? applied
    : tool.andThen((t) => pickPreset(t, materialClass, chosen))
  // Auto mode: chosen, or the default without a preset; on only with calculator data.
  const autoRequested =
    settings.auto === true || (chosen === undefined && applied.isNone() && named.isNone())
  const autoOn =
    autoRequested &&
    tool.mapOr(false, (t) =>
      calculatorNoData({ kind, tool: t, materialClass, machine }, data).isNone(),
    )
  const preset: Option<CuttingPreset> = autoOn ? None : named
  // DF166 R2: auto mode on a metal row caps the default helix pitch; TP1: a bore that is pecked
  // has its peck capped with a preset too (its stepdown is for a cut that clears its chips)
  const pitchCap: Option<number> =
    kind === 'drilling'
      ? tool
          .filter((t) => t.type !== 'chamferMill' && (autoOn || peckedBore(ops, t)))
          .andThen((t) => helixPitchCap({ tool: t, materialClass, machine }, data))
      : None
  const cut = operationCut(plan, op, base, tool, wallsPort, { preset, helixPitchCap: pitchCap })
  const { sctx, markDepth } = cut
  let strategy = cut.strategy
  const findings: PlanWarning[] = []
  const push = (
    f: Omit<PlanWarning, 'code' | 'severity' | 'planOperationId'>,
    code: PlanWarning['code'] = 'plan.check',
    severity: PlanWarning['severity'] = 'error',
  ) => findings.push({ ...f, code, severity, planOperationId: op.id })
  // PW4: an operation is cut by the passes that target it; until passes are the unit of machining
  // (PW7) it keeps its cutting pass, so one without (an edited file) is an error
  if (op.settings === undefined) {
    const cut = cutPassOf(plan.dto, op)
    if (cut === undefined || !cut.enabled)
      push({
        field: 'passes',
        rule: 'untargeted',
        message: 'no pass cuts this operation',
        params: {},
      })
  }
  if (setup !== undefined)
    for (const f of aidPlacementFindings(plan, setup, op, port))
      // a tile's overlap aid on the part is tiling's `markOnPart` (or on an island, TG #246)
      if (f.rule !== 'inPart' || setup.tile === undefined || !isTileAid(op))
        findings.push({ ...f, planOperationId: op.id })
  // DF234 LZ4: the laser draws it without a tool; its checks are `laserFindings`
  const laser = isLaserMark(op)
  if (tool.isNone() || laser) {
    if (!laser) push({ field: 'tool', rule: 'noTool', message: 'no tool assigned', params: {} })
    return {
      planOperation: op,
      kind,
      ops,
      tool,
      preset,
      autoRequested,
      stickout: None,
      stickoutPlan: None,
      stickoutNeeded: None,
      strategy,
      feeds: None,
      passFeeds: [],
      feedsInput: None,
      findings,
    }
  }
  const t = tool.unwrap()
  if (candidate === undefined && settings.presetName !== undefined && preset.isNone())
    push({
      field: 'presetName',
      rule: 'unknownPreset',
      message: `the tool has no preset "${settings.presetName}"`,
      params: { presetName: settings.presetName },
    })
  // PW14: a decorative operation's params, tool rules and depth (passes/decor.ts)
  const decor: DecorSpec | undefined =
    settings.decor === undefined
      ? undefined
      : {
          type: settings.decor.type,
          params: resolveDecor(
            settings.decor.type,
            settings.decor.params,
            toolpathTool(t, op.tool ?? ''),
            op.id,
          ),
        }
  // DF280: a sloped floor without a slope pass keeps the clearing's steps (said once: on the
  // clearing, not on its roughing operation, slice 3); DF1635: a pass without a tool is none, and
  // `slopeStepsTools` (passes/slope.ts) says so and names the tool
  if (
    decor === undefined &&
    settings.slopeLeave === undefined &&
    !(ops[0]?.kind === 'pocket' && ops[0].roughing === true) &&
    slopeAngle(plan, ops[0]) !== undefined
  )
    push(
      {
        field: 'passes',
        rule: 'slopeSteps',
        message: 'the slope keeps the clearing’s steps: add a slope pass',
        params: { angle: slopeAngle(plan, ops[0])! },
      },
      'plan.check',
      'warning',
    )
  const unroughed = bevelUnroughed(plan, op, ops, settings, t)
  if (unroughed !== undefined)
    push(unroughed, 'plan.check', unroughed.params['canRough'] === 1 ? 'warning' : 'info')
  if (decor !== undefined)
    for (const { severity, ...f } of decorIssues(
      decor.type,
      decor.params,
      toolpathTool(t, op.tool ?? ''),
      materialUnder(plan, ops[0]),
      slopeAngle(plan, ops[0]),
    ))
      push(f, 'plan.check', severity)
  if (decor?.type === 'brush' && t.type === 'brush')
    for (const { severity, ...f } of brushIssues(decor.params, t, {
      // between a pocket's walls the brush never leaves the floor
      below: onPocketFloor(plan, ops[0]) ? undefined : materialUnder(plan, ops[0]),
      materialClass,
      spindleSpeed: overridesOf(settings).spindleSpeed?.canonical ?? 0,
    }))
      push(f, 'plan.check', severity)
  for (const issue of strategyIssues(kind, stored, strategy, sctx))
    push({
      field: issue.path.join('.'),
      rule: issue.rule,
      message: issue.message,
      params: {},
    })
  // DF945: one stickout per tool copy over the whole plan; a candidate's for this operation alone
  const planned = operationStickout(plan, op, t, wallsPort, candidate !== undefined)
  const { stickout, reach } = planned
  const holes = ops.flatMap((o) => (o.kind === 'drilling' ? [o.diameter.canonical] : []))
  // PW3: feeds per pass, from the passes the plan operation derives (plan/passes/derive.ts);
  // DF861: a roughing pocket or profile cuts no finishing ring or pass (roughing.md § Toolpath:
  // it leaves its wall margin), so its walls pass is off: no DF74 finishing feed, no rubbing
  // check of a cut it does not make (this replaces PW7's walls feed at the margin)
  const first = ops[0]
  const roughing =
    (first?.kind === 'pocket' || first?.kind === 'profile') && first.roughing === true
  const shapes = passShapes({
    planOperationId: op.id,
    operations: ops,
    strategy,
    ...(aid === undefined ? {} : { aid: { kind: aid.kind === 'witnessMark' ? 'mark' : 'hole' } }),
    toolSnapshotId: op.tool ?? '',
    ...(decor === undefined ? {} : { decor }),
  }).map((p) => (roughing && p.type === 'walls' ? { ...p, enabled: false } : p))
  // PW11: the cutting pass's level, else the machine's default, else normal
  const machineLevel = plan.machine.andThen((m) => m.feedsLevel)
  // AC1/AC3: an adaptive clearing pass (a pocket's clear or roughing operation; AC7: a profile's)
  const adaptive =
    (strategy.kind === 'pocket' || strategy.kind === 'profile') && strategy.clearing === 'adaptive'
  const level =
    settings.load !== undefined
      ? { load: settings.load }
      : (settings.level ?? (machineLevel.isSome() ? machineLevel.unwrap() : undefined))
  // DF1338: a one-sided chamfer in its groove's solid material
  const slot =
    strategy.kind === 'chamfer' && settings.bevelRough === undefined && aid === undefined
      ? solidSlotOf(
          plan,
          op,
          ops,
          t,
          sctx.recesses,
          {
            machine,
            materialClass,
            ...(typeof level === 'string' ? { level } : level),
          },
          strategy.cutDepth,
          data,
        )
      : undefined
  const slotLimit = slotLimitOf(
    slot,
    settings.overrides.stepdown === undefined
      ? undefined
      : overridesOf(settings).stepdown?.canonical,
  )
  if (strategy.kind === 'chamfer' && slotLimit !== undefined)
    strategy = { ...strategy, slot: slotLimit }
  const ownInput: FeedsInput = {
    kind,
    ...(slot === undefined || slotLimit === undefined ? {} : { slotStepdown: slot.stepdown }),
    tool: t,
    preset,
    overrides: overridesOf(settings),
    materialClass,
    machine,
    auto: autoRequested,
    locked: settings.locked ?? [],
    stickout,
    reach,
    // PW12 follow-up: a preset saved from the calculator is fitted to the machine as the
    // calculator's own values are (docs/architecture/feeds-speeds.md, DF139)
    ...(applied.isSome() && settings.preset?.provenance === 'recommended'
      ? { presetAdapts: true }
      : {}),
    // DF882: a built-in's ratios are no data: fitted to the data and the stickout as well
    ...(applied.isSome() && settings.preset?.source === 'builtin' ? { presetFits: true } : {}),
    ...(kind === 'facing' && ops[0]?.kind === 'facing' ? { facingDepth: flatDepth(ops[0]) } : {}),
    units: plan.units,
    // AC3: the pass's load replaces its level; an adaptive pass in a metal without its own level,
    // load or applied preset starts at 50 % (docs/plans/proposal-adaptive-clearing.md#load-slider-acq1)
    ...(settings.load !== undefined
      ? { load: settings.load, levelSource: 'pass' as const }
      : settings.level !== undefined
        ? { level: settings.level, levelSource: 'pass' as const }
        : adaptive && METALS.has(materialClass) && settings.preset === undefined
          ? {
              load: ADAPTIVE_METAL_START_LOAD,
              levelSource: 'adaptiveStart' as const,
              // DF1070: its slot values at the level an offset pocket would run at
              ...(machineLevel.isSome() ? { offsetLevel: machineLevel.unwrap() } : {}),
            }
          : machineLevel.isSome()
            ? { level: machineLevel.unwrap(), levelSource: 'machine' as const }
            : {}),
    ...(adaptive ? { clearing: 'adaptive' as const } : {}),
    // DF1178: rows bounded by the stepover, all in climb
    ...(strategy.kind === 'facing' &&
    strategy.pattern === 'oneWay' &&
    strategy.direction === 'climb' &&
    ops.every(plainFace)
      ? {
          boundedRows:
            METALS.has(materialClass) && settings.load === undefined && settings.level === undefined
              ? { load: ADAPTIVE_METAL_START_LOAD }
              : {},
        }
      : {}),
    ...(settings.finishPresets === undefined
      ? {}
      : {
          finishPresets: {
            ...(settings.finishPresets.walls === undefined
              ? {}
              : { walls: overridesOf({ overrides: settings.finishPresets.walls }) }),
            ...(settings.finishPresets.floor === undefined
              ? {}
              : { floor: overridesOf({ overrides: settings.finishPresets.floor }) }),
          },
        }),
    ...(settings.finishFeeds === undefined
      ? {}
      : {
          finishOverrides: {
            ...(settings.finishFeeds.walls === undefined
              ? {}
              : { walls: overridesOf({ overrides: settings.finishFeeds.walls }) }),
            ...(settings.finishFeeds.floor === undefined
              ? {}
              : { floor: overridesOf({ overrides: settings.finishFeeds.floor }) }),
          },
        }),
    // DF166 R2: F6/F7 at the pitch the helix descends (the ramp angle may hold it below), at
    // the largest hole (the most per turn)
    ...(strategy.kind === 'drilling'
      ? {
          helixPitch:
            holes.length === 0
              ? strategy.helixPitch
              : helixDescent(
                  Math.max(...holes),
                  t.diameter.canonical,
                  strategy.helixPitch,
                  strategy.rampAngle,
                ),
        }
      : {}),
    // DF166 R1: the helix circles' inside-arc feed (F13) at the smallest hole
    ...(strategy.kind === 'drilling' && holes.length > 0 && t.type !== 'chamferMill'
      ? { boreDiameter: Math.min(...holes) }
      : {}),
    // DF1539: a drill's values are for the deepest hole
    ...(strategy.kind === 'drilling' && holes.length > 0 && t.type === 'drill'
      ? { holeDepth: deepestHole(cutCheckInput(plan, base, cut, t, port)) }
      : {}),
    // DF1294: F10 at a spot's tip, as deep as the widest one
    ...(strategy.kind === 'drilling' && holes.length > 0 && t.type === 'chamferMill'
      ? {
          chamferDepth: Math.max(
            0,
            spotDepth(
              Math.max(...holes),
              t.angle.mapOr(SPOT_ANGLE, (q) => q.canonical),
              t.tipDiameterMm,
            ),
          ),
        }
      : {}),
    // F10 at the deepest point of the cut (plan-v0.4.md P-D)
    ...(strategy.kind === 'chamfer' || strategy.kind === 'line'
      ? { chamferDepth: strategy.cutDepth }
      : {}),
    // DF880: a decorative pass's V-bit or tapered ball at its max depth (a slope pass: its full
    // cone, `coneEngagement` in feeds.ts)
    ...(decor !== undefined && decor.type !== 'brush' && decor.params.depthMax > 0
      ? { chamferDepth: decor.params.depthMax }
      : {}),
    ...(decor?.type === 'slope' ? { chamferPassDepth: decor.params.stockAxial } : {}),
    // DF886: a contour's tip offset (the cone in contact from it up)
    ...(strategy.kind === 'chamfer' &&
    strategy.tipOffsetUsed !== undefined &&
    (strategy.tipOffsetUsed > 0 || strategy.tipOffsetLimit !== undefined)
      ? {
          chamferOffset: {
            offset: strategy.tipOffsetUsed,
            ...(strategy.tipOffsetLimit === undefined ? {} : { limit: strategy.tipOffsetLimit }),
          },
        }
      : {}),
    // DF959: a bevel roughing's stepdown and stepover, entered or its terraces' own
    ...(settings.bevelRough?.role === 'rough'
      ? {
          terraces: bevelTerraces(
            t.diameter.canonical,
            ops.some((o) => o.kind === 'chamfer' && o.radius !== undefined),
          ),
        }
      : {}),
    // DF157: a chamfer in levels meets one level per pass (F6's ap)
    ...(strategy.kind === 'chamfer' && strategy.passDepth < strategy.cutDepth
      ? { chamferPassDepth: strategy.passDepth }
      : {}),
    // DF141: a plunged chamfer cuts at the plunge rate, the annulus between its edge Ø and the
    // cone (F12); the smallest edge of the group (a witness mark: solid, 0)
    ...(strategy.kind === 'chamfer' && strategy.entry === 'plunge' && t.type === 'chamferMill'
      ? {
          chamferPlunge: {
            edgeDiameter:
              aid?.kind === 'witnessMark'
                ? 0
                : ops.reduce(
                    (m, o) =>
                      Math.min(
                        m,
                        o.kind === 'chamfer'
                          ? (chamferEdge(plan.part.operations, o.edgeOf)?.diameter ?? 0)
                          : 0,
                      ),
                    ops.length > 0 ? Infinity : 0,
                  ),
          },
        }
      : {}),
  }
  // OP1 (DF1150): a sloped pocket's pair by time, its slope finish counted
  // OP5 (DF1177): a flat pocket's
  const work =
    adaptive && candidate === undefined && settings.overrides.feedRate === undefined
      ? (slopeWorkOf(plan, op, t, strategy, settings, data, reach) ??
        (roughed(plan, op) ? undefined : flatWork(plan, ops, t, strategy)))
      : undefined
  const paired = pairedFeeds(ownInput, work, settings, shapes, data)
  const { feedsInput } = paired
  const { stepdown: entered, ...unentered } = ownInput.overrides
  const reset =
    entered === undefined || candidate !== undefined
      ? undefined
      : pairedFeeds(
          {
            ...ownInput,
            overrides: unentered,
            locked: (ownInput.locked ?? []).filter((x) => x !== 'stepdown'),
          },
          work,
          settings,
          shapes,
          data,
        ).resolved
  const { feeds, passes: passFeeds } = paired.resolved
  for (const field of feeds.applicable)
    if (feeds.fields[field].isNone())
      push({
        field,
        rule: 'unresolved',
        message: `${FEED_FIELD_LABEL[field].toLowerCase()} has no entered, preset or calculator value`,
        params: {},
      })
  // FP1: a floor pass with a tool of its own (docs/modes/covering-finish.md#a-tool-of-its-own)
  const face = ops[0]
  const ownFloor = flooredPlanOperation(op.id) !== undefined
  if (
    ownFloor &&
    strategy.kind === 'facing' &&
    face?.kind === 'facing' &&
    !isCoverPattern(strategy.floorPattern) &&
    (strategy.floorAllowance ?? 0) >= face.depth.canonical - 1e-9
  )
    push({
      field: 'passes.floor.floorAllowance',
      rule: 'floorLeave',
      message: 'a floor pass with its own tool must leave the clearing something to cut',
      params: { max: face.depth.canonical },
    })
  if (
    !ownFloor &&
    operationPasses(plan.dto, op).some(
      (p) => p.type === 'floor' && p.enabled && p.tool !== undefined,
    )
  )
    push({
      field: 'passes.floor.tool',
      rule: 'floorTool',
      message: "this floor is cut with the operation's tool: set Floor tool to Operation’s tool",
      params: {},
    })
  // FP1: a covering floor pattern on the tool, and open all around the face
  const floorPattern =
    strategy.kind === 'facing' || strategy.kind === 'pocket' ? strategy.floorPattern : undefined
  const covers = isCoverPattern(floorPattern)
  if (covers || (ownFloor && t.type === 'bullNoseEndMill')) {
    const cutter = toolpathTool(t, op.tool ?? '')
    const stepover = passFeeds
      .find((p) => p.pass === 'floor')
      ?.fields.stepover.map((v) => v.value)
      .unwrapOr(coverStepover(cutter))
    const on = setupOf(plan, op.id)
    const wide = coverStepoverIssue(stepover ?? coverStepover(cutter), cutter)
    if (wide !== undefined) push({ ...wide, field: `passes.floor.${wide.field}` })
    else if (covers && wallsPort !== undefined && on !== undefined && ops[0] !== undefined) {
      const span = {
        tool: cutter,
        clearing: ownFloor ? clearingTool(plan, op) : undefined,
        pattern: floorPattern as CoverPattern,
        stepover: stepover ?? coverStepover(cutter),
      }
      for (const f of strategy.kind === 'pocket'
        ? pocketCoverFindings(plan, on, ops[0].id, strategy, span, wallsPort)
        : coverFindings(plan, on, ops[0].id, span, wallsPort))
        push(f, 'plan.check', f.severity)
    }
  }
  const stepdown = feeds.fields.stepdown.map((v) => v.value)
  if (slot !== undefined && slotLimit !== undefined && 'stepdown' in slotLimit) {
    const load = overSlot(slot, slotLimit.stepdown)
    if (load !== undefined)
      push(
        {
          field: 'stepdown',
          rule: 'slotLoad',
          message: `the V-bit cuts the groove from solid: a pass removes ${+load.toFixed(2)} mm², the material and machine allow ${+slot.area.toFixed(2)} mm² (a stepdown of ${+slot.stepdown.toFixed(2)} mm at first, then less)`,
          params: { load, limit: slot.area, stepdown: slot.stepdown },
        },
        'plan.check',
        'warning',
      )
  }
  const checkInput = { ...cutCheckInput(plan, base, cut, t, port), stickout }
  // SM-9: with the holder's sizes known, a cut past the reach is the stock's to decide (the nut may
  // dip into a cavity wide enough for it): `holderStock` once the toolpath exists, and the export
  // always; a candidate tool (`plan.tool.suggest`) keeps the plane rule
  const truthDecides = candidate === undefined && resolveHolder(t, plan.machine).isSome()
  for (const f of toolFindings({
    ...checkInput,
    reach,
    ...(stepdown.isSome() ? { stepdown: stepdown.unwrap() } : {}),
    ownFloor,
  }))
    // PW14: a decorative operation is not its pocket's clearing: only its reach applies
    if (decor !== undefined && f.field !== 'stickout') continue
    else if (truthDecides && f.field === 'stickout' && f.rule === 'reach') continue
    else push(f, 'plan.check', f.severity)
  // DF945: a stored stickout the holder no longer allows (its collet depth or the tool changed)
  if (planned.source === 'set') {
    const issue = stickoutIssue(stickout, t, plan.machine, ['stickout'])
    if (issue?.rule === 'stickoutStop')
      push(
        {
          field: 'stickout',
          rule: issue.rule,
          message: `the stickout set, ${Math.round(stickout * 100) / 100} mm, can't be reached: ${issue.message}`,
          params: { stickout, stop: planned.range.stop.unwrapOr(0) },
        },
        'plan.check',
        'error',
      )
  }
  // DF601 (BR-F): a profile's slot is the air beside its edge; a roughing end mill wider than the
  // profile's tool plunges partly into the material across the slot (an outside profile's offcut)
  if (settings.bevelRough?.role === 'rough') {
    const slot = bevelSlotFinding(plan, ops[0], t.diameter.canonical)
    if (slot !== undefined) push(slot, 'plan.check', 'warning')
  }
  if (aid?.kind === 'witnessMark')
    for (const f of markToolFindings(t, reach, markDepth)) push(f, f.code, 'error')
  // DF75: warnings, never disqualifying (plan-v0.1.md § Reach and rigidity warnings)
  for (const f of rigidityFindings(checkInput)) push(f, 'plan.check', 'warning')
  if (port !== undefined && decor === undefined)
    for (const { severity, ...f } of shapeToolFindings(
      {
        ops,
        part: plan.part,
        stock: plan.stock,
        waste: (d) => planFaceWaste(plan, d, port),
        tool: t,
        strategy,
        helixSet: stored.helixDiameter !== undefined,
      },
      port,
    ))
      push(f, 'plan.check', severity)
  plan.machine.map((m) => feedFindings(feeds, m).forEach((f) => push(f, 'plan.machine', 'warning')))
  // DF132 Q183: a shank the collet cannot take (a sleeve or a wrong value is possible); H6: the
  // tool's own holder, else the machine's
  resolveHolder(t, plan.machine).map((h) => {
    const f = shankFinding(t, h)
    if (f !== undefined) push(f, 'plan.holder.shankTooLarge', 'warning')
  })
  // SF4: an entered helix pitch (or a pecked bore's peck) against the one it replaces
  const pitch =
    strategy.kind === 'drilling' && strategy.cycle === 'helix' && t.type !== 'drill'
      ? farAbove('helixPitch', strategy.helixPitch, defaultHelixPitch(sctx, t.diameter.canonical))
      : undefined
  if (pitch !== undefined)
    findings.push({
      ...pitch,
      planOperationId: op.id,
      field: 'strategy.helixPitch',
      rule: pitch.code,
    })
  for (const w of feeds.warnings) {
    findings.push({
      code: w.code,
      severity: w.severity,
      message: w.message,
      planOperationId: op.id,
      ...(w.field === undefined ? {} : { field: w.field }),
      rule: w.rule ?? w.code,
      params: w.params,
    })
  }
  return {
    planOperation: op,
    kind,
    ops,
    tool,
    preset,
    autoRequested,
    stickout: Some(stickout),
    stickoutPlan: Some(planned),
    stickoutNeeded: Some(neededStickout(checkInput)),
    strategy,
    feeds: Some(feeds),
    passFeeds,
    feedsInput: Some(feedsInput),
    findings,
    ...(paired.rival === undefined ? {} : { slopeRival: paired.rival }),
    ...(reset === undefined ? {} : { resetFeeds: reset }),
    ...(decor === undefined ? {} : { decor }),
  }
}

/**
 * `plan.holder.shankTooLarge` (DF132 Q183): the tool's shank (its cutting Ø without a shank Ø)
 * over the holder's `maxShank`; none without a `maxShank`.
 * Doc: docs/modes/tool-holder.md#findings
 */
function shankFinding(
  tool: Tool,
  holder: Holder,
): Omit<PlanWarning, 'code' | 'severity' | 'planOperationId'> | undefined {
  if (holder.maxShank.isNone()) return undefined
  const max = holder.maxShank.unwrap().canonical
  const shank = tool.shankDiameter.mapOr(tool.diameter.canonical, (q) => q.canonical)
  if (shank <= max + 1e-6) return undefined
  const r2 = (v: number) => Math.round(v * 100) / 100
  const name = holder.preset.mapOr('the collet', (p) => `the ${HOLDER_PRESET_NAMES[p]} collet`)
  return {
    field: 'tool',
    rule: 'shankTooLarge',
    message: `the tool's shank (Ø${r2(shank)} mm${tool.shankDiameter.isNone() ? ', its cutting Ø: no shank Ø entered' : ''}) is larger than ${name} takes (up to Ø${r2(max)} mm): use a tool that fits, a larger collet, or check the shank Ø in the library`,
    params: { shank, maxShank: max },
  }
}

/**
 * The V-bit checks of a witness mark (S14): a pointed chamfer mill (`plan.aid`, rule
 * `pointedVBit`), its depth within the flute length and the reach.
 */
function markToolFindings(
  tool: Tool,
  reach: number,
  depth: number | undefined,
): (Omit<PlanWarning, 'severity' | 'planOperationId'> & { code: PlanWarning['code'] })[] {
  const tip = tool.tipDiameter.mapOr(0, (q) => q.canonical)
  if (tool.type !== 'chamferMill' || tip > 1e-9 || depth === undefined)
    return [
      {
        code: 'plan.aid',
        field: 'tool',
        rule: 'pointedVBit',
        message: 'a witness mark needs a pointed V-bit (a chamfer mill without a flat tip)',
        params: { toolType: tool.type },
      },
    ]
  const out: (Omit<PlanWarning, 'severity' | 'planOperationId'> & { code: PlanWarning['code'] })[] =
    []
  const flute = tool.fluteLength.canonical
  if (depth > flute + 1e-9)
    out.push({
      code: 'plan.check',
      field: 'tool',
      rule: 'fluteLength',
      message: 'mark depth must be at most the flute length',
      params: { depth, fluteLength: flute },
    })
  if (depth > reach + 1e-9) out.push({ code: 'plan.check', ...reachFinding(tool, depth, reach) })
  return out
}

/**
 * DF122 `plan.roughingWallThin` (warning, on the roughing): a wall margin set below its pocket's
 * resolved finishing allowance (the pocket's finishing pass then cuts the roughing's scallops at
 * the thinner margin). Doc: docs/modes/roughing.md#stock-to-leave-wall-and-floor
 */
function roughingFindings(plan: LoadedPlan): PlanWarning[] {
  const out: PlanWarning[] = []
  const byId = new Map(plan.part.operations.map((o) => [o.id, o]))
  for (const p of plan.operations) {
    const d = byId.get(p.designOperationIds[0] ?? '')
    // DF122 R4: a roughing profile likewise
    if (
      (d?.kind !== 'pocket' && d?.kind !== 'profile') ||
      d.roughing !== true ||
      d.leave?.wall === undefined
    )
      continue
    const ownerId = roughingOwnerId(d)
    const owner = plan.operations.find(
      (q) => ownerId !== undefined && q.designOperationIds.includes(ownerId),
    )
    if (owner === undefined) continue
    const s = evaluateOperation(plan, owner).strategy
    const wall = d.leave.wall.canonical
    if ((s.kind !== 'pocket' && s.kind !== 'profile') || wall >= s.finishAllowance - 1e-9) continue
    out.push({
      code: 'plan.roughingWallThin',
      severity: 'warning',
      message: `the roughing leaves ${+wall.toFixed(4)} mm on the walls, less than the ${s.kind}'s finishing allowance (${+s.finishAllowance.toFixed(4)} mm)`,
      planOperationId: p.id,
      field: 'roughing.wall',
      rule: 'roughingWallThin',
      params: { wall, finishAllowance: s.finishAllowance, ownerId: ownerId! },
    })
  }
  return out
}

/**
 * Every finding of the plan: per operation, then order (across setups; `plan.loosePiece` left out
 * in a setup held on a surface, W5), then setups, then machine
 * (stock vs. travel per setup, `params.setupId` when the plan has several setups; the Z headroom
 * per setup and tool, always with `params.setupId`, then `zHeadroomUnknown` once). With the 2D port
 * the part's shape checks run as in the design (`tabOutside`, `tabsOverlap`, …); the shape
 * findings that need geometry (`plan.restMaterial`, `plan.stepoverClamped`) are
 * `shapeFindings`' (plan.warning.list only). `toolpaths`: the extents of setups whose toolpaths
 * are current, for the placement findings (`placementFindings`, DF198).
 */
/** The recommended stickout of a tool with a set one (the remedy "use the recommended stickout"). */
export const recommendedOf = (p: Option<PlanStickout>): { readonly recommendedStickout?: number } =>
  p.mapOr({}, (s) => (s.source === 'set' ? { recommendedStickout: s.recommended } : {}))

export function planFindings(
  plan: LoadedPlan,
  data?: readonly MaterialRow[],
  port?: Region2dPort,
  toolpaths?: ReadonlyMap<string, ToolpathExtent>,
): PlanWarning[] {
  const compute = () => findingsOf(plan, data, port, toolpaths)
  if (data !== undefined || toolpaths !== undefined || !keepsDerived(plan)) return compute()
  // the caller may add to its list
  return [...findings(plan, port, compute)]
}

const findings = portMemo<LoadedPlan, readonly PlanWarning[]>()

function findingsOf(
  plan: LoadedPlan,
  data: readonly MaterialRow[] | undefined,
  port: Region2dPort | undefined,
  toolpaths: ReadonlyMap<string, ToolpathExtent> | undefined,
): PlanWarning[] {
  const out: PlanWarning[] = []
  const tools = new Map<string, ZHeadroomTool>()
  const radius = new Map<string, number>()
  const evaluated = new Map<string, OperationEvaluation>()
  for (const op of plan.operations) {
    const e = evaluateOperation(plan, op, undefined, data, port)
    evaluated.set(op.id, e)
    out.push(...e.findings)
    e.tool.map((t) => radius.set(op.id, t.diameter.canonical / 2))
    if (e.tool.isSome() && e.stickout.isSome())
      tools.set(op.id, {
        planOperationId: op.id,
        toolName: e.tool.unwrap().name,
        stickout: e.stickout.unwrap(),
        ...recommendedOf(e.stickoutPlan),
      })
  }
  out.push(...roughingFindings(plan))
  // DF234 LZ4: the laser's marks are no machining operations
  out.push(...laserFindings(plan, port))
  // W5: an operation in a setup held on a surface (tape, vacuum, glue) works on held pieces
  const surface = new Set(
    plan.setups.filter(holdsOnSurface).flatMap((s) => s.operations.map((o) => o.id)),
  )
  out.push(
    ...orderFindings(plan.operations, plan.part, port).filter(
      (w) => w.code !== 'plan.loosePiece' || !surface.has(w.planOperationId ?? ''),
    ),
  )
  out.push(...skinFindings(plan.dto, holdsOnSurface))
  // TG #546: a tile frees a through profile only when it cuts the outline's last part
  const setupById = new Map(plan.setups.map((x) => [x.id, x]))
  out.push(
    ...setupFindings(plan.setups, plan.part).filter((w) => {
      const setup = setupById.get(w.params['setupId'] as string)
      const profile = w.params['profile'] as string
      return setup === undefined || freesProfileInTile(plan, setup, profile, port)
    }),
  )
  out.push(...tilingFindings(plan, { port, toolRadius: (id) => radius.get(id) }))
  // FR5 (DF871): outlines side by side
  out.push(...neighbourSlotFindings(plan, evaluated, port))
  // DF1452: a cut on a user plane into another part on the stock
  out.push(...planeNeighbourFindings(plan, port))
  // DF1462: the same on the top, the bottom or a side
  out.push(...faceNeighbourFindings(plan, port))
  // DF135 C1: docs/modes/cut-state.md#setups-and-work-zero
  out.push(...cutFindings(plan))
  const stock = plan.dto.snapshots.find((x) => x.id === plan.dto.design.part.stock)
  if (stock !== undefined) {
    const fits = checkPartFits(plan.dto.design.part, stock, 'plan.warning.list', port)
    if (fits.isErr())
      for (const issue of fits.unwrapErr().issues.length > 0
        ? fits.unwrapErr().issues
        : [{ path: [], message: fits.unwrapErr().message }])
        out.push({
          code: 'plan.check',
          severity: 'error',
          message: `the part does not fit the plan's stock copy: ${partIssueText(plan.dto.design.part, issue)}`,
          field: ['design', ...issue.path].join('.'),
          rule: 'stockFit',
          params: {},
        })
  }
  plan.machine.map((m) => {
    const several = plan.setups.length > 1
    for (const s of plan.setups) {
      // the clearance height the program uses: it follows the workholding (WH-C)
      const clearance = setupWorkholding(s, plan).clearance
      // SM-10d: the posed stock (a tilted setup's box on its fixture) against the travel
      const whole = setupPosedSize(plan, s)
      // tiling (DF184): a tile holds only its window and margins under the travel
      const size =
        s.tile === undefined
          ? whole
          : { ...whole, [s.tile.axis]: [whole[s.tile.axis][0], tileReach(s.tile)] }
      for (const f of stockFindings(size, clearance, m))
        out.push({
          ...f,
          code: 'plan.machine',
          severity: 'warning',
          ...(several ? { params: { ...f.params, setupId: s.id } } : {}),
        })
      // DF191: past both travels, one-axis tiling needs the setup turned first (or a split)
      const both = bothAxesFinding(
        s,
        { x: size.x[1], y: size.y[1] },
        { x: m.travel.x.canonical, y: m.travel.y.canonical },
      )
      if (both !== undefined) out.push(both)
      // DF256: the stock a facing clipped to the work area leaves out of reach
      for (const o of s.operations) {
        const e = evaluated.get(o.id)
        if (e !== undefined) out.push(...facingClipFindings(e, s, whole, m))
      }
      // DF68: the top only (the lowest Z needs the toolpath: `programFindings`); SM-10d: a tilted
      // setup's stack from the table (its fixture) to the stock's highest point
      out.push(
        ...zHeadroomFindings(m, {
          setupId: s.id,
          clearance,
          stockThickness: size.z[1],
          tools: s.operations.flatMap((o) => tools.get(o.id) ?? []),
        }),
      )
      if (whole.tilted?.fixtureKnown === false && m.noseToTable.isSome())
        out.push({
          code: 'plan.machine',
          severity: 'warning',
          field: 'setup.fixtureHeight',
          rule: 'fixtureHeightUnknown',
          message: `the fixture's height under the stock of ${s.name} is not set: the Z headroom check counts the stock as lying on the table; set the fixture height`,
          params: { setupId: s.id },
        })
    }
    const unknown = zHeadroomUnknown(m)
    if (unknown !== undefined) out.push(unknown)
  })
  // DF198: the reach of a placed setup (docs/modes/stock-placement.md#checks-that-use-it)
  out.push(...placementFindings(plan, port, toolpaths))
  return out
}

/**
 * DF256 (docs/modes/plan-v0.1.md#overshoot-clipped-to-the-work-area-df256): a whole-face facing
 * clipped to the work area that cannot reach all of the stock: warning `workAreaClip` per axis,
 * with the stock left at each side (`lo`, `hi`, mm). A region facing is not checked (its region,
 * not the stock, is what it faces).
 */
export function facingClipFindings(
  e: OperationEvaluation,
  setup: SetupDTO,
  size: { x: readonly [string, number]; y: readonly [string, number] },
  machine: Machine,
): PlanWarning[] {
  const st = e.strategy
  if (st.kind !== 'facing' || st.workAreaClip === undefined || e.tool.isNone()) return []
  const op = e.ops[0]
  if (op?.kind !== 'facing' || op.region !== undefined) return []
  const tool = e.tool.unwrap()
  const R = tool.diameter.canonical / 2
  const flatRadius =
    R - (tool.type === 'bullNoseEndMill' ? tool.cornerRadius.mapOr(0, (q) => q.canonical) : 0)
  const stepover = e.feeds.andThen((f) => f.fields.stepover).mapOr(flatRadius, (v) => v.value)
  const sizes = { x: size.x[1], y: size.y[1] }
  const window = setupWindow(
    st.workAreaClip,
    {
      range: { x: machine.usableRange('x'), y: machine.usableRange('y') },
      travel: { x: machine.travel.x.canonical, y: machine.travel.y.canonical },
    },
    sizes,
    setup.placement,
  )
  const sides = { x: ['left', 'right'], y: ['front', 'back'] } as const
  const r2 = (v: number) => Math.round(v * 100) / 100
  return clipShortfall(
    window,
    sizes,
    { flatRadius, step: Math.min(stepover, 2 * flatRadius) },
    // DF671: the resolved axis is already the machine's
    st.axis,
  ).map((f) => {
    const A = f.axis.toUpperCase()
    const parts = [
      f.lo > 1e-6 ? `${sides[f.axis][0]} ${r2(f.lo)} mm` : undefined,
      f.hi > 1e-6 ? `${sides[f.axis][1]} ${r2(f.hi)} mm` : undefined,
    ].filter((x) => x !== undefined)
    const placed = setup.placement?.[f.axis] !== undefined
    return {
      code: 'plan.machine',
      severity: 'warning',
      message: `${A} ${r2(f.lo + f.hi)} mm of the stock is outside the work area (${parts.join(', ')}): the clipped facing leaves it uncut${placed ? '' : '; until the stock is placed on the machine it is taken centred on the work area, its work zero where the tool reaches'}`,
      planOperationId: e.planOperation.id,
      field: 'strategy.workAreaClip',
      rule: 'workAreaClip',
      params: {
        setupId: setup.id,
        axis: f.axis,
        uncut: r2(f.lo + f.hi),
        lo: r2(f.lo),
        hi: r2(f.hi),
        placed: placed ? 'yes' : 'no',
      },
    }
  })
}
