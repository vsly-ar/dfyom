/**
 * Plan commands and queries (v0.1, without toolpaths) and the `plan.draftFollow` apply hook.
 * Doc: docs/modes/plan-v0.1.md#commands-and-queries-v01, docs/modes/plan-v0.1.md#plan-status
 *
 * All commands are `document` commands (one undo step each). Every command except
 * `plan.create` checks the plan's status (`plan.status`). A plan reads only its own design
 * snapshot and library copies; the library is read synchronously to take or refresh a copy.
 * `plan.toolpath.generate` (job) and `plan.toolpath.get` come with tasks 2.9/2.10 on the seam in
 * inputs.ts.
 */
import { stockShapeFindings } from './stock-gate'
import { finishOf, finishToolCopy } from './passes/finish'
import type { Draft } from 'immer'
import { z } from 'zod'
import { type Issue, issueSummary } from '../../shared/errors/app-error'
import {
  collect,
  Err,
  fail,
  None,
  Ok,
  Some,
  type AppResult,
  type Option as Opt,
} from '../../shared/result'
import type { CommandContext, Services } from '../commands/context'
import {
  defineCommand,
  defineQuery,
  type AnyCommand,
  type ApplyHook,
  type QueryDef,
} from '../commands/define'
import { DroppedSettingsSchema, type DroppedSettings, type PlanApply } from '../commands/apply'
import { listedAs } from '../commands/json-schema'
import {
  OPERATION_UPDATE_ARGS,
  RELIEFS_LISTED,
  updateOperation,
  writeOperationList,
} from '../design/commands'
import { standingSkins } from '../design/already-cut'
import { checkDisabledList } from '../design/disabled'
import { changedNotes, listedNotes, NotesArg } from '../design/notes'
import { notedIds } from './passes/follow'
import { baseOf } from '../design/frozen-memo'
import { fieldContext, partFromDTO } from '../design/operation'
import { VariableTable } from '../design/variables'
import { OperationDtoSchema, OperationIdSchema, PartIdSchema } from '../design/part.dto'
import { ItemIdSchema, NAME_MAX, type LibraryItemKind } from '../library/item'
import type { LibraryItem } from '../library/library-item'
import { Machine } from '../library/machine'
import { Tool } from '../library/tool'
import { isBuiltinWorkholding, withBuiltinWorkholding } from '../library/workholding-builtins'
import { controllerBuild, type ControllerBuild } from '../library/controller-settings'
import {
  deepEqual,
  refreshSnapshot,
  Snapshot,
  takeSnapshot,
  type SnapshotDTO,
} from '../library/snapshot'
import type { ProjectDoc, UnitSystem } from '../project/document'
import { Quantity } from '../quantity/quantity'
import type { ParseContext } from '../quantity/parse'
import {
  assignTool,
  createPlan,
  duplicatePlan,
  nextSnapshotId,
  rebuildPlan,
  pruneSnapshots,
  type BuildContext,
  toolCopyOf,
} from './build'
import { changeTool, setStickoutOf, setToolStickout, stickoutIssue } from './set-stickout'
import { passToolItems, roughingTool } from './passes/rough-tool'
import {
  machiningDTO,
  ownerFindings,
  passPlanOperationId,
  roughPassFindings,
  toollessPassFindings,
} from './passes/roughing'
import { isLaserMark } from './aids'
import { pinHoleFindings } from './pin-holes'
import { PlanWarningSchema, trapFinding, type PlanWarning } from './checks'
import { aidName, namedPlanMessages, passVariant, planOpLabel } from './labels'
import { chamferSteps } from './chamfer-steps'
import { chamferReachFindings } from './chamfer-reach'
import { tipOnFloorFindings } from './tip-on-floor'
import {
  bevelOvercutFindings,
  isLeftOut,
  leftOutFindings,
  machinedDoc,
  partFailedFindings,
} from './left-out'
import { evaluateOperation, planFindings, type EvaluatedOperation } from './evaluate'
import { editPasses, PassArgSchema } from './passes/edit'
import {
  applyPreset,
  dropAdaptivePresets,
  findPreset,
  libraryPresets,
  passPresets,
} from './passes/preset'
import { PRESETS_SHOWN } from '../presets/rank'
import { PROVENANCES } from '../library/cutting-preset.dto'
import { fieldsOf, hasOwnTool, isCutType, ownsTool } from './passes/fields'
import { takesFloorTool } from './passes/floor-tool'
import { decorStrategyView, decorTool } from './passes/decor'
import { isDecorType } from './passes/model'
import { assignPassTools, ownPassToChange, setPassTool } from './passes/own-tool'
import { slopeLayerFindings, slopeOf, slopeStepsTools, slopeTool } from './passes/slope'
import { passName } from './passes/sections'
import { passTypes } from './passes/types-query'
import {
  cutPassOf,
  operationPasses,
  orderedPasses,
  passTypesInOrder,
  passSetupOf,
  settingsOf,
  targetOf,
  tidyFeeds,
  TYPE_RANK,
} from './passes/persisted'
import { sameCutOf, separatePasses, sharedApart, shareWhereSafe } from './passes/share'
import { feedModeIssues, feedsLevels, type LockState, type ResolvedFeed } from './feeds'
import { FEEDS_LEVELS } from '../library/machine.dto'
import { planRecesses, planRework, planThroughDepth } from './through'
import { vBitAngleFindings } from './vbit-angle'
import {
  knownSurfaceId,
  planZReferences,
  setupZReferences,
  storedSurfaceId,
  zRefFindings,
  zRefKeepOuts,
  zeroCutAwayFindings,
  type ZRefCandidate,
  type ZRefOutline,
} from './z-reference'
import { noSpot, setupTouchOffs, unproven, type TouchOffPlace } from './touch-off'
import { cutSincePlan } from '../run/cut-here'
import {
  findPlanDTO,
  findPlanOperation,
  loadMachiningPlan,
  loadPlan,
  loadPlanDTO,
  type LoadedPlan,
} from './plan'
import {
  checkNoNewOrderViolation,
  directionMismatch,
  mergeSetups,
  setupApproach,
  splitSetup,
  unknownSetup,
} from './setups'
import {
  FEED_FIELDS,
  feedFieldsOf,
  lengthDTO,
  DRAWING_KEY_MAX,
  PlanDtoSchema,
  PlanIdSchema,
  PlanRecordIdSchema,
  PlanStatusSchema,
  SETUP_ROTATIONS,
  TILT_FIXTURES,
  type FeedField,
  type LengthDTO,
  type OverridesDTO,
  type PassDTO,
  type PassFeedsDTO,
  type ZRefDTO,
  type PlanDTO,
  type PlanOperationDTO,
  type SetupDTO,
} from './plan.dto'
import { planPendingApply } from './pending'
import { mergeDrawing } from './drawing'
import { droppedSettings } from './dropped'
import { earlierUnknownFinding, unknownBefore } from './earlier-unknown'
import { planOperationInputs, type PlanOperationInput } from './inputs'
import { planMetrics, PlanMetricsSchema } from './metrics'
import {
  clampFindings,
  currentSetupLinks,
  linksFindings,
  linksSummaryDTO,
  setupRetraction,
} from './setup-links'
import { planModelFindings } from '../design/model-match'
import { currentOvercutFindings } from './overcut'
import { misplacedCopyFindings } from './misplaced-copies'
import {
  currentSetup,
  currentSetupMaterial,
  currentSetupTravel,
  currentSlopeMarginFixes,
  materialFindings,
} from './material-check'
import { currentSetupHolder, holderStockFindings } from './holder-stock'
import { moduleFindings } from './module-clearance'
import { RETRACTIONS } from '../toolpath/links'
import { TravelEditMoveSchema } from '../toolpath/schemas'
import { designChanged, hasPlanEdits, planStale, stockChangedFindings } from './snapshot'
import {
  mergedOperations,
  operationParts,
  partDesignView,
  partOfOperation,
  partOperations,
  partsToPlan,
  planFollowsPart,
  planPartIds,
} from './plan-parts'
import { regionFindings } from './region-uncut'
import type { PathOf } from './cleared-elsewhere'
import { shapeFindings } from './shape-findings'
import { facingFindings, facingFinishFindings } from './facing-findings'
import { rawTopFindings } from './raw-top'
import { skinGoneFindings, skinThickFindings, tabFindings, tabsGoneFindings } from './tab-findings'
import { regionOrderFindings } from './region-order'
import { roughSuggestionFindings } from './rough-suggestion'
import { slopePairFindings } from './slope-suggestion'
import { slowAdaptiveFindings } from './slow-adaptive'
import { slowStepdownFindings } from './slow-stepdown'
import { planFitFindings } from './fits'
import { checkPart, sameValue } from './validity'
import { StepSchema, stepToDTO } from '../feeds-speeds/commands'
import { workholdingSet } from './workholding/commands'
import { replaceStockCopy } from './stock-copy'
import { reresolveCopy } from './workholding/devices'
import { followBedHoles } from './workholding/bed-bolts'
import { stickoutReason, workholdingFindings } from './workholding/findings'
import { setupPosedSize } from './posed-size'
import { programFindings } from './program-checks'
import { setupWorkholding } from './workholding/setup'
import type { KeepOut } from './workholding/spot-clearance'
import { defaultClearance } from './build'
import { applyTiling, refuseTiled, TilingArgSchema } from './tiling-commands'
import {
  applyPlacement,
  PlacementArgSchema,
  setupReach,
  toolpathExtent,
  touchOffSpots,
  toolpathReachFindings,
  toolpathSpanFindings,
  type ToolpathExtent,
} from './placement'
import { toolpathSpan } from '../toolpath/span'
import { facingRows } from '../toolpath/inputs'
import { bedMatch, bedMatchText, defaultStandOff } from './placement-pick'
import type { Region2dPort } from '../geometry/2d/port'
import { DEFAULT_RIGIDITY } from '../feeds-speeds/data'
import { snapLoad } from '../feeds-speeds/levels'
import { machineLimits } from '../feeds-speeds/suggest'
import { checkAllowed, nextStatus } from './status'
import { dismissedModel, splitDismissed } from './finding-key'
import { cutIds, cutLocked, cutTest, firstCut } from './cut'
import {
  clearCutPasses,
  cutPassFindings,
  cutPassLocked,
  lockedCutPass,
  markCutPasses,
} from './passes/cut-pass'
import { defaultOrder, operationDependencies } from './order'
import { slopeNeighbours } from './slope-neighbours'
import {
  defaultOrderLeft,
  heldPasses,
  operationsByPasses,
  toolBefore,
  toolOrderFindings,
} from './pass-order'
import { applyStrategyArgs, strategyIssues, resolveStrategy } from './strategy'
import { suggestTools } from './suggest'
import { operationNeeds, type PlanStickout } from './stickout'
import { designToolFindings, dropShadowedNoTool } from './tool-resolution'
import { alignmentFindings, alignmentSources, setupZero } from './alignment'
import { placementZero } from './tiling'
import { AlignmentSourceDtoSchema } from './alignment.dto'
import { checkAlignmentOrder, planAidSet } from './aid-commands'
import {
  alignmentView,
  applySetupZero,
  planAlignmentSet,
  SetupAlignmentSchema,
  SetupZeroArgSchema,
} from './alignment-commands'
import { MAX_SOURCE_LENGTH } from '../quantity/parse'
import { QuantityArg } from '../quantity/reply'

// ── helpers ───────────────────────────────────────────────────────────────────────────────

const Src = QuantityArg
const PlanArg = { planId: PlanIdSchema }
const Empty = z.object({})
/** DF1545: absent when nothing was dropped. */
const RebuildResult = z.object({
  dropped: z
    .array(DroppedSettingsSchema)
    .optional()
    .describe('Settings lost with operations the design no longer has'),
})
const nowIso = (ctx: CommandContext) => new Date(ctx.clock.now()).toISOString()

function libraryTools(services: Services): LibraryItem[] {
  return services.library === undefined
    ? []
    : services.library.list('tool').items.filter((i) => i.values instanceof Tool)
}

function buildContext(ctx: CommandContext, units: UnitSystem): BuildContext {
  return {
    ids: ctx.ids,
    now: nowIso(ctx),
    units,
    tools: libraryTools(ctx.services),
    ...(ctx.services.region2d === undefined ? {} : { region2d: ctx.services.region2d }),
  }
}

/** A library item by id (synchronous read, docs/architecture/commands.md#command-definition). */
function libraryItem(
  ctx: CommandContext,
  kind: LibraryItemKind,
  id: string,
  path: string,
  where: string,
  /** The project's: picks a built-in workholding device's value set (WL2). */
  units: UnitSystem = 'mm',
): AppResult<LibraryItem> {
  const library = ctx.services.library
  const builtin = kind === 'workholding' && isBuiltinWorkholding(id)
  if (library === undefined && !builtin)
    return fail('internal.unexpected', 'no library service configured', { where })
  const found = withBuiltinWorkholding(library?.lookup, units)(kind, id)
  if (found.state === 'found') return Ok(found.item)
  return fail('input.malformed', `${kind} ${id} is not in the library or does not load`, {
    issues: [
      {
        path: [path],
        rule: found.state === 'missing' ? 'unknownItem' : 'unreadableItem',
        message: found.state === 'missing' ? `no such library ${kind}` : 'the file does not load',
      },
    ],
    where,
  })
}

/** The plan, after the status check of `command`. */
function planFor(draft: Draft<ProjectDoc>, planId: string, command: string): AppResult<PlanDTO> {
  const plan = findPlanDTO(draft as ProjectDoc, planId, command)
  if (plan.isErr()) return plan
  const allowed = checkAllowed(planId, plan.unwrap().status, command)
  return allowed.isErr() ? Err(allowed.unwrapErr()) : plan
}

/** Loaded models of a plan from a draft, after the status check. */
function loadedFor(
  draft: Draft<ProjectDoc>,
  planId: string,
  command: string,
): AppResult<LoadedPlan> {
  return planFor(draft, planId, command).andThen((p) => loadPlanDTO(p, draft.unitSystem, command))
}

/** A draft is read as its plain record first: writing it through its proxies takes many times longer. */
const plainCopy = <T>(v: T): T => JSON.parse(JSON.stringify(baseOf(v))) as T

type Json = Record<string, unknown> | unknown[]
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null

/**
 * Writes `value` into `target` (a draft) changing only what differs, so patches name the changed
 * fields and operations, not the whole record.
 */
function writeDiff(target: Json, value: Json): void {
  if (Array.isArray(target) && Array.isArray(value)) {
    value.forEach((v, i) => {
      if (i >= target.length) target.push(v)
      else if (!deepEqual(target[i], v)) {
        const t = target[i]
        if (isObj(t) && isObj(v) && Array.isArray(t) === Array.isArray(v)) writeDiff(t, v)
        else target[i] = v
      }
    })
    if (target.length > value.length) target.splice(value.length)
    return
  }
  const t = target as Record<string, unknown>
  const v = value as Record<string, unknown>
  for (const key of Object.keys(t))
    if (!Object.hasOwn(v, key) || v[key] === undefined) delete t[key]
  for (const [key, next] of Object.entries(v)) {
    if (next === undefined || deepEqual(t[key], next)) continue
    const cur = t[key]
    if (isObj(cur) && isObj(next) && Array.isArray(cur) === Array.isArray(next))
      writeDiff(cur, next)
    else t[key] = next
  }
}

/** Writes a plan record, changing only what differs (no patch for an equal value). */
function writePlan(draft: Draft<ProjectDoc>, plan: PlanDTO): void {
  const current = draft.plans[plan.id]
  if (current === undefined) draft.plans[plan.id] = plan
  else writeDiff(current as unknown as Json, plan as unknown as Json)
}

function invalid(issues: Issue[], where: string): AppResult<never> {
  return fail('model.invariant', issueSummary(issues), { issues, where })
}

function needsDiscard(planId: string, where: string): AppResult<never> {
  return fail(
    'input.malformed',
    `plan ${planId} has plan-only edits; pass discardPlanEdits: true`,
    {
      issues: [
        {
          path: ['discardPlanEdits'],
          rule: 'planEdits',
          message: 'the plan has plan-only edits; true discards them',
        },
      ],
      where,
    },
  )
}

/** `{ dropped }` of a rebuild, `{}` when it dropped no setting (dropped.ts). */
function droppedBy(
  before: PlanDTO,
  after: PlanDTO,
  units: UnitSystem,
): { dropped?: DroppedSettings[] } {
  const dropped = droppedSettings(before, after, units)
  return dropped.length === 0 ? {} : { dropped }
}

/** Rebuild from the current design (shared by `plan.rebuild`, `→ draft` and `plan.draftFollow`). */
function rebuild(
  draft: Draft<ProjectDoc>,
  plan: PlanDTO,
  ctx: CommandContext,
  where: string,
): AppResult<PlanDTO> {
  return rebuildPlan(plan, draft as ProjectDoc, buildContext(ctx, draft.unitSystem), where)
}

const parseContexts = (units: UnitSystem): Record<FeedField, ParseContext> => ({
  spindleSpeed: { kind: 'spindleSpeed', defaultUnit: 'rpm' },
  feedRate: { kind: 'feedRate', defaultUnit: units === 'mm' ? 'mm/min' : 'in/min' },
  plungeRate: { kind: 'feedRate', defaultUnit: units === 'mm' ? 'mm/min' : 'in/min' },
  stepdown: fieldContext('length', units),
  stepover: fieldContext('length', units),
})

/**
 * A resolved value (canonical) as the text of an entered quantity in the project units, rounded
 * to the field's display precision (rpm whole, feeds 0.1 mm/min or 0.01 in/min, lengths 0.001 mm
 * or 0.0001 in): what a lock pins when nothing is entered.
 */
function pinnedSource(field: FeedField, value: number, units: UnitSystem): string {
  const trim = (n: number, d: number) =>
    n
      .toFixed(d)
      .replace(/(\.\d*?)0+$/, '$1')
      .replace(/\.$/, '')
  if (field === 'spindleSpeed') return `${trim(value, 0)} rpm`
  const feed = field === 'feedRate' || field === 'plungeRate'
  if (units === 'mm') return feed ? `${trim(value, 1)} mm/min` : `${trim(value, 3)} mm`
  return feed ? `${trim(value / 25.4, 2)} in/min` : `${trim(value / 25.4, 4)} in`
}

/**
 * Hardening DF863: the machining-view operation (and its loaded view) an enabled own-tool `pass`
 * of plan operation `opId` is machined as (`passPlanOperationId`), from `stored` as edited so far;
 * undefined for a pass `opId` cuts itself or one the view does not expand (no tool, disabled).
 */
function ownPassOperation(
  stored: PlanDTO,
  opId: string,
  pass: PassDTO,
  units: UnitSystem,
): AppResult<{ plan: LoadedPlan; op: PlanOperationDTO }> | undefined {
  const id = passPlanOperationId(opId, pass)
  if (id === undefined || !pass.enabled || pass.tool === undefined) return undefined
  // a fresh object: the machining view is memoized per plan object, and the passes were edited
  const view = machiningDTO({ ...stored })
  const op = view.setups.flatMap((s) => s.operations).find((o) => o.id === id)
  if (op === undefined) return undefined
  return loadPlanDTO(view, units, 'plan.operation.update').map((plan) => ({ plan, op }))
}

/** `plan.operation.update` lock refusal: model.invariant, rule lockUnavailable (docs: Impossible locks). */
function lockUnavailable(
  field: FeedField,
  reason: string,
  message: string,
  path: (string | number)[],
  where: string,
): AppResult<never> {
  return fail('model.invariant', `${field} can't be locked: ${message}`, {
    issues: [{ path, rule: 'lockUnavailable', message, params: { reason } }],
    where,
  })
}

function unlock(op: { locked?: FeedField[] }, field: FeedField): void {
  if (op.locked === undefined) return
  op.locked = op.locked.filter((f) => f !== field)
  if (op.locked.length === 0) delete op.locked
}

// ── plan lifecycle ────────────────────────────────────────────────────────────────────────

const planCreate = defineCommand({
  kind: 'document',
  name: 'plan.create',
  summary:
    'Create a draft plan of a part: design snapshot, a setup per face direction, every operation with a suggested tool.',
  title: () => 'Create plan',
  machine: false,
  // apply first: docs/architecture/apply.md#implicit-apply
  applyFirst: true,
  args: z.object({
    partId: PartIdSchema,
    name: z.string().min(1).max(NAME_MAX).optional().describe('Default "Plan <n>"'),
    machineLibraryItemId: ItemIdSchema.optional().describe('Library machine to take a copy of'),
    // PF6: docs/plans/proposal-stock-and-part.md#implementation-pf6
    parts: z
      .union([z.literal('all'), z.array(PartIdSchema)])
      .optional()
      .describe('Shared stock: all (default) or part ids planned together'),
  }),
  result: z.object({ planId: PlanIdSchema, setupIds: z.array(PlanRecordIdSchema) }),
  run(draft, args, ctx) {
    const where = 'plan.create'
    const parts = partsToPlan(draft as ProjectDoc, args.partId, args.parts, where)
    if (parts.isErr()) return parts
    let machine: LibraryItem | undefined
    if (args.machineLibraryItemId !== undefined) {
      const m = libraryItem(
        ctx,
        'machine',
        args.machineLibraryItemId,
        'machineLibraryItemId',
        where,
      )
      if (m.isErr()) return m
      machine = m.unwrap()
    }
    const plan = createPlan(
      draft as ProjectDoc,
      {
        partId: parts.unwrap()[0]!,
        ...(args.name === undefined ? {} : { name: args.name }),
        ...(machine === undefined ? {} : { machine }),
        ...(parts.unwrap().length > 1 ? { parts: parts.unwrap() } : {}),
      },
      buildContext(ctx, draft.unitSystem),
      where,
    )
    if (plan.isErr()) return plan
    // docs/modes/reference-model.md#dismissing-a-wanted-difference
    const wanted = new Set(
      Object.values(draft.plans)
        .filter((p) => planPartIds(p).some((id) => parts.unwrap().includes(id)))
        .flatMap((p) => dismissedModel(p.dismissed)),
    )
    draft.plans[plan.unwrap().id] =
      wanted.size === 0 ? plan.unwrap() : { ...plan.unwrap(), dismissed: [...wanted] }
    return Ok({ planId: plan.unwrap().id, setupIds: plan.unwrap().setups.map((x) => x.id) })
  },
})

const planDuplicate = defineCommand({
  kind: 'document',
  name: 'plan.duplicate',
  summary: 'Copy a plan with its design snapshot and library copies; the copy is settledDesign.',
  title: () => 'Duplicate plan',
  machine: false,
  args: z.object({ ...PlanArg, name: z.string().min(1).max(NAME_MAX).optional() }),
  result: z.object({ planId: PlanIdSchema }),
  run(draft, args, ctx) {
    const source = planFor(draft, args.planId, 'plan.duplicate')
    if (source.isErr()) return source
    const id = ctx.ids.next('plan')
    draft.plans[id] = duplicatePlan(plainCopy(source.unwrap()), id, args.name)
    return Ok({ planId: id })
  },
})

const planUpdate = defineCommand({
  kind: 'document',
  name: 'plan.update',
  summary: 'Rename a plan or note its items.',
  title: (a) =>
    a.disabled !== undefined
      ? 'Disable in plan'
      : a.dismissed !== undefined
        ? 'Dismiss finding'
        : a.notes !== undefined
          ? 'Edit note'
          : 'Rename plan',
  machine: false,
  args: z.object({
    ...PlanArg,
    name: z.string().min(1).max(NAME_MAX).optional(),
    notes: NotesArg.optional(),
    disabled: z.array(z.string().min(1)).optional().describe('Design ids off in this plan only'),
    dismissed: z
      .array(z.string().min(1))
      .optional()
      .describe('Dismissed: code|rule|planOperationId|field|setupId[|scope]'),
  }),
  listedArgs: { notes: listedNotes },
  result: Empty,
  run(draft, args, ctx) {
    const where = 'plan.update'
    // DF893 PR2: dismissing findings alone changes no toolpath, so it is allowed in every status;
    // DF1533: a note too
    const only = args.name === undefined && args.disabled === undefined
    const found = only
      ? findPlanDTO(draft as ProjectDoc, args.planId, where)
      : planFor(draft, args.planId, where)
    if (found.isErr()) return found
    if (args.disabled !== undefined) {
      // DF106 (plan-v0.4.md#disabling-in-a-plan-df106): checked against the plan's own snapshot,
      // applied by rebuilding from it (never from the current design)
      const current = found.unwrap()
      const { list, issues } = checkDisabledList(current.design.taken, args.disabled, 'disabled')
      const unknown = issues.filter((i) => i.rule === 'unknownItem')
      if (unknown.length > 0)
        return fail('input.malformed', issueSummary(unknown), { issues: unknown, where })
      if (issues.length > 0) return fail('model.invariant', issueSummary(issues), { issues, where })
      if (!sameValue(current.disabled ?? [], list)) {
        const plan = plainCopy(current)
        if (list.length === 0) delete plan.disabled
        else plan.disabled = list
        const rebuilt = rebuildPlan(
          plan,
          draft as ProjectDoc,
          buildContext(ctx, draft.unitSystem),
          where,
          true,
        )
        if (rebuilt.isErr()) return rebuilt
        writePlan(draft, rebuilt.unwrap())
      }
    }
    if (args.dismissed !== undefined) {
      // DF893 PR2 (docs/plans/proposal-plan-ui-revamp.md): the plan's dismissed findings, by
      // `findingKey` (code|rule|planOperationId|field|setupId, scope); the list replaces the old one
      const list = [...new Set(args.dismissed)]
      const plan = draft.plans[args.planId]!
      if (!sameValue(plan.dismissed ?? [], list)) {
        if (list.length === 0) delete plan.dismissed
        else plan.dismissed = list
      }
    }
    if (args.notes !== undefined) {
      const plan = draft.plans[args.planId]!
      const notes = changedNotes(plan.notes, args.notes, notedIds(plan), where)
      if (notes.isErr()) return Err(notes.unwrapErr())
      if (notes.unwrap() === undefined) delete plan.notes
      else plan.notes = notes.unwrap()
    }
    if (args.name !== undefined) draft.plans[args.planId]!.name = args.name
    return Ok({})
  },
})

const planRemove = defineCommand({
  kind: 'document',
  name: 'plan.remove',
  summary: 'Delete a plan; requires confirm: true. An inUse plan must be archived first.',
  title: () => 'Delete plan',
  machine: false,
  args: z.object({
    ...PlanArg,
    confirm: z.literal(true), // the primer says what confirm: true asserts (llm-api.md#schemas)
  }),
  result: Empty,
  run(draft, args) {
    const plan = planFor(draft, args.planId, 'plan.remove')
    if (plan.isErr()) return plan
    delete draft.plans[args.planId]
    return Ok({})
  },
})

const planStatusSet = defineCommand({
  kind: 'document',
  name: 'plan.status.set',
  summary: 'Change the status of a plan; without status, un-archive.',
  title: (a) => (a.status === undefined ? 'Un-archive plan' : `Set plan status to ${a.status}`),
  machine: false,
  // apply first into draft, and before un-archiving (which may restore draft):
  // docs/architecture/apply.md#implicit-apply
  applyFirst: (a) => a.status === 'draft' || a.status === undefined,
  args: z.object({
    ...PlanArg,
    status: PlanStatusSchema.optional().describe('Omit to un-archive (restores previous one)'),
    discardPlanEdits: z
      .boolean()
      .optional()
      .describe('Back to draft rebuilds from design; true discards plan-only edits'),
  }),
  result: RebuildResult,
  run(draft, args, ctx) {
    const where = 'plan.status.set'
    const found = findPlanDTO(draft as ProjectDoc, args.planId, where)
    if (found.isErr()) return found
    const current = found.unwrap()
    const next = nextStatus(args.planId, current.status, current.statusBeforeArchive, args.status)
    if (next.isErr()) return next
    const status = next.unwrap()
    if (status === current.status) return Ok({})
    let plan = plainCopy(current)
    let dropped: { dropped?: DroppedSettings[] } = {}
    if (status === 'draft') {
      if (hasPlanEdits(plan) && args.discardPlanEdits !== true)
        return needsDiscard(args.planId, where)
      if (hasPlanEdits(plan) || designChanged(plan, draft as ProjectDoc, ctx.services.region2d)) {
        const rebuilt = rebuild(draft, plan, ctx, where)
        if (rebuilt.isErr()) return rebuilt
        dropped = droppedBy(plan, rebuilt.unwrap(), draft.unitSystem)
        plan = rebuilt.unwrap()
      }
    }
    if (status === 'archived')
      plan.statusBeforeArchive = current.status as typeof plan.statusBeforeArchive
    else delete plan.statusBeforeArchive
    plan.status = status
    writePlan(draft, plan)
    return Ok(dropped)
  },
})

const planRebuild = defineCommand({
  kind: 'document',
  name: 'plan.rebuild',
  summary:
    'Replace the plan’s design snapshot with the current design; plan operations keep tools and settings.',
  title: () => 'Rebuild plan from design',
  machine: false,
  // apply first: docs/architecture/apply.md#implicit-apply
  applyFirst: true,
  args: z.object({
    ...PlanArg,
    discardPlanEdits: z.boolean().optional().describe('Required (true) when there are plan edits'),
  }),
  result: RebuildResult,
  run(draft, args, ctx) {
    const where = 'plan.rebuild'
    const plan = planFor(draft, args.planId, where)
    if (plan.isErr()) return plan
    if (hasPlanEdits(plan.unwrap()) && args.discardPlanEdits !== true)
      return needsDiscard(args.planId, where)
    const before = plainCopy(plan.unwrap())
    const rebuilt = rebuild(draft, before, ctx, where)
    if (rebuilt.isErr()) return rebuilt
    writePlan(draft, rebuilt.unwrap())
    return Ok(droppedBy(before, rebuilt.unwrap(), draft.unitSystem))
  },
})

const libraryItemUpdate = defineCommand({
  kind: 'document',
  name: 'plan.libraryItem.update',
  summary:
    'Re-import a library copy of the plan (stock, machine, tool or workholding) from the library.',
  title: () => 'Update plan copy from library',
  machine: false,
  args: z.object({
    ...PlanArg,
    snapshotId: z.string().min(1).describe("Id of the copy in the plan's snapshots"),
  }),
  result: z.object({ updated: z.boolean().describe('False when nothing changed') }),
  run(draft, args, ctx) {
    const where = 'plan.libraryItem.update'
    const found = planFor(draft, args.planId, where)
    if (found.isErr()) return found
    const plan = plainCopy(found.unwrap())
    const r = refreshCopy(plan, args.snapshotId, draft.unitSystem, ctx, where)
    if (r.isErr() || !r.unwrap()) return r.map((updated) => ({ updated }))
    writePlan(draft, plan)
    return Ok({ updated: true })
  },
})

/**
 * Re-imports one library copy of `plan` (a plain copy, changed in place) from the library:
 * `false` when the values are equal. A new stock copy must keep the plan's part valid.
 * Shared by `plan.libraryItem.update` and the `plan.draftFollow` apply hook.
 */
function refreshCopy(
  plan: PlanDTO,
  snapshotId: string,
  units: UnitSystem,
  ctx: CommandContext,
  where: string,
): AppResult<boolean> {
  const index = plan.snapshots.findIndex((s) => s.id === snapshotId)
  const dto = plan.snapshots[index]
  if (dto === undefined)
    return fail('input.malformed', `plan ${plan.id} has no copy ${snapshotId}`, {
      issues: [{ path: ['snapshotId'], rule: 'unknownSnapshot', message: 'no such copy' }],
      where,
    })
  if (dto.libraryItemId === undefined)
    return fail('input.malformed', `copy ${snapshotId} is the project's own stock`, {
      issues: [{ path: ['snapshotId'], rule: 'ownStock', message: 'not from the library' }],
      where,
    })
  const item = libraryItem(ctx, dto.kind, dto.libraryItemId, 'snapshotId', where, units)
  if (item.isErr()) return item
  const refreshed = Snapshot.fromDTO(dto).andThen((s) =>
    refreshSnapshot(s, item.unwrap(), nowIso(ctx)),
  )
  if (refreshed.isErr()) return Err(refreshed.unwrapErr().withContext(where))
  // DF1051: a machine copy also takes its controller's build (bookkeeping beside the values)
  const buildOf = (d: SnapshotDTO) => (d.kind === 'machine' ? d.controllerBuild : undefined)
  if (
    deepEqual(refreshed.unwrap().values.toDTO(), dto.values) &&
    deepEqual(buildOf(refreshed.unwrap().toDTO()), buildOf(dto))
  )
    return Ok(false)
  const before = Snapshot.fromDTO(dto).mapOr(undefined, (x) => x.values)
  const now = refreshed.unwrap().values
  const next = refreshed.unwrap().toDTO()
  if (dto.kind === 'stock' && dto.id === plan.design.part.stock) {
    // DF697: the part keeps its stock; the plan remembers the one it took, so that only a new
    // stock in the design replaces this copy
    const taken = plan.design.stock ?? dto
    const issues = replaceStockCopy(plan, next, units)
    if (issues.length > 0)
      return fail('model.invariant', `the new stock does not fit: ${issueSummary(issues)}`, {
        issues,
        where,
      })
    if (sameValue(taken.values, next.values)) delete plan.design.stock
    else plan.design.stock = plainCopy(taken)
  } else plan.snapshots[index] = next
  // BH4: bed bolts follow their hole by position when the new pattern renames holes
  if (before?.kind === 'machine' && now.kind === 'machine')
    followBedHoles(plan, before.bedHoles(), now.bedHoles())
  if (dto.kind === 'stock') {
    // the plan's part must stay valid with the new stock
    const loaded = loadPlanDTO(plan, units, where)
    if (loaded.isErr()) return loaded
    const { part, stock } = loaded.unwrap()
    const ok = checkPart(part, stock, ctx.services.region2d)
    if (ok.isErr()) return Err(ok.unwrapErr().withContext(where))
  }
  if (dto.kind === 'workholding') {
    // every item placed from the copy takes the new device values (WL2)
    const loaded = loadPlanDTO(plan, units, where)
    if (loaded.isErr()) return loaded
    const issues = reresolveCopy(plan, snapshotId, loaded.unwrap().stock, units)
    if (issues.length > 0)
      return fail('model.invariant', `the new device does not fit: ${issueSummary(issues)}`, {
        issues,
        where,
      })
  }
  return Ok(true)
}

const designOperationUpdate = defineCommand({
  kind: 'document',
  name: 'plan.design.operation.update',
  summary:
    "Edit an operation of the plan's design copy for this plan only (settledDesign), as design.<kind>.update on its part (frame, ids).",
  title: () => 'Edit operation in plan',
  machine: false,
  args: z.object({ ...PlanArg, operationId: OperationIdSchema, ...OPERATION_UPDATE_ARGS }),
  // the same shape as on the pocket and profile add tools (llm-api.md#schemas, listed sketches)
  listedArgs: {
    shape: listedAs('object', 'design.pocket.add shape'),
    anchor: listedAs('object', 'design.pocket.add anchor'),
    region: listedAs('object', 'design.facing.add region'),
    reliefs: RELIEFS_LISTED.other,
  },
  result: Empty,
  run(draft, rawArgs, ctx) {
    const where = 'plan.design.operation.update'
    const { planId, operationId, ...params } = rawArgs as {
      planId: string
      operationId: string
    } & Record<string, unknown>
    const loaded = loadedFor(draft, planId, where)
    if (loaded.isErr()) return loaded
    const l = loaded.unwrap()
    // FR7: formulas read the plan's own copy of the variables
    const variables = VariableTable.fromDTO(l.dto.design.variables)
    if (variables.isErr()) return Err(variables.unwrapErr().withContext(where))
    // DF916: a plan of several parts edits an operation in its part's own frame, ids and names
    if (
      l.dto.design.parts !== undefined &&
      l.dto.design.part.operations.some((o) => o.id === operationId)
    )
      return updatePartOperation(
        draft,
        l,
        variables.unwrap(),
        operationId,
        params,
        ctx.services.region2d,
        where,
      )
    const ops = updateOperation(
      // plan-only edits work per owned operation (features.md § Plan): no feature checks here
      {
        dto: l.dto.design.part,
        part: l.part,
        stock: l.stock,
        units: l.units,
        features: [],
        variables: variables.unwrap().withFrame(l.part.frame),
      },
      operationId,
      params,
      where,
      ctx.services.region2d,
    )
    if (ops.isErr()) return ops
    writeOperationList(draft.plans[planId]!.design.part.operations, ops.unwrap())
    return Ok({})
  },
})

/**
 * Hardening DF916: `plan.design.operation.update` of operation `operationId` (the merged part's id)
 * of a plan of several parts: the args are read in the operation's part (`partDesignView`: its
 * frame, ids and names), as `design.<kind>.update` reads them on that part; what changes is written
 * back into the merged part (`mergedOperations`), which must still fit the plan's stock.
 * Doc: docs/plans/proposal-stock-and-part.md#plan-only-edits-per-part-df916
 */
function updatePartOperation(
  draft: Draft<ProjectDoc>,
  l: LoadedPlan,
  variables: VariableTable,
  operationId: string,
  params: Readonly<Record<string, unknown>>,
  region2d: Region2dPort | undefined,
  where: string,
): AppResult<Record<string, never>> {
  const plan = l.dto
  const partId = partOfOperation(plan, operationId)
  const found = partDesignView(plan, partId, l.stock)
  if (found.isErr()) return Err(found.unwrapErr().withContext(where))
  const view = found.unwrap()
  if (view === undefined) return fail('internal.unexpected', `no part of ${operationId}`, { where })
  const part = partFromDTO(view.dto)
  if (part.isErr()) return Err(part.unwrapErr().withContext(where))
  const ops = updateOperation(
    {
      dto: view.dto,
      part: part.unwrap(),
      stock: l.stock,
      units: l.units,
      features: [],
      variables: variables.withFrame(part.unwrap().frame),
    },
    view.toPart(operationId),
    params,
    where,
    region2d,
  )
  if (ops.isErr()) return ops
  const own = [...view.dto.operations]
  writeOperationList(own, ops.unwrap())
  const merged = mergedOperations(plan, view, own, l.stock)
  if (merged.isErr()) return Err(merged.unwrapErr().withContext(where))
  const next = plainCopy(plan.design.part)
  const changed: number[] = []
  own.forEach((o, k) => {
    if (o === view.dto.operations[k]) return
    const m = merged.unwrap()[k]!
    const at = next.operations.findIndex((x) => x.id === m.id)
    if (at < 0 || sameValue(next.operations[at], m)) return
    next.operations[at] = m
    changed.push(at)
  })
  if (changed.length === 0) return Ok({})
  const loaded = partFromDTO(next)
  if (loaded.isErr()) return Err(loaded.unwrapErr().withContext(where))
  const ok = checkPart(loaded.unwrap(), l.stock, region2d)
  if (ok.isErr()) return Err(ok.unwrapErr().withContext(where))
  const target = draft.plans[plan.id]!.design.part.operations
  for (const at of changed) target[at] = next.operations[at]!
  return Ok({})
}

/**
 * Copies the `taken` version of a plan operation's design operations back into the plan's part
 * (one undo step). Unedited operations are left as they are; nothing edited = no patch.
 * Doc: docs/modes/plan-v0.2.md#plan-only-edits-and-the-snapshot-scene
 */
const designOperationRevert = defineCommand({
  kind: 'document',
  name: 'plan.design.operation.revert',
  summary:
    "Revert a plan operation's plan-only design edits to the design snapshot as taken (settledDesign).",
  title: () => 'Revert to design',
  machine: false,
  args: z.object({ ...PlanArg, planOperationId: PlanRecordIdSchema }),
  result: z.object({
    reverted: z
      .array(OperationIdSchema)
      .describe('Design operations whose plan-only edits were reverted (empty: none had any)'),
  }),
  run(draft, args, ctx) {
    const where = 'plan.design.operation.revert'
    const loaded = loadedFor(draft, args.planId, where)
    if (loaded.isErr()) return loaded
    const l = loaded.unwrap()
    const index = findPlanOperation(l, args.planOperationId, where)
    if (index.isErr()) return index
    const design = plainCopy(l.dto.design)
    const reverted: string[] = []
    for (const id of index.unwrap().op.designOperationIds) {
      const i = design.part.operations.findIndex((o) => o.id === id)
      const taken = design.taken.operations.find((o) => o.id === id)
      if (i < 0 || taken === undefined || sameValue(taken, design.part.operations[i])) continue
      design.part.operations[i] = plainCopy(taken)
      reverted.push(id)
    }
    if (reverted.length === 0) return Ok({ reverted })
    // the plan's stock copy may have changed since the snapshot: the reverted part must fit it
    const part = partFromDTO(design.part)
    if (part.isErr()) return Err(part.unwrapErr().withContext(where))
    const ok = checkPart(part.unwrap(), l.stock, ctx.services.region2d)
    if (ok.isErr()) return Err(ok.unwrapErr().withContext(where))
    const target = draft.plans[args.planId]!.design.part.operations
    for (const id of reverted) {
      const i = target.findIndex((o) => o.id === id)
      target[i] = design.part.operations[i]!
    }
    return Ok({ reverted })
  },
})

// ── machine, setup, operations ────────────────────────────────────────────────────────────

const machineSet = defineCommand({
  kind: 'document',
  name: 'plan.machine.set',
  summary: 'Set the machine of a plan (the plan takes its own copy).',
  title: () => 'Set plan machine',
  machine: false,
  args: z.object({ ...PlanArg, machineLibraryItemId: ItemIdSchema }),
  result: Empty,
  run(draft, args, ctx) {
    const where = 'plan.machine.set'
    const found = planFor(draft, args.planId, where)
    if (found.isErr()) return found
    const item = libraryItem(
      ctx,
      'machine',
      args.machineLibraryItemId,
      'machineLibraryItemId',
      where,
    )
    if (item.isErr()) return item
    const plan = plainCopy(found.unwrap())
    const values = item.unwrap().values.toDTO()
    const old = plan.snapshots.find((s) => s.id === plan.machine)
    // the same machine again: kept, unless its controller's build changed since (DF1051)
    const build = item
      .unwrap()
      .controllerSettings.andThen(controllerBuild)
      .mapOr<ControllerBuild | undefined>(undefined, (b) => b)
    if (
      old?.kind === 'machine' &&
      old.libraryItemId === item.unwrap().id &&
      deepEqual(old.values, values) &&
      deepEqual(old.controllerBuild, build)
    )
      return Ok({})
    const snap = takeSnapshot(item.unwrap(), nextSnapshotId(plan, ctx.ids), nowIso(ctx))
    if (snap.isErr()) return Err(snap.unwrapErr().withContext(where))
    plan.snapshots = [...plan.snapshots.filter((s) => s.id !== plan.machine), snap.unwrap().toDTO()]
    plan.machine = snap.unwrap().id
    writePlan(draft, plan)
    return Ok({})
  },
})

const SetupArg = { ...PlanArg, setupId: PlanRecordIdSchema }

/**
 * Writes the plan's setups after a setup command (an emptied setup is removed); `plan.order` if
 * the new order adds an order violation. Doc: docs/modes/plan-v0.2.md#merge-split-reorder
 */
function writeSetups(
  draft: Draft<ProjectDoc>,
  plan: LoadedPlan,
  setups: SetupDTO[],
  path: string,
  where: string,
): AppResult<void> {
  const ok = checkNoNewOrderViolation(plan.setups, setups, plan.part, path, where)
  if (ok.isErr()) return ok
  const next = plainCopy(plan.dto)
  next.setups = plainCopy(setups.filter((x) => x.operations.length > 0))
  if (next.setups.length === 0) next.setups = plainCopy(setups.slice(0, 1))
  // alignment (S19): an aid stays in its setup's frame, and no point becomes `notYetCut`
  const aligned = checkAlignmentOrder(plan, next, draft.unitSystem, path, where)
  if (aligned.isErr()) return aligned
  writePlan(draft, next)
  return Ok(undefined)
}

/** Whether `now` is the pass `was`, for the same operations (a shared pass gained none). */
const samePlace = (was: PassDTO, now: PassDTO | undefined): boolean =>
  now?.id === was.id &&
  now.targets.length === was.targets.length &&
  was.targets.every((t, i) => now.targets[i]!.op === t.op)

/**
 * `plan.setup.update { passOrder }` (PW4, PW7): the setup's passes in the given order, which is
 * the machining order (PW7: an operation's passes may be apart, e.g. every pocket roughed before
 * any wall is finished). The list names every pass of the setup once; each operation keeps its own
 * passes' order (its cutting pass before its walls, then its floor: `wallsBeforeCut`); no pass
 * comes before a pass of an operation it starts from or chamfers (`dependency`); the operations
 * then follow the order of their first passes and the order rules hold (`plan.order`, as
 * `plan.operation.move`). 'byTool' is the default order (fewest tool changes, DF984: a pass with
 * its own tool may stand apart from its operation); 'byOperation' puts each operation's passes
 * together in the operations' order, separating the shared passes that keep them apart (DF1207).
 * `separate`: these shared passes split into one per operation (`separatePasses`).
 */
function applyPassOrder(
  draft: Draft<ProjectDoc>,
  planId: string,
  setupId: string,
  order: readonly string[] | 'byTool' | 'byOperation' | 'share' | { readonly separate: string[] },
  ctx: CommandContext,
  where: string,
): AppResult<void> {
  const loaded = loadedFor(draft, planId, where)
  if (loaded.isErr()) return loaded
  const plan = loaded.unwrap()
  const tiled = refuseTiled(plan.dto, [setupId], where)
  if (tiled.isErr()) return tiled
  const si = plan.setups.findIndex((x) => x.id === setupId)
  const setup = plan.setups[si]!
  // DF1130: the already-cut operations and all before them keep their places; the rest may move
  const isCut = cutTest(plan.dto.design.part)
  const held = heldPasses(setup, isCut)
  let operations: PlanOperationDTO[]
  let passes: PassDTO[]
  if (typeof order === 'object' && 'separate' in order) {
    const no = order.separate.findIndex((id) => !setup.passes.some((p) => p.id === id))
    if (no >= 0)
      return fail('input.malformed', `${order.separate[no]} is not a pass of this setup`, {
        issues: [{ path: ['separate', no], rule: 'unknownPass', message: 'no such pass' }],
        where,
      })
    operations = setup.operations
    passes = separatePasses(setup.passes, order.separate)
  } else if (order === 'byOperation') {
    operations = setup.operations
    // DF1207: a shared pass that keeps an operation's passes apart would leave them apart
    passes = byOperationOrder({
      ...setup,
      passes: separatePasses(setup.passes, sharedApart(setup.passes)),
    })
  } else if (order === 'share') {
    // PW8: "Share where safe": each pass joins the first earlier pass it may share
    operations = setup.operations
    const sameCut = sameCutOf(plan.dto)
    passes = shareWhereSafe(setup.passes, {
      sameCut,
      deps: operationDependencies(setup.operations, plan.part),
      beside: slopeNeighbours(plan.dto, setup.operations, plan.part),
    })
  } else if (order === 'byTool') {
    // DF984: the tools of the passes with their own count, and the tool the setup before ends with
    const before = toolBefore(plan.dto, si)
    const ordered = defaultOrderLeft(setup, plan.part, isCut, ctx.services.region2d, before)
    operations =
      ordered?.operations ??
      (held > 0
        ? setup.operations
        : defaultOrder(setup.operations, plan.part, ctx.services.region2d, before))
    passes =
      ordered?.passes ?? (held > 0 ? setup.passes : byOperationOrder({ ...setup, operations }))
  } else {
    const ids = setup.passes.map((p) => p.id)
    const missing = ids.filter((id) => !order.includes(id))
    const unknown = order.filter((id) => !ids.includes(id))
    const twice = order.filter((id, i) => order.indexOf(id) !== i)
    const depLabel = (id: string): string => {
      const op = setup.operations.find((o) => o.id === id)
      return op === undefined ? id : planOpLabel(plan.dto.design.part, op)
    }
    // a pass as Run's Passes list names it: its operation, and its name when it has several
    const passLabel = (p: PassDTO): string => {
      const id = p.targets[0]?.op ?? ''
      const op = setup.operations.find((o) => o.id === id)
      const kind = plan.dto.design.part.operations.find(
        (o) => o.id === op?.designOperationIds[0],
      )?.kind
      const own = setup.passes.filter((q) => q.enabled && q.targets[0]?.op === id).length
      const variant = passVariant(plan.dto.design.part, op?.designOperationIds ?? [])
      return own > 1 ? `${depLabel(id)} · ${passName(p.type, kind, variant)}` : depLabel(id)
    }
    if (missing.length + unknown.length + twice.length > 0) {
      const named = (id: string) => `${passLabel(setup.passes.find((p) => p.id === id)!)} (${id})`
      const issues = [
        ...unknown.map((id) => ({
          path: ['passOrder', order.indexOf(id)],
          rule: 'unknownPass',
          message: `${id} is not a pass of this setup`,
        })),
        ...[...new Set(twice)]
          .filter((id) => ids.includes(id))
          .map((id) => ({
            path: ['passOrder', order.lastIndexOf(id)],
            rule: 'duplicate',
            message: `${named(id)} is listed twice`,
          })),
        ...missing.map((id) => ({
          path: ['passOrder'],
          rule: 'missingPass',
          message: `${named(id)} is missing`,
          params: { passId: id },
        })),
      ]
      // DF1591: the message alone says which pass
      const more = issues.length > 1 ? ` (+ ${issues.length - 1} more)` : ''
      return fail(
        'input.malformed',
        `passOrder names each pass of the setup once: ${issues[0]!.message}${more}`,
        { issues, where },
      )
    }
    const list = order.map((id) => setup.passes.find((p) => p.id === id)!)
    // docs/modes/onion-skin.md#plan: nothing is cut after the skin passes
    const early = list.findIndex(
      (p, i) => p.type === 'skin' && list.slice(i + 1).some((q) => q.type !== 'skin'),
    )
    if (early >= 0)
      return refused(where, early, 'skinLast', 'the skin pass comes after every other pass', {
        first: passLabel(list.findLast((q) => q.type !== 'skin')!),
      })
    for (let i = 0; i < list.length; i++)
      if (!passTypesInOrder(list.slice(0, i + 1))) {
        // the pass placed after a later pass of its operation (its walls or floor)
        const p = list[i]!
        const later = list
          .slice(0, i)
          .find((q) => q.targets.some((t) => targetOf(p, t.op) !== undefined))
        const first = passLabel(p)
        const message =
          later === undefined
            ? `${first} comes before its operation’s walls and floor`
            : `${passLabel(later)} comes after ${first}`
        return refused(where, i, 'wallsBeforeCut', message, { first })
      }
    // PW7: no pass before every pass of an operation it starts from or chamfers
    const deps = operationDependencies(setup.operations, plan.part)
    for (const [i, p] of list.entries())
      for (const t of p.targets)
        for (const d of deps.get(t.op) ?? [])
          if (list.slice(i + 1).some((q) => q.type !== 'skin' && targetOf(q, d) !== undefined))
            return refused(
              where,
              i,
              'dependency',
              `${passLabel(p)} comes after every pass of ${depLabel(d)}`,
              { first: depLabel(d) },
            )
    // the operations in the order of their first pass
    operations = operationsByPasses(setup.operations, list)
    passes = list
  }
  if (held > 0) {
    const kept = orderedPasses(setup).slice(0, held)
    const cut = setup.operations.find(isCut)
    // a pass moved among them, or (PW8) one joined into them
    if (cut !== undefined && kept.some((p, i) => !samePlace(p, passes[i])))
      return cutLocked(plan.dto, cut, where)
  }
  const sameOps = operations.every((o, i) => o.id === setup.operations[i]!.id)
  const samePasses =
    passes.length === setup.passes.length && passes.every((p, i) => p.id === setup.passes[i]?.id)
  if (sameOps && samePasses) return Ok(undefined)
  const setups = plan.setups.map((x, i) =>
    i === si ? { ...x, operations, passes: plainCopy(passes) } : x,
  )
  return writeSetups(draft, plan, setups, 'passOrder', where)

  /** `params.first`: what must come first, for a short label (Plan's Pass order). */
  function refused(
    where: string,
    i: number,
    rule: string,
    message: string,
    params: { first: string },
  ): AppResult<never> {
    return fail('plan.pass', message, {
      issues: [{ path: ['passOrder', i], rule, message, params }],
      where,
    })
  }
}

/** A setup's passes by its operations' order, each operation's passes together. */
function byOperationOrder(setup: SetupDTO): PassDTO[] {
  const at = new Map(setup.operations.map((o, i) => [o.id, i]))
  const first = (p: PassDTO) =>
    Math.min(...p.targets.map((t) => at.get(t.op) ?? Number.MAX_SAFE_INTEGER))
  const rank = (p: PassDTO) => TYPE_RANK[p.type]
  return setup.passes
    .map((p, i) => ({ p, i }))
    .sort((a, b) => first(a.p) - first(b.p) || rank(a.p) - rank(b.p) || a.i - b.i)
    .map((x) => x.p)
}

/** DF945: a stickout entered for tool copy `toolId` (null: the recommended one), checked. */
function parseStickout(
  plan: PlanDTO,
  toolId: string,
  text: string | null,
  units: UnitSystem,
  path: (string | number)[],
  where: string,
): AppResult<LengthDTO | undefined> {
  if (text === null) return Ok(undefined)
  const q = Quantity.parse(text, fieldContext('length', units))
  if (q.isErr())
    return Err(
      q
        .unwrapErr()
        .prefixIssues(...path)
        .withContext(where),
    )
  // from the draft: the copy may have joined the plan in this very edit
  const values = (id: string | undefined) => {
    const dto = plan.snapshots.find((s) => s.id === id)
    return dto === undefined
      ? undefined
      : Snapshot.fromDTO(plainCopy(dto)).mapOr<Snapshot['values'] | undefined>(
          undefined,
          (s) => s.values,
        )
  }
  const tool = values(toolId)
  const machine = values(plan.machine)
  const issue = stickoutIssue(
    q.unwrap().canonical,
    tool instanceof Tool ? tool : undefined,
    machine instanceof Machine ? Some(machine) : None,
    path,
  )
  return issue === undefined ? Ok(lengthDTO(q.unwrap())) : invalid([issue], where)
}

/**
 * DF831: `zeroTool` and `zeroStickout` of `plan.setup.update` (docs/modes/laser-passes.md#a-setup-that-mills-nothing-df831).
 * Absent, the laser's leg takes Z0. A library tool takes a copy; a stickout needs a tool; another
 * tool drops the stickout set for the one before; null goes back to the leg.
 */
function setZeroTool(
  draft: Draft<ProjectDoc>,
  args: {
    planId: string
    setupId: string
    zeroTool?: string | null | undefined
    zeroStickout?: string | null | undefined
  },
  ctx: CommandContext,
  where: string,
): AppResult<void> {
  const plan = draft.plans[args.planId]! as PlanDTO
  const target = plan.setups.find((s) => s.id === args.setupId)!
  const units = draft.unitSystem
  let tool = args.zeroTool === null ? undefined : target.zeroTool?.tool
  let stickout = args.zeroTool === null ? undefined : target.zeroTool?.stickout
  if (typeof args.zeroTool === 'string') {
    const copy = plan.snapshots.some((x) => x.kind === 'tool' && x.id === args.zeroTool)
    let id = args.zeroTool
    if (!copy) {
      const item = libraryItem(ctx, 'tool', args.zeroTool, 'zeroTool', where)
      if (item.isErr()) return item
      const taken = toolCopyOf(plan, item.unwrap(), buildContext(ctx, units))
      if (taken.isErr()) return Err(taken.unwrapErr().withContext(where))
      id = taken.unwrap()
    }
    if (id !== tool) stickout = setStickoutOf(plan, id)
    tool = id
  }
  if (args.zeroStickout === null) stickout = undefined
  else if (args.zeroStickout !== undefined) {
    // the leg (no zeroTool) has no stickout: it holds the module at its focus
    if (tool === undefined)
      return invalid(
        [{ path: ['zeroStickout'], rule: 'noTool', message: 'choose the tool first (zeroTool)' }],
        where,
      )
    const set = parseStickout(plan, tool, args.zeroStickout, units, ['zeroStickout'], where)
    if (set.isErr()) return set
    stickout = set.unwrap()
  }
  if (tool === undefined) delete target.zeroTool
  else {
    target.zeroTool = { tool, ...(stickout === undefined ? {} : { stickout }) }
    // DF945: one stickout per tool, also where the same copy mills
    if (args.zeroStickout !== undefined) setToolStickout(plan, tool, stickout)
  }
  pruneSnapshots(plan)
  return Ok(undefined)
}

function pastSetupEnd(setup: SetupDTO, index: number, where: string): AppResult<never> {
  const max = setup.operations.length - index
  return fail('input.malformed', 'count runs past the end of the setup', {
    issues: [
      { path: ['count'], rule: 'range', message: `must be at most ${max}`, params: { max } },
    ],
    where,
  })
}

function pastEnd(max: number, where: string): AppResult<never> {
  return fail('input.malformed', 'toIndex is past the end of the list', {
    issues: [
      { path: ['toIndex'], rule: 'range', message: `must be at most ${max}`, params: { max } },
    ],
    where,
  })
}

const setupUpdate = defineCommand({
  kind: 'document',
  name: 'plan.setup.update',
  summary:
    'Rename/rotate setup; its work zero, stock placement, safe heights, links, clamp height.',
  title: () => 'Update setup',
  machine: false,
  args: z.object({
    ...SetupArg,
    name: z.string().min(1).max(NAME_MAX).optional(),
    rotation: z.literal(SETUP_ROTATIONS).optional().describe('° about spindle axis'),
    clearanceHeight: Src.optional().describe(
      "Up from stock top; > retractHeight; 'auto' follows workholding",
    ),
    retractHeight: Src.optional().describe("Up from operation's on surface; > 0"),
    retraction: z.enum(RETRACTIONS).optional().describe('full: links at clearance'),
    clampHeight: Src.nullable().optional().describe('Above stock top; null = unknown'),
    moduleOff: z.boolean().optional().describe('Laser module off while milling'),
    zeroTool: z
      .string()
      .min(1)
      .max(MAX_SOURCE_LENGTH)
      .nullable()
      .optional()
      .describe('Laser-only: Z0 tool (copy/library id); null = laser leg'),
    zeroStickout: Src.nullable().optional().describe('null = recommended'),
    zero: SetupZeroArgSchema.optional().describe(
      '[x, y] from up face front-left corner, a point or part corner; null = corner',
    ),
    tiling: TilingArgSchema.nullable()
      .optional()
      .describe('Tile along X or Y (stock past travel); null = untile'),
    placement: PlacementArgSchema.optional().describe(
      'Stock corner from travel left/front ends; null = anywhere',
    ),
    fixture: z.enum(TILT_FIXTURES).optional().describe('Tilted: what holds angle (default wedge)'),
    fixtureHeight: Src.nullable()
      .optional()
      .describe('Tilted: fixture under stock; null = unknown'),
    passOrder: z
      .union([
        // (no pass left out: `applyPassOrder`)
        z.array(z.string().min(1).max(200)),
        z.enum(['byTool', 'byOperation', 'share']),
      ])
      .optional()
      .describe("All its pass ids in new order; 'share' joins where safe"),
    separate: z.array(z.string()).optional().describe('Shared passes to split'),
  }),
  result: z.object({ setupIds: z.array(PlanRecordIdSchema).optional() }),
  run(draft, args, ctx) {
    const where = 'plan.setup.update'
    const found = planFor(draft, args.planId, where)
    if (found.isErr()) return found
    const setup = found.unwrap().setups.find((s) => s.id === args.setupId)
    if (setup === undefined) return unknownSetup(args.setupId, 'setupId', where)
    // PW4: reorders the setup's operations by their passes (docs: proposal § Implementation (PW4))
    if (args.passOrder !== undefined) {
      const ordered = applyPassOrder(draft, args.planId, args.setupId, args.passOrder, ctx, where)
      if (ordered.isErr()) return ordered
    }
    if (args.separate !== undefined) {
      const order = { separate: args.separate }
      const apart = applyPassOrder(draft, args.planId, args.setupId, order, ctx, where)
      if (apart.isErr()) return apart
    }
    const ctxL = fieldContext('length', draft.unitSystem)
    // WH-C: 'auto' restores the default, raised to the workholding's top + margin
    const auto = args.clearanceHeight?.trim().toLowerCase() === 'auto'
    const parse = (key: 'clearanceHeight' | 'retractHeight') => {
      const src = args[key]
      if (key === 'clearanceHeight' && auto)
        return Quantity.fromDTO(defaultClearance(draft.unitSystem))
      return src === undefined
        ? Quantity.fromDTO(setup[key])
        : Quantity.parse(src, ctxL).mapErr((e) => e.prefixIssues(key))
    }
    const both = collect([parse('clearanceHeight'), parse('retractHeight')])
    if (both.isErr()) return Err(both.unwrapErr().withContext(where))
    const [clearance, retract] = both.unwrap() as [Quantity, Quantity]
    const clamp =
      args.clampHeight === undefined || args.clampHeight === null
        ? undefined
        : Quantity.parse(args.clampHeight, ctxL).mapErr((e) => e.prefixIssues('clampHeight'))
    if (clamp?.isErr()) return Err(clamp.unwrapErr().withContext(where))
    // SM-10d: the fixture's height under a tilted stock
    const fixtureHeight =
      args.fixtureHeight === undefined || args.fixtureHeight === null
        ? undefined
        : Quantity.parse(args.fixtureHeight, ctxL).mapErr((e) => e.prefixIssues('fixtureHeight'))
    if (fixtureHeight?.isErr()) return Err(fixtureHeight.unwrapErr().withContext(where))
    const issues: Issue[] = []
    if (clamp !== undefined && clamp.unwrap().canonical < 0)
      issues.push({ path: ['clampHeight'], rule: 'nonNegative', message: 'must be ≥ 0' })
    if (fixtureHeight !== undefined && fixtureHeight.unwrap().canonical < 0)
      issues.push({ path: ['fixtureHeight'], rule: 'nonNegative', message: 'must be ≥ 0' })
    if (retract.canonical <= 0)
      issues.push({ path: ['retractHeight'], rule: 'positive', message: 'must be > 0' })
    if (clearance.canonical <= retract.canonical)
      issues.push({
        path: ['clearanceHeight'],
        rule: 'aboveRetract',
        message: 'must be greater than the retract height',
      })
    if (issues.length > 0) return invalid(issues, where)
    const target = draft.plans[args.planId]!.setups.find((s) => s.id === args.setupId)!
    if (args.clearanceHeight !== undefined) {
      target.clearanceHeight = lengthDTO(clearance)
      if (auto) delete target.clearanceHeightSet
      else target.clearanceHeightSet = true
    }
    // SM-10c: the fixture of a tilted setup (docs/architecture/stock-model.md#sm-10c-implemented)
    if (args.fixture !== undefined) {
      if (target.plane === undefined)
        return invalid(
          [
            {
              path: ['fixture'],
              rule: 'fixtureNeedsPlane',
              message: 'only a tilted setup has a fixture',
            },
          ],
          where,
        )
      target.fixture = args.fixture
    }
    if (args.fixtureHeight !== undefined) {
      if (target.plane === undefined)
        return invalid(
          [
            {
              path: ['fixtureHeight'],
              rule: 'fixtureNeedsPlane',
              message: 'only a tilted setup has a fixture',
            },
          ],
          where,
        )
      if (fixtureHeight === undefined) delete target.fixtureHeight
      else target.fixtureHeight = lengthDTO(fixtureHeight.unwrap())
    }
    if (args.retractHeight !== undefined) target.retractHeight = lengthDTO(retract)
    // DF64: `minimum` and an unknown clamp height are stored as absent
    if (args.retraction === 'minimum') delete target.retraction
    else if (args.retraction !== undefined) target.retraction = args.retraction
    if (args.clampHeight === null) delete target.clampHeight
    else if (clamp !== undefined) target.clampHeight = lengthDTO(clamp.unwrap())
    // DF832: mounted is stored as absent
    if (args.moduleOff === false) delete target.moduleOff
    else if (args.moduleOff === true) target.moduleOff = true
    // DF831: the tool that takes Z0 in a setup that mills nothing
    if (args.zeroTool !== undefined || args.zeroStickout !== undefined) {
      const set = setZeroTool(draft, args, ctx, where)
      if (set.isErr()) return set
    }
    if (args.name !== undefined && args.name !== target.name) target.name = args.name
    // 0° is stored as absent (v0.1 records)
    if (args.rotation === 0) delete target.rotation
    else if (args.rotation !== undefined) target.rotation = args.rotation
    // alignment phase 1: docs/modes/alignment.md#setup-work-zero-q61
    if (args.zero !== undefined) {
      const z = applySetupZero(
        draft,
        args.planId,
        args.setupId,
        args.zero,
        where,
        ctx.services.region2d,
      )
      if (z.isErr()) return z
    }
    // hardening DF198: docs/modes/stock-placement.md#agent-api
    if (args.placement !== undefined) {
      const p = applyPlacement(draft, args.planId, args.setupId, args.placement, where)
      if (p.isErr()) return p
    }
    // tiling (DF184): docs/modes/tiling.md#agent-api
    if (args.tiling !== undefined) {
      const loaded = loadPlanDTO(draft.plans[args.planId]!, draft.unitSystem, where)
      if (loaded.isErr()) return loaded
      const t = applyTiling(
        loaded.unwrap(),
        args.setupId,
        args.tiling,
        buildContext(ctx, draft.unitSystem),
        where,
      )
      if (t.isErr()) return t
      writePlan(draft, t.unwrap().plan)
      return Ok({ setupIds: t.unwrap().setupIds })
    }
    return Ok({})
  },
})

const setupSplit = defineCommand({
  kind: 'document',
  name: 'plan.setup.split',
  summary:
    'Move plan operations of a setup into a new setup of the same direction right after it (e.g. rough top, flip, finish top later).',
  title: () => 'Split setup',
  machine: false,
  args: z.object({
    ...SetupArg,
    planOperationIds: z.array(PlanRecordIdSchema).min(1).describe('Operations to move'),
    name: z.string().min(1).max(NAME_MAX).optional().describe('Default e.g. "Top 2"'),
  }),
  result: z.object({ setupId: PlanRecordIdSchema }),
  run(draft, args, ctx) {
    const where = 'plan.setup.split'
    const loaded = loadedFor(draft, args.planId, where)
    if (loaded.isErr()) return loaded
    const plan = loaded.unwrap()
    const tiled = refuseTiled(plan.dto, [args.setupId], where)
    if (tiled.isErr()) return tiled
    // DF135: already-cut operations keep their place (docs/modes/cut-state.md)
    const cut = firstCut(plan.dto, args.planOperationIds)
    if (cut !== undefined) return cutLocked(plan.dto, cut, where)
    const setups = splitSetup(plan.dto, args, ctx.ids, where)
    if (setups.isErr()) return setups
    const created = setups.unwrap()[plan.setups.findIndex((x) => x.id === args.setupId) + 1]!
    const written = writeSetups(draft, plan, setups.unwrap(), 'planOperationIds', where)
    return written.isErr() ? written : Ok({ setupId: created.id })
  },
})

const setupMerge = defineCommand({
  kind: 'document',
  name: 'plan.setup.merge',
  summary:
    'Join setups of the same direction into the first in machining order; different directions fail with plan.setup.',
  title: () => 'Merge setups',
  machine: false,
  args: z.object({ ...PlanArg, setupIds: z.array(PlanRecordIdSchema).min(2) }),
  result: z.object({ setupId: PlanRecordIdSchema }),
  run(draft, args) {
    const where = 'plan.setup.merge'
    const loaded = loadedFor(draft, args.planId, where)
    if (loaded.isErr()) return loaded
    const plan = loaded.unwrap()
    // DF135: a setup with already-cut operations keeps its order
    const cut = firstCut(
      plan.dto,
      plan.setups
        .filter((x) => args.setupIds.includes(x.id))
        .flatMap((x) => x.operations.map((o) => o.id)),
    )
    if (cut !== undefined) return cutLocked(plan.dto, cut, where)
    const tiled = refuseTiled(plan.dto, args.setupIds, where)
    if (tiled.isErr()) return tiled
    const setups = mergeSetups(plan.dto, args.setupIds, where)
    if (setups.isErr()) return setups
    const into = setups.unwrap().find((x) => args.setupIds.includes(x.id))!
    const written = writeSetups(draft, plan, setups.unwrap(), 'setupIds', where)
    return written.isErr() ? written : Ok({ setupId: into.id })
  },
})

const setupMove = defineCommand({
  kind: 'document',
  name: 'plan.setup.move',
  summary:
    'Move a setup in the order; operations must stay after the ones whose surfaces they start from.',
  title: () => 'Move setup',
  machine: false,
  args: z.object({
    ...SetupArg,
    toIndex: z.number().int().min(0).describe('New 0-based position'),
  }),
  result: Empty,
  run(draft, args) {
    const where = 'plan.setup.move'
    const loaded = loadedFor(draft, args.planId, where)
    if (loaded.isErr()) return loaded
    const plan = loaded.unwrap()
    const from = plan.setups.findIndex((x) => x.id === args.setupId)
    if (from < 0) return unknownSetup(args.setupId, 'setupId', where)
    if (args.toIndex >= plan.setups.length) return pastEnd(plan.setups.length - 1, where)
    if (from === args.toIndex) return Ok({})
    const cut = firstCut(
      plan.dto,
      plan.setups[from]!.operations.map((o) => o.id),
    )
    if (cut !== undefined) return cutLocked(plan.dto, cut, where)
    const setups = [...plan.setups]
    const [moved] = setups.splice(from, 1)
    setups.splice(args.toIndex, 0, moved!)
    const written = writeSetups(draft, plan, setups, 'toIndex', where)
    return written.isErr() ? written : Ok({})
  },
})

const PlanOpArg = { ...PlanArg, planOperationId: PlanRecordIdSchema }

const ZRefArgSchema = z.object({
  surface: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe('stock.top or <operation id>.floor (toolRuns[].zRef.candidates)'),
  at: z.tuple([Src, Src]).optional().describe('Touch-off spot X, Y in setup WCS'),
  manual: z
    .boolean()
    .optional()
    .describe(
      'true: touch off there although the rules reject it (toolRuns pickable); absent keeps it for the same surface',
    ),
})

/**
 * The Z reference to store for the tool run that `runId` starts, `current` being the one it has:
 * undefined = the default. An unknown surface id is an issue here, the rest (eligibility, spot) is
 * reported by the plan.zRef findings (docs/modes/z-reference.md#agent-api-compact).
 */
function editedZRef(
  plan: LoadedPlan,
  runId: string,
  current: ZRefDTO | undefined,
  arg: z.output<typeof ZRefArgSchema> | null,
  units: UnitSystem,
  ctx: CommandContext,
  where: string,
): AppResult<{ zRef: ZRefDTO | undefined; issues: Issue[] }> {
  if (arg === null) return Ok({ zRef: undefined, issues: [] })
  const issues: Issue[] = []
  // DF195: a floor named by its plan operation is stored as its design operation's floor
  let surface = arg.surface === undefined ? undefined : storedSurfaceId(plan, arg.surface)
  if (surface !== undefined && !knownSurfaceId(plan, surface)) {
    // DF1131: the runs and their surfaces are the machined plan's, a roughing pass's floor too
    const loaded = loadPlanDTO(machiningDTO({ ...plan.dto }), units, where)
    if (loaded.isErr()) return loaded
    const view = loaded.unwrap()
    surface = storedSurfaceId(view, surface)
    if (!knownSurfaceId(view, surface)) {
      // DF195: the run's eligible surfaces, so the caller can choose without another query
      const offered =
        planZReferences(view, ctx.services.region2d)
          .find((r) => r.planOperationId === runId)
          ?.candidates.map((c) => c.surface) ?? []
      issues.push({
        path: ['zRef', 'surface'],
        rule: 'unknownSurface',
        message:
          "no such surface: the setup's stock face (stock.top …) or <operation id>.floor" +
          (offered.length === 0 ? '' : `; this tool run can touch off on ${offered.join(', ')}`),
      })
    }
  }
  let spot: [number, number] | undefined
  if (arg.at !== undefined) {
    const both = collect(
      arg.at.map((src, k) =>
        Quantity.parse(src, fieldContext('length', units)).mapErr((e) =>
          e.prefixIssues('zRef', 'at', k),
        ),
      ),
    )
    if (both.isErr()) return Err(both.unwrapErr().withContext(where))
    const [x, y] = both.unwrap().map((q) => q.canonical)
    spot = [x!, y!]
  }
  // DF670: a confirmed choice stays confirmed while its surface stays (a moved spot)
  const manual = arg.manual ?? (current?.manual === true && current.surface === surface)
  if (surface === undefined && spot === undefined && !manual) return Ok({ zRef: undefined, issues })
  return Ok({
    zRef: {
      ...(surface === undefined ? {} : { surface }),
      ...(spot === undefined ? {} : { at: spot }),
      ...(manual ? { manual: true as const } : {}),
    },
    issues,
  })
}

/**
 * DF1131: `plan.operation.update { zRef }` of a tool run that a pass with its own tool starts:
 * `id` is its machining-view operation (`<op>_slope`), the choice is stored on the pass's target.
 * Undefined when `id` is no such operation of the plan as it is machined.
 */
function updatePassZRef(
  draft: Draft<ProjectDoc>,
  plan: LoadedPlan,
  id: string,
  arg: z.output<typeof ZRefArgSchema> | null,
  ctx: CommandContext,
  where: string,
): AppResult<void> | undefined {
  const own = ownPassToChange(plan.dto, id, where)
  if (own.isErr()) return Err(own.unwrapErr())
  const found = own.unwrap()
  if (found === undefined) return undefined
  const { setup, pass, op } = found
  const target = pass.targets.find((t) => t.op === op.id)!
  const z = editedZRef(plan, id, target.zRef, arg, draft.unitSystem, ctx, where)
  if (z.isErr()) return Err(z.unwrapErr())
  const { zRef, issues } = z.unwrap()
  if (issues.length > 0) return invalid(issues, where)
  const to = draft.plans[plan.dto.id]!.setups.find((s) => s.id === setup.id)!
    .passes.find((p) => p.id === pass.id)!
    .targets.find((t) => t.op === op.id)!
  if (zRef === undefined) delete to.zRef
  else if (!deepEqual(to.zRef, zRef)) to.zRef = zRef
  return Ok(undefined)
}

export const operationUpdate = defineCommand({
  kind: 'document',
  name: 'plan.operation.update',
  summary:
    "Change a plan operation's passes (parameters, feeds and speeds, preset or auto mode, locks; separate, join or remove), stickout, or its tool run's Z reference.",
  title: () => 'Update plan operation',
  machine: false,
  args: z.object({
    ...PlanOpArg,
    passes: z.array(PassArgSchema).optional().describe('Edits, in order'),
    stickout: Src.nullable().optional().describe('Its tool’s, plan-wide; null = recommended'),
    zRef: ZRefArgSchema.nullable()
      .optional()
      .describe(
        'Z reference of the run it starts (plan_get toolRuns[], <id>_slope too); no surface = default, spot moved; null = default',
      ),
    // PW9: the drawing's dimension positions (layout only, docs/plans/proposal-plan-workbench.md#implementation-pw9)
    drawing: z
      .record(z.string().max(DRAWING_KEY_MAX), z.tuple([z.number(), z.number()]).nullable())
      .optional()
      .describe('Drawing: [dx, dy] mm by <passId>.<dimKey>; null removes'),
  }),
  result: z.object({
    presetsDropped: z
      .array(z.object({ passId: z.string(), preset: z.string() }))
      .optional()
      .describe('AC6: adaptive presets removed from passes that no longer clear adaptively'),
  }),
  run(draft, args, ctx) {
    const where = 'plan.operation.update'
    const loaded = loadedFor(draft, args.planId, where)
    if (loaded.isErr()) return loaded
    const plan = loaded.unwrap()
    const index = findPlanOperation(plan, args.planOperationId, where)
    if (index.isErr()) {
      // DF1131: the run of a pass with its own tool; its passes and stickout are its operation's
      const only =
        args.passes === undefined && args.stickout === undefined && args.drawing === undefined
      const own =
        only && args.zRef !== undefined
          ? updatePassZRef(draft, plan, args.planOperationId, args.zRef, ctx, where)
          : undefined
      if (own === undefined) return index
      return own.isErr() ? Err(own.unwrapErr()) : Ok({})
    }
    // PW9: the drawing's layout is no machining input, so a cut operation's drawing may change
    const layoutOnly =
      args.drawing !== undefined &&
      args.passes === undefined &&
      args.stickout === undefined &&
      args.zRef === undefined
    // a profile cut to its skin: what is left to cut, its skin pass, may change
    const standing = standingSkins(plan.dto.design.part)
    const skinOnly =
      args.passes !== undefined &&
      args.stickout === undefined &&
      args.zRef === undefined &&
      index.unwrap().op.designOperationIds.some((d) => standing.has(d)) &&
      args.passes.every((a) => {
        const named = plan.setups.flatMap((x) => x.passes).find((p) => p.id === a.id)
        return (a.id === undefined ? a.type : named?.type) === 'skin'
      })
    if (!layoutOnly && !skinOnly && cutIds(plan.dto).has(args.planOperationId))
      return cutLocked(plan.dto, index.unwrap().op, where)
    // DF1187: a pass marked as cut is locked; only its mark changes
    const locked = lockedCutPass(plan.dto, index.unwrap().op, args.passes ?? [])
    if (locked !== undefined) return cutPassLocked(plan.dto, locked, where)
    const units = draft.unitSystem
    const op: PlanOperationDTO = plainCopy(index.unwrap().op)
    const first = evaluateOperation(plan, op)
    const kind = first.kind
    // DF1338: a groove's chamfer has a stepdown
    const oneSided = first.ops.some((o) => o.kind === 'chamfer' && o.edgeSide.isSome())
    const tool = op.tool === undefined ? undefined : plan.tools.get(op.tool)
    const issues: Issue[] = []
    const parsed: AppResult<unknown>[] = []
    const argPasses = args.passes ?? []
    // the strategy keys of the entries' params and overrides, with their issue paths
    const entered = argPasses.flatMap((a, i) =>
      (['params', 'override'] as const).flatMap((part) =>
        Object.entries(a[part] ?? {}).map(([k, v]) => ({ k, v, path: ['passes', i, part, k] })),
      ),
    )
    // DF83: a witness mark's cut is fixed (one plunge or line at the depth of its Ø, S14), and a
    // registration hole's breakthrough is its spoilboardDepth: both are set with plan.aid.set
    if (op.aid !== undefined) {
      const aid = op.aid
      const fixed = entered.filter(
        (e) => (aid.kind === 'witnessMark' && !isLaserMark(op)) || e.k === 'breakthrough',
      )
      if (fixed.length > 0)
        return fail(
          'plan.aid',
          aid.kind === 'witnessMark'
            ? "a witness mark's cut is fixed: set its markDiameter or markDepth with plan.aid.set"
            : "a registration hole's depth below the stock is its spoilboardDepth (plan.aid.set)",
          {
            where,
            issues: fixed.map((e) => ({
              path: e.path,
              rule: 'aidParameter',
              message: 'set with plan.aid.set',
            })),
          },
        )
    }
    // DF234 LZ4: a laser mark has no tool, so nothing of a tool's
    if (isLaserMark(op)) {
      const paths = [
        ...(args.stickout == null ? [] : [['stickout']]),
        ...(args.zRef == null ? [] : [['zRef']]),
        ...argPasses.flatMap((a, i) => (a.feeds === undefined ? [] : [['passes', i, 'feeds']])),
      ]
      if (paths.length > 0)
        return fail('plan.aid', 'a laser mark has no tool, feeds or Z reference of its own', {
          where,
          issues: paths.map((path) => ({
            path,
            rule: 'laserMark',
            message: 'set its power, speed and passes (passes[].params)',
          })),
        })
    }
    // DF122: a roughing pocket's wall margin is its owner's roughing setting (design), and it
    // has no finishing pass (docs/modes/roughing.md#stock-to-leave-wall-and-floor)
    const finishing = entered.filter(
      (e) => (e.k === 'finishAllowance' || e.k === 'finishStepdown') && typeof e.v === 'string',
    )
    if (
      finishing.length > 0 &&
      first.ops.some((o) => (o.kind === 'pocket' || o.kind === 'profile') && o.roughing === true)
    )
      return fail('input.malformed', 'a roughing pocket has no finishing pass', {
        issues: finishing.map((e) => ({
          path: e.path,
          rule: 'notForRoughing',
          message: "not for a roughing pass: set its owner's roughing wall in the design",
        })),
        where,
      })
    // PW4: the values live in the setup's passes; the edits work on a copy of them
    const passSetup = passSetupOf(plan.dto, op)
    const passSetupIndex = passSetup === undefined ? -1 : plan.dto.setups.indexOf(passSetup)
    const others = new Map(plan.operations.map((o) => [o.id, o]))
    const edits = editPasses(
      plan.dto,
      op,
      kind,
      passSetup?.passes ?? [],
      argPasses,
      units,
      (id) => {
        const o = others.get(id)
        return (
          o !== undefined &&
          o.aid === undefined &&
          o.tool === op.tool &&
          evaluateOperation(plan, o).kind === kind
        )
      },
      where,
      passSetup === undefined ? undefined : operationDependencies(passSetup.operations, plan.part),
      passSetup === undefined || !argPasses.some((a) => a.join !== undefined)
        ? undefined
        : slopeNeighbours(plan.dto, passSetup.operations, plan.part),
    )
    if (edits.isErr()) return edits
    const { passes: work, feeds: feedEdits } = edits.unwrap()
    // PW12: a preset's params join the edited keys (their strategy checks)
    const keys = new Map(edits.unwrap().keys)
    const view: PlanDTO = {
      ...plan.dto,
      setups: plan.dto.setups.map((s, si) => (si === passSetupIndex ? { ...s, passes: work } : s)),
    }
    const now = (): EvaluatedOperation => ({ ...op, settings: settingsOf(view, op) })
    if (args.stickout === null) delete op.stickout
    else if (args.stickout !== undefined) {
      const q = Quantity.parse(args.stickout, fieldContext('length', units)).mapErr((e) =>
        e.prefixIssues('stickout'),
      )
      parsed.push(q)
      q.map((v) => {
        op.stickout = lengthDTO(v)
        const issue = stickoutIssue(v.canonical, tool, plan.machine, ['stickout'])
        if (issue !== undefined) issues.push(issue)
      })
    }
    const contexts = parseContexts(units)
    // the feeds inputs of a cutting pass being edited (overrides present while editing)
    const feedsOf = (passId: string): EditedFeeds => {
      const p = work.find((x) => x.id === passId)!
      const f = { ...p.feeds, overrides: { ...p.feeds?.overrides } } as EditedFeeds
      p.feeds = f
      return f
    }
    for (const { index: ai, passId, feeds: fa } of feedEdits) {
      const at = (...path: (string | number)[]) => ['passes', ai, 'feeds', ...path]
      const f = feedsOf(passId)
      const edited = work.find((x) => x.id === passId)!
      // DF959: a pass of its own tool is checked against that tool, never the cutting pass's; one
      // chosen in the same edit is not resolved yet (the plan's findings check it)
      const cutter = !hasOwnTool(edited)
        ? tool
        : argPasses[ai]?.tool !== undefined
          ? undefined
          : edited.tool !== undefined
            ? plan.tools.get(edited.tool)
            : edited.type === 'skin'
              ? tool
              : undefined
      const both = [
        typeof fa.preset === 'string',
        typeof fa.presetName === 'string',
        fa.auto === true,
      ].filter(Boolean).length
      if (both > 1 && typeof fa.preset === 'string')
        return fail(
          'input.malformed',
          'a cutting preset, a tool preset and auto mode exclude each other',
          {
            issues: [
              {
                path: at('preset'),
                rule: 'autoAndPreset',
                message: 'pass one of preset, presetName, auto',
              },
            ],
            where,
          },
        )
      if (fa.auto === true && typeof fa.presetName === 'string')
        return fail('input.malformed', 'auto mode and a cutting preset exclude each other', {
          issues: [{ path: at('auto'), rule: 'autoAndPreset', message: 'pass auto or presetName' }],
          where,
        })
      if (fa.auto === true) {
        f.auto = true
        delete f.presetName
        delete f.preset
      } else if (fa.auto === false) {
        // leaving auto mode clears the locks; entered values stay
        delete f.auto
        delete f.locked
      }
      // PW11: the pass's feeds level (absent: the machine's default)
      if (fa.level === null) delete f.level
      else if (fa.level !== undefined) f.level = fa.level
      // AC3: the load (the slider); a level chosen without one snaps to its stop
      if (fa.load === null || (fa.load === undefined && fa.level !== undefined)) delete f.load
      else if (fa.load !== undefined) f.load = snapLoad(fa.load)
      if (fa.presetName === null) delete f.presetName
      else if (fa.presetName !== undefined) {
        // DF863: a pass of its own tool takes that tool's presets
        const own = work.find((x) => x.id === passId)!
        const passTool = hasOwnTool(own) && own.tool !== undefined ? plan.tools.get(own.tool) : tool
        if (passTool === undefined || !passTool.presets.some((p) => p.name === fa.presetName))
          return fail('input.malformed', `the tool has no preset "${fa.presetName}"`, {
            issues: [{ path: at('presetName'), rule: 'unknownPreset', message: 'no such preset' }],
            where,
          })
        f.presetName = fa.presetName
        delete f.preset
        delete f.auto
        delete f.locked
      }
      // PW12: a cutting preset, its values copied into the pass (docs/plans/proposal-plan-workbench.md#implementation-pw12)
      if (fa.preset === null) delete f.preset
      else if (fa.preset !== undefined) {
        const pass = work.find((x) => x.id === passId)!
        const found = findPreset(fa.preset, ctx.services.library?.lookup)
        if (found === undefined)
          return fail('input.malformed', `no cutting preset "${fa.preset}"`, {
            issues: [
              {
                path: at('preset'),
                rule: 'unknownPreset',
                message:
                  'no such cutting preset (library_cuttingPreset_list; a tool preset is presetName)',
              },
            ],
            where,
          })
        // PW15: a decorative pass's preset is for its own tool, as a roughing pass's
        const passTool = hasOwnTool(pass)
          ? pass.tool === undefined
            ? // a skin pass without a tool of its own takes the profile's
              pass.type === 'skin'
              ? tool
              : undefined
            : plan.tools.get(pass.tool)
          : tool
        if (passTool === undefined)
          return fail('input.malformed', 'the pass has no tool', {
            issues: [{ path: at('preset'), rule: 'noTool', message: 'assign a tool first' }],
            where,
          })
        const applied = applyPreset(
          found,
          {
            passType: pass.type,
            kind,
            tool: passTool,
            machine: plan.machine.map(machineLimits),
            units,
            allowedParams: fieldsOf(pass.type, kind),
          },
          at('preset'),
          where,
        )
        if (applied.isErr()) return applied
        const { preset, params } = applied.unwrap()
        f.preset = preset
        if (isCutType(pass.type) || ownsTool(pass.type)) {
          delete f.presetName
          delete f.auto
          delete f.locked
        }
        if (Object.keys(params).length > 0) {
          const r = applyStrategyArgs(kind, pass.params, params, units).mapErr((e) =>
            e
              .mapIssues((x) => ({ ...x, path: at('preset', ...x.path.slice(1)) }))
              .withContext(where),
          )
          if (r.isErr()) return r
          pass.params = r.unwrap()
          for (const k of Object.keys(params)) if (!keys.has(k)) keys.set(k, ai)
        }
      }
      for (const field of FEED_FIELDS) {
        const src = fa.overrides?.[field]
        if (src === undefined) continue
        if (src === null) {
          delete f.overrides[field]
          unlock(f, field)
          continue
        }
        if (!feedFieldsOf(kind, edited.type, oneSided).includes(field)) {
          issues.push({
            path: at('overrides', field),
            rule: 'notForKind',
            message:
              kind === 'chamfer'
                ? "a chamfer's cutting pass has no stepdown/stepover; its rough pass has"
                : `${kind} has no stepdown/stepover (see the pass parameters)`,
          })
          continue
        }
        const q = Quantity.parse(src, contexts[field]).mapErr((e) =>
          e.prefixIssues(...at('overrides', field)),
        )
        parsed.push(q)
        q.map((v) => {
          f.overrides[field] = v.toDTO() as never // kind fixed by parseContexts
          if (v.canonical <= 0)
            issues.push({ path: at('overrides', field), rule: 'positive', message: 'must be > 0' })
          if (cutter === undefined) return
          const D = cutter.diameter.canonical
          if (field === 'stepover') {
            const max = kind === 'profile' ? D : 0.9 * D
            if (v.canonical > max)
              issues.push({
                path: at('overrides', field),
                rule: 'stepoverMax',
                message: `must be at most ${kind === 'profile' ? 'D' : '0.9 D'}`,
                params: { max },
              })
          }
          if (
            field === 'stepdown' &&
            kind !== 'facing' &&
            v.canonical > cutter.fluteLength.canonical
          )
            issues.push({
              path: at('overrides', field),
              rule: 'fluteLength',
              message: 'must be at most the flute length',
              params: { max: cutter.fluteLength.canonical },
            })
        })
      }
    }
    const all = collect(parsed)
    if (all.isErr()) return Err(all.unwrapErr().withContext(where))
    if (keys.size > 0) {
      const e = evaluateOperation(plan, now())
      const stored = settingsOf(view, op).strategy
      const sctx = {
        ops: e.ops,
        allOps: plan.part.operations,
        stock: plan.stock,
        planes: plan.part.planes,
        units,
        tool: e.tool,
        preset: e.preset,
        ...(settingsOf(view, op).floor === true ? { floor: true } : {}),
        ...(settingsOf(view, op).boreWalls === true ? { walls: true } : {}),
        ...(e.kind === 'chamfer' ? { recesses: planRecesses(plan, ctx.services.region2d) } : {}),
      }
      // issue paths name the pass entry that set the key
      const path = (p: readonly (string | number)[]) => {
        const k = String(p[1] ?? '')
        return ['passes', keys.get(k) ?? 0, 'params', k, ...p.slice(2)]
      }
      issues.push(
        ...strategyIssues(kind, stored, resolveStrategy(kind, stored, sctx), sctx).map((x) => ({
          ...x,
          path: path(x.path),
        })),
      )
      // a blind pocket has no breakthrough (only a pattern's through pocket breaks through, P4):
      // refused rather than stored and ignored (DF83's rule); clearing it (null) stays allowed
      if (
        kind === 'pocket' &&
        entered.some((x) => x.k === 'breakthrough' && typeof x.v === 'string') &&
        !e.ops.some((o) => o.kind === 'pocket' && o.through === true)
      )
        issues.push({
          path: path(['strategy', 'breakthrough']),
          rule: 'throughOnly',
          message: 'a blind pocket has no breakthrough: only a through pocket breaks through',
        })
    }
    if (args.zRef !== undefined) {
      const z = editedZRef(plan, op.id, op.zRef, args.zRef, units, ctx, where)
      if (z.isErr()) return z
      issues.push(...z.unwrap().issues)
      if (z.unwrap().zRef === undefined) delete op.zRef
      else op.zRef = z.unwrap().zRef
    }
    if (args.drawing !== undefined) {
      const drawn = mergeDrawing(op.drawing, args.drawing)
      if (drawn.isErr()) issues.push(...drawn.unwrapErr())
      else if (drawn.unwrap() === undefined) delete op.drawing
      else op.drawing = drawn.unwrap()
    }
    if (issues.length > 0) return invalid(issues, where)
    for (const { index: ai, passId, feeds: fa } of feedEdits) {
      if (fa.locks === undefined) continue
      const locks = fa.locks
      const f = feedsOf(passId)
      for (const fl of FEED_FIELDS) if (locks[fl] === false) unlock(f, fl)
      for (const fl of FEED_FIELDS) {
        if (locks[fl] !== true || f.locked?.includes(fl) === true) continue
        // the lock state of the operation as it is now (earlier locks of this call included)
        // with the 2D port: a chamfer's pass depth depends on the walls around it (DF709)
        const port = ctx.services.region2d
        const no = (reason: string, message: string) =>
          lockUnavailable(fl, reason, message, ['passes', ai, 'feeds', 'locks', fl], where)
        // DF863: a pass of its own tool (rough, decorative, skin) is its machining-view
        // operation's: its tool, mode and values, not the cutting pass's
        const own = ownPassOperation(
          view,
          op.id,
          work.find((x) => x.id === passId)!,
          units,
        )
        if (own !== undefined && own.isErr()) return Err(own.unwrapErr().withContext(where))
        const feeds =
          own === undefined
            ? evaluateOperation(plan, now(), undefined, undefined, undefined, port).feeds
            : evaluateOperation(
                own.unwrap().plan,
                own.unwrap().op,
                undefined,
                undefined,
                undefined,
                port,
              ).feeds
        if (feeds.isNone()) return no('noTool', 'no tool is assigned')
        const r = feeds.unwrap()
        const state = r.locks[fl]
        if (state.state === 'unavailable') return no(state.rule, state.reason)
        if (state.state === 'hidden') {
          if (r.auto === 'off') return no('autoOff', 'locks exist only in auto mode')
          if (r.auto !== 'on') return no('noData', r.auto.unavailable)
          return no('notLockable', 'nothing else depends on this field')
        }
        if (f.overrides[fl] === undefined) {
          const value = r.fields[fl].unwrap().value
          const q = Quantity.parse(pinnedSource(fl, value, units), contexts[fl])
          if (q.isErr()) return Err(q.unwrapErr().withContext(where))
          f.overrides[fl] = q.unwrap().toDTO() as never // kind fixed by parseContexts
        }
        f.auto = true // the default auto mode becomes a choice
        f.locked = [...(f.locked ?? []), fl]
      }
    }
    for (const { index: ai, passId } of feedEdits) {
      const p = work.find((x) => x.id === passId)!
      const modeIssues = feedModeIssues(p.feeds ?? {}, kind)
      if (modeIssues.length > 0)
        return invalid(
          modeIssues.map((x) => ({ ...x, path: ['passes', ai, 'feeds', ...x.path] })),
          where,
        )
      tidyFeeds(p)
    }
    // AC6: an adaptive preset's raised feed only on a pass that clears adaptively
    const presetsDropped = dropAdaptivePresets(work, op.id, kind, ctx.services.library?.lookup)
    const { setup, index: i } = index.unwrap()
    const draftPlan = draft.plans[args.planId]!
    // PW8: a roughing pass's tool: the library tool named, else (a new pass, or null) the auto
    // choice; its copy joins the plan (docs/plans/proposal-plan-workbench.md#implementation-pw8)
    for (const [ai, a] of argPasses.entries()) {
      const p =
        a.id !== undefined
          ? work.find((x) => x.id === a.id)
          : a.type !== undefined
            ? work.find((x) => x.type === a.type && targetOf(x, op.id) !== undefined)
            : undefined
      // FP1: a facing's floor pass may have one (null: the operation's)
      const floors =
        p?.type === 'floor' && takesFloorTool(plan.dto, plan.dto.setups[passSetupIndex]!, op)
      if (p === undefined || !(ownsTool(p.type) || floors)) {
        if (a.tool !== undefined || a.stickout !== undefined)
          return fail(
            'plan.pass',
            'only a rough, skin or decorative pass or the floor pass of a facing has its own tool',
            {
              issues: [
                {
                  path: ['passes', ai, a.tool !== undefined ? 'tool' : 'stickout'],
                  rule: 'notForPass',
                  message: 'not a rough, skin or decorative pass, nor the floor of a facing',
                },
              ],
              where,
            },
          )
        continue
      }
      if (a.tool === undefined && (p.tool !== undefined || p.type === 'skin' || floors)) continue
      if ((p.type === 'skin' || floors) && a.tool === null) {
        changeTool(draftPlan as PlanDTO, p, undefined)
        continue
      }
      const c = buildContext(ctx, units)
      if (typeof a.tool === 'string') {
        const item = libraryItem(ctx, 'tool', a.tool, `passes.${ai}.tool`, where)
        if (item.isErr()) return item
        const set = setPassTool(
          draftPlan as PlanDTO,
          p,
          item.unwrap(),
          c,
          ['passes', ai, 'tool'],
          where,
        )
        if (set.isErr()) return set
        // the operation's own tool again: no tool run of its own
        if (floors && p.tool === op.tool) changeTool(draftPlan as PlanDTO, p, undefined)
        continue
      }
      // PW14: a decorative pass's automatic tool (passes/decor.ts `decorTool`); DF280: the
      // slope finish's by the slope's angle (passes/slope.ts `slopeTool`)
      if (isDecorType(p.type)) {
        const target = plan.part.operations.find((o) => o.id === op.designOperationIds[0])
        // DF1359: a surface finish's: a flat end mill of the plan first (passes/finish.ts)
        const finish = finishOf(plan.dto, op)
        if (finish !== undefined) {
          const id = finishToolCopy(draftPlan as PlanDTO, finish, c, (item) =>
            toolCopyOf(draftPlan as PlanDTO, item, c),
          )
          if (id.isErr()) return Err(id.unwrapErr().withContext(where))
          changeTool(draftPlan as PlanDTO, p, id.unwrap())
          continue
        }
        const tilt = slopeOf(plan.part, target)
        const item =
          p.type === 'slope' && tilt !== undefined
            ? slopeTool(tilt.angle, tilt.widest, c.tools)
            : decorTool(p.type, c.tools)
        if (item === undefined) changeTool(draftPlan as PlanDTO, p, undefined)
        else {
          const id = toolCopyOf(draftPlan as PlanDTO, item, c)
          if (id.isErr()) return Err(id.unwrapErr().withContext(where))
          changeTool(draftPlan as PlanDTO, p, id.unwrap())
        }
        continue
      }
      const choice = roughingTool(
        draftPlan as PlanDTO,
        p.targets.map((t) => t.op),
        c,
      )
      if (choice.isErr()) return Err(choice.unwrapErr().withContext(where))
      const found = choice.unwrap()
      if (found === undefined) changeTool(draftPlan as PlanDTO, p, undefined)
      else if (found.kind === 'copy') changeTool(draftPlan as PlanDTO, p, found.snapshotId)
      else {
        const id = toolCopyOf(draftPlan as PlanDTO, found.item, c)
        if (id.isErr()) return Err(id.unwrapErr().withContext(where))
        changeTool(draftPlan as PlanDTO, p, id.unwrap())
      }
    }
    // DF966: the stickout of a pass's own tool (a skin pass without one: the profile's)
    const stickouts = new Map<string, LengthDTO | undefined>()
    for (const [ai, a] of argPasses.entries()) {
      if (a.stickout === undefined) continue
      const p = work.find((x) =>
        a.id !== undefined ? x.id === a.id : x.type === a.type && targetOf(x, op.id) !== undefined,
      )
      const path = ['passes', ai, 'stickout']
      const toolId = p?.tool ?? (p?.type === 'skin' ? op.tool : undefined)
      if (toolId === undefined)
        return invalid([{ path, rule: 'noTool', message: 'choose the tool first' }], where)
      const set = parseStickout(draftPlan as PlanDTO, toolId, a.stickout, units, path, where)
      if (set.isErr()) return set
      stickouts.set(toolId, set.unwrap())
    }
    const target = draftPlan.setups[setup]!.operations
    if (!deepEqual(target[i], op)) target[i] = op
    if (passSetup !== undefined) {
      const ordered = orderedPasses({ ...passSetup, passes: work })
      const dp = draftPlan.setups[passSetupIndex]!
      if (!deepEqual(dp.passes, ordered)) writeDiff(dp.passes, ordered)
    }
    // DF945: a tool has one stickout in the plan (docs/modes/plan-v0.1.md#stickout-in-the-plan-df945)
    if (args.stickout !== undefined && op.tool !== undefined)
      setToolStickout(draftPlan as PlanDTO, op.tool, op.stickout)
    for (const [id, set] of stickouts) setToolStickout(draftPlan as PlanDTO, id, set)
    // DF1187: last, so the mark is of the passes as this edit leaves them
    if (argPasses.some((a) => a.cut !== undefined)) {
      const marked = markCutPasses(draftPlan as PlanDTO, op.id, argPasses, nowIso(ctx), where)
      if (marked.isErr()) return Err(marked.unwrapErr())
    }
    return Ok(presetsDropped.length > 0 ? { presetsDropped } : {})
  },
})

/** A cutting pass's feeds while `plan.operation.update` edits them. */
type EditedFeeds = PassFeedsDTO & { overrides: OverridesDTO; locked?: FeedField[] }

/**
 * DF1238: every pass mark of the plan dropped, in one undo step, for a new blank.
 * Doc: docs/modes/cut-state.md#pass-marks-on-a-new-piece-hardening-df1238
 */
const cutMarksClear = defineCommand({
  kind: 'document',
  name: 'plan.cutMarks.clear',
  summary:
    'Clear every pass marked as cut in a plan, for a new blank; also in a finalized or in-use plan.',
  title: () => 'Clear cut marks',
  machine: false,
  // the refusal of a start on a new piece names it (tools/list budget)
  listed: false,
  args: z.object(PlanArg),
  result: z.object({ cleared: z.number().int() }),
  run(draft, args) {
    const plan = planFor(draft, args.planId, 'plan.cutMarks.clear')
    if (plan.isErr()) return plan
    return Ok({ cleared: clearCutPasses(draft.plans[args.planId]!) })
  },
})

const operationMove = defineCommand({
  kind: 'document',
  name: 'plan.operation.move',
  summary:
    'Move a plan operation (or a block: count) in the machining order, also into another setup of the same direction; it stays after those whose surfaces it starts from.',
  title: () => 'Move plan operation',
  machine: false,
  args: z.object({
    ...PlanOpArg,
    toIndex: z.number().int().min(0).describe('New 0-based position in target setup'),
    toSetupId: PlanRecordIdSchema.optional().describe('Same direction; default its own setup'),
    count: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe('Move this many consecutive operations from it as a block (a tool run); default 1'),
  }),
  result: Empty,
  run(draft, args) {
    const where = 'plan.operation.move'
    const loaded = loadedFor(draft, args.planId, where)
    if (loaded.isErr()) return loaded
    const plan = loaded.unwrap()
    const from = findPlanOperation(plan, args.planOperationId, where)
    if (from.isErr()) return from
    const { setup: si, index } = from.unwrap()
    const source = plan.setups[si]!
    const ti =
      args.toSetupId === undefined ? si : plan.setups.findIndex((x) => x.id === args.toSetupId)
    const target = plan.setups[ti]
    if (target === undefined) return unknownSetup(args.toSetupId ?? '', 'toSetupId', where)
    if (setupApproach(target) !== setupApproach(source))
      return directionMismatch(setupApproach(source), setupApproach(target), 'toSetupId', where)
    // a block of `count` (DF66: a tool run); `toIndex` is its first position after the move
    const count = args.count ?? 1
    if (index + count > source.operations.length) return pastSetupEnd(source, index, where)
    const max = ti === si ? target.operations.length - count : target.operations.length
    if (args.toIndex > max) return pastEnd(max, where)
    if (ti === si && index === args.toIndex) return Ok({})
    const setups = plan.setups.map((x) => ({ ...x, operations: [...x.operations] }))
    const moved = setups[si]!.operations.splice(index, count)
    setups[ti]!.operations.splice(args.toIndex, 0, ...moved)
    // DF135: already-cut operations keep their place, and nothing moves before one in its setup
    const cut = cutIds(plan.dto)
    const cutMoved = moved.find((o) => cut.has(o.id))
    if (cutMoved !== undefined) return cutLocked(plan.dto, cutMoved, where)
    const passed = setups[ti]!.operations.slice(args.toIndex + count).find((o) => cut.has(o.id))
    if (passed !== undefined) return cutLocked(plan.dto, passed, where)
    const written = writeSetups(draft, plan, setups, 'toIndex', where)
    return written.isErr() ? written : Ok({})
  },
})

const toolAssign = defineCommand({
  kind: 'document',
  name: 'plan.tool.assign',
  summary:
    "Assign a library tool to a plan operation or a pass's own (<id>_slope), reset its preset; toolSource 'plan': rebuilds keep it.",
  title: () => 'Assign tool',
  machine: false,
  args: z.object({
    ...PlanOpArg,
    toolLibraryItemId: ItemIdSchema,
    // QoL DF369: a tool run's operations at once, one undo step
    also: z.array(PlanRecordIdSchema).max(500).optional().describe('More operations'),
  }),
  result: Empty,
  run(draft, args, ctx) {
    const where = 'plan.tool.assign'
    const loaded = loadedFor(draft, args.planId, where)
    if (loaded.isErr()) return loaded
    const all = [...new Set([args.planOperationId, ...(args.also ?? [])])]
    // DF1133: a pass with its own tool, by the operation it is machined as (`<op>_slope`)
    const passes = new Set<string>()
    for (const id of all) {
      const own = ownPassToChange(loaded.unwrap().dto, id, where)
      if (own.isErr()) return Err(own.unwrapErr())
      if (own.unwrap() !== undefined) passes.add(id)
    }
    const ids = all.filter((id) => !passes.has(id))
    for (const id of ids) {
      const index = findPlanOperation(loaded.unwrap(), id, where)
      if (index.isErr()) return index
      if (cutIds(loaded.unwrap().dto).has(id))
        return cutLocked(loaded.unwrap().dto, index.unwrap().op, where)
      if (isLaserMark(index.unwrap().op))
        return fail('plan.aid', 'the laser draws this mark: it takes no tool', {
          where,
          issues: [
            {
              path: ['planOperationId'],
              rule: 'laserMark',
              message: "a V-bit cuts it after plan.aid.set { aid: { head: 'spindle' } }",
            },
          ],
        })
    }
    const item = libraryItem(ctx, 'tool', args.toolLibraryItemId, 'toolLibraryItemId', where)
    if (item.isErr()) return item
    const plan = plainCopy(loaded.unwrap().dto)
    for (const id of ids) {
      const r = assignTool(plan, id, item.unwrap(), { ids: ctx.ids, now: nowIso(ctx) })
      if (r.isErr()) return Err(r.unwrapErr().withContext(where))
      // a deliberate plan decision: wins over the design tool field (plan-v0.2.md § Tool resolution)
      const ref = findPlanOperation(plan, id, where)
      if (ref.isOk()) {
        const op = plan.setups[ref.unwrap().setup]!.operations[ref.unwrap().index]!
        op.toolSource = 'plan'
        delete op.designToolChanged
      }
    }
    if (passes.size > 0) {
      const c = { ids: ctx.ids, now: nowIso(ctx) }
      const r = assignPassTools(plan, [...passes], new Set(ids), item.unwrap(), c, where)
      if (r.isErr()) return Err(r.unwrapErr())
      pruneSnapshots(plan)
    }
    writePlan(draft, plan)
    return Ok({})
  },
})

// ── draft follow (apply hook) ─────────────────────────────────────────────────────────────

/**
 * `plan.draftFollow`, the second apply hook (docs/architecture/apply.md#apply-hooks): on the
 * Apply draft, rebuilds every `draft` plan whose part has pending design changes (or that is
 * itself pending as not following its part) and whose snapshot differs from the part; then
 * re-imports the copies of pending library items in every `draft` plan (decision 5). Plans are
 * downstream of the design: a plan that cannot follow is left as it was and reported
 * (`blocked`), never an Apply failure (replaces v0.1's `plan.draftAutoRebuild` document hook).
 */
export const planDraftFollow: ApplyHook = {
  name: 'plan.draftFollow',
  apply(draft, pending, ctx) {
    const where = 'plan.draftFollow'
    const parts = new Set<string>()
    const plans = new Set<string>()
    const items = new Set<string>()
    for (const c of pending) {
      if (c.kind === 'design' && c.partId !== undefined) parts.add(c.partId)
      else if (c.kind === 'plan' && c.field === 'design' && c.planId !== undefined)
        plans.add(c.planId)
      else if (c.kind === 'library' && c.libraryItemId !== undefined) items.add(c.libraryItemId)
    }
    const lookup = ctx.services.library?.lookup
    const out: PlanApply[] = []
    for (const id of Object.keys(draft.plans)) {
      const current = draft.plans[id] as PlanDTO
      if (current.status !== 'draft') continue
      let plan = plainCopy(current)
      let status: PlanApply['status'] | undefined
      const reasons: string[] = []
      let dropped: { dropped?: DroppedSettings[] } = {}
      // PF6: a change of any part it cuts, or on its shared stock
      const follows =
        [...parts].some((x) => planFollowsPart(plan, draft as ProjectDoc, x)) || plans.has(plan.id)
      if (follows && designChanged(plan, draft as ProjectDoc, ctx.services.region2d)) {
        const rebuilt = rebuild(draft, plan, ctx, where)
        if (rebuilt.isOk()) {
          dropped = droppedBy(plan, rebuilt.unwrap(), draft.unitSystem)
          plan = rebuilt.unwrap()
          status = 'rebuilt'
        } else reasons.push(`rebuildBlocked: ${rebuilt.unwrapErr().message}`)
      }
      if (items.size > 0 && lookup !== undefined)
        for (const c of planStale(plan, draft as ProjectDoc, lookup, ctx.services.region2d)
          .libraryCopies) {
          if (c.status !== 'libraryChanged' || !items.has(c.libraryItemId)) continue
          const r =
            c.blocked === null
              ? refreshCopy(plan, c.snapshotId, draft.unitSystem, ctx, where)
              : fail('model.invariant', c.blocked, { where })
          if (r.isErr()) reasons.push(`libraryBlocked: ${r.unwrapErr().message}`)
          else if (r.unwrap()) status ??= 'followed'
        }
      if (status !== undefined) writePlan(draft, plan)
      if (reasons.length > 0)
        out.push({ planId: id, status: 'blocked', reason: reasons.join('; '), ...dropped })
      else if (status !== undefined) out.push({ planId: id, status, ...dropped })
    }
    return Ok({ plans: out })
  },
}

// ── queries ───────────────────────────────────────────────────────────────────────────────

const planList = defineQuery({
  name: 'plan.list',
  summary: 'List the plans of the project with status; archived ones only with includeArchived.',
  args: z.object({ includeArchived: z.boolean().optional() }),
  result: z.object({
    plans: z.array(
      z.object({
        id: PlanIdSchema,
        name: z.string(),
        status: PlanStatusSchema,
        partId: PartIdSchema,
      }),
    ),
  }),
  run(doc, args) {
    return Ok({
      plans: Object.values(doc.plans)
        .filter((p) => args.includeArchived === true || p.status !== 'archived')
        .map((p) => ({ id: p.id, name: p.name, status: p.status, partId: p.design.partId })),
    })
  },
})

const planGet = defineQuery({
  name: 'plan.get',
  summary: 'Get a plan record: status, design snapshot, library copies and setup.',
  args: z.object(PlanArg),
  result: z.object({
    plan: PlanDtoSchema,
    effectiveClearance: z
      .array(
        z.object({
          setupId: z.string(),
          clearanceHeight: z.number().describe('mm above Z0'),
          reason: z.enum(['set', 'default', 'workholding']),
          item: z.string().optional().describe('workholding: the highest item (top + margin)'),
          margin: z.number().optional().describe('mm'),
        }),
      )
      .describe(
        "The setups' programmed clearance heights; setups[].clearanceHeight is the setting",
      ),
    reach: z
      .array(
        z.object({
          setupId: z.string(),
          x: z.tuple([z.number(), z.number()]).optional(),
          y: z.tuple([z.number(), z.number()]).optional(),
          bedMatch: z.string().optional(),
        }),
      )
      .optional()
      .describe(
        'DF198: per placed setup on the plan machine, what the machine reaches on the stock (setup frame, mm) and the bed holes the placement matches; absent = none placed',
      ),
    // SM-11: docs/architecture/stock-model.md#optimisation-metrics-sm-11 (never sweeps here)
    metrics: PlanMetricsSchema.optional(),
    // PF6: docs/plans/proposal-stock-and-part.md#implementation-pf6
    operationParts: z
      .record(z.string(), z.array(PartIdSchema))
      .optional()
      .describe('A plan of several parts: the parts each plan operation cuts'),
    // DF916: docs/plans/proposal-stock-and-part.md#plan-only-edits-per-part-df916
    partOperations: z
      .record(z.string(), z.object({ part: PartIdSchema, operation: OperationDtoSchema }))
      .optional()
      .describe(
        "A plan of several parts: by design.part's operation id, its part and the operation in that part's frame, ids and names, as plan.design.operation.update takes its args",
      ),
  }),
  run(doc, args, ctx) {
    const where = 'plan.get'
    return findPlanDTO(doc, args.planId, where).map((plan) => {
      const reach = placedReach(plan, doc.unitSystem, ctx.services.region2d)
      const metrics = planMetrics(doc, args.planId, ctx.services)
      return {
        plan,
        effectiveClearance: effectiveClearances(plan, doc.unitSystem),
        ...(reach.length === 0 ? {} : { reach }),
        ...(metrics === null ? {} : { metrics }),
        ...(plan.design.parts === undefined ? {} : { operationParts: operationParts(plan) }),
        ...partOperationsOf(plan),
      }
    })
  },
})

/** DF916: `plan.get`'s `partOperations` (a plan of several parts), else nothing. */
function partOperationsOf(plan: PlanDTO): { partOperations?: ReturnType<typeof partOperations> } {
  const ops = partOperations(plan)
  return ops === undefined ? {} : { partOperations: ops }
}

/**
 * The reach of each placed setup (DF198, docs/modes/stock-placement.md#agent-api): none without
 * a machine, for an unplaced setup or a plan that does not load. With a bed hole pattern, the
 * pick the placement matches (BH3 `bedMatch`, docs/modes/bed-hole-pattern.md#agent-api): a hole
 * of an earlier setup over a bed hole, else an edge against a bolt line at the bolt's radius.
 */
function placedReach(plan: PlanDTO, units: UnitSystem, port?: Region2dPort) {
  if (!plan.setups.some((s) => s.placement !== undefined)) return []
  const loaded = loadPlanDTO(plan, units, 'plan.get')
  if (loaded.isErr()) return []
  const r3 = (v: number) => Math.round(v * 1000) / 1000 || 0
  return plan.setups.flatMap((setup) => {
    const reach = setupReach(loaded.unwrap().machine, setup)
    if (reach.x === undefined && reach.y === undefined) return []
    const pair = (r: [number, number]): [number, number] => [r3(r[0]), r3(r[1])]
    const match = setupBedMatch(loaded.unwrap(), setup, port)
    return [
      {
        setupId: setup.id,
        ...(reach.x === undefined ? {} : { x: pair(reach.x) }),
        ...(reach.y === undefined ? {} : { y: pair(reach.y) }),
        ...(match === undefined ? {} : { bedMatch: match }),
      },
    ]
  })
}

/** BH3: the bed holes a placed setup's placement matches, in words (mm); none without a pattern. */
function setupBedMatch(loaded: LoadedPlan, setup: SetupDTO, port?: Region2dPort) {
  const machine = loaded.machine
  if (machine.isNone() || machine.unwrap().bed.isNone() || setup.placement === undefined) return
  const m = machine.unwrap()
  const size = setupPosedSize(loaded, setup)
  const both = setup.placement.x !== undefined && setup.placement.y !== undefined
  const match = bedMatch({
    holes: m.bedHoles(),
    placement: setup.placement,
    stock: [size.x[1], size.y[1]],
    standOffs: [defaultStandOff({ headDiameter: m.bed.unwrap().bolt.headDiameter.canonical })],
    points: both
      ? alignmentSources(loaded, setup, port)
          .filter((o) => o.kind === 'hole')
          .map((o) => o.frame)
      : [],
  })
  return match === undefined ? undefined : bedMatchText(match)
}

/**
 * The clearance height each setup's program uses (DF90): the stored setting, or raised by the
 * workholding (workholding.md#links-and-safe-heights); none for a plan that does not load.
 */
function effectiveClearances(plan: PlanDTO, units: UnitSystem) {
  const loaded = loadPlanDTO(plan, units, 'plan.get')
  if (loaded.isErr()) return []
  return plan.setups.map((setup) => {
    const h = setupWorkholding(setup, loaded.unwrap())
    const from = h.items.find((i) => i.id === h.clearanceFrom)
    return {
      setupId: setup.id,
      clearanceHeight: h.clearance,
      ...(from !== undefined
        ? { reason: 'workholding' as const, item: from.name, margin: h.margin }
        : { reason: h.clearanceSet ? ('set' as const) : ('default' as const) }),
    }
  })
}

/**
 * DF139: a recommended preset's value lowered to the plan machine; absent when not adapted.
 * Doc: docs/architecture/feeds-speeds.md#recommended-presets-on-the-plan-machine-hardening-df139
 */
const AdaptedDTO = z
  .object({
    from: z.number().describe('The stored preset value (same unit)'),
    reason: z.enum([
      'spindleRange',
      'maxFeedRate',
      'maxFeedRateZ',
      'power',
      'chipLoad',
      'stickout',
    ]),
    torque: z.literal(true).optional().describe('Speed held up for torque: a thinner chip'),
  })
  .optional()
  .describe('Recommended preset adapted down to the plan machine')

const adaptedOf = (v: ResolvedFeed) =>
  v.adapted === undefined ? {} : { adapted: { ...v.adapted } }

const FeedValue = z
  .object({
    value: z.number(),
    unit: z.string(),
    source: z.enum(['override', 'preset', 'calculator', 'strategy']),
    adapted: AdaptedDTO,
    locked: z.boolean().describe('Locked: the other recommendations follow this value'),
    recommended: z
      .object({ value: z.number(), unit: z.string() })
      .nullable()
      .describe('Auto mode: what the field would be without its entered value'),
    lock: z
      .discriminatedUnion('state', [
        z.object({ state: z.literal('hidden') }),
        z.object({ state: z.literal('available') }),
        z.object({
          state: z.literal('unavailable'),
          rule: z
            .string()
            .describe('invalid, spindleRange, feedLimit, toolLength, stepoverAboveTool, power'),
          reason: z.string(),
        }),
      ])
      .describe('hidden outside auto mode and on fields nothing depends on'),
  })
  .nullable()

const AutoDTO = z.union([
  z.enum(['on', 'off']),
  z.object({ unavailable: z.string().describe('Why: no calculator data for the tool and stock') }),
])

const lockDTO = (l: LockState) =>
  l.state === 'unavailable'
    ? { state: l.state, rule: l.rule, reason: l.reason }
    : { state: l.state }

/** What decides a tool's recommended stickout (docs/modes/plan-v0.1.md#stickout-in-the-plan-df945). */
const StickoutReasonDTO = z.object({
  kind: z
    .enum(['cut', 'workholding', 'module', 'min', 'max', 'stop'])
    .describe(
      "cut, workholding, module (the laser's): the tool's largest need; min, max: the tool's; stop: the shank at the bottom of the collet bore",
    ),
  planOperationId: z.string().describe('The one with the largest need'),
  clamps: z.enum(['checked', 'none']).describe('none: no holder or no items'),
  itemId: z.string().optional(),
  itemName: z.string().optional(),
  part: z.enum(['nut', 'body']).optional(),
  x: z.number().optional().describe('mm, WCS'),
  y: z.number().optional().describe('mm, WCS'),
  z: z.number().optional().describe('mm, WCS: the tip at that move'),
})

const LevelDTO = z.object({
  value: z.enum(FEEDS_LEVELS),
  source: z
    .enum(['pass', 'machine', 'default', 'adaptiveStart'])
    .describe('adaptiveStart: adaptive in metal, 50 % until a proven preset'),
  held: z.literal(true).optional().describe('Kept at normal: the level would thin the chip'),
  aeHeld: z.literal(true).optional().describe('Stepover kept: a narrower one would thin the chip'),
  load: z.number().optional().describe('Load % (25–120); value is the nearest level'),
})
const LevelRowDTO = z.object({
  level: z.enum(FEEDS_LEVELS),
  stepdown: z.number().nullable(),
  stepover: z.number().nullable(),
  feedRate: z.number().nullable(),
  spindleLoad: z.number().nullable(),
  rate: z.number().nullable().describe('Removal rate stepdown × stepover × feed, mm³/min'),
  held: z.boolean(),
})

const operationList = defineQuery({
  name: 'plan.operation.list',
  summary:
    'List the plan operations in machining order with tool, preset, resolved feeds and speeds (source per field) and strategy.',
  args: z.object(PlanArg),
  result: z.object({
    operations: z.array(
      z.object({
        id: PlanRecordIdSchema,
        kind: z.enum([
          'facing',
          'pocket',
          'drilling',
          'profile',
          'chamfer',
          'line',
          'mark',
          'surfaceFinish',
        ]),
        designOperationIds: z.array(OperationIdSchema),
        passes: z
          .array(z.string())
          .describe(
            "Ids of the passes that cut it (plan_get setups[].passes; a tile copy: tile 1's)",
          ),
        tool: z
          .object({ snapshotId: z.string(), libraryItemId: z.string(), name: z.string() })
          .nullable(),
        presetName: z
          .string()
          .nullable()
          .describe('The preset in use (default or chosen); null in auto mode'),
        auto: AutoDTO.describe(
          'Auto mode (calculator): on, off (a preset is used) or unavailable (no data) with the reason',
        ),
        stickout: z
          .number()
          .nullable()
          .describe("mm; its tool's in the plan: the set one, else the recommended one"),
        stickoutSource: z.enum(['set', 'recommended']).nullable(),
        recommendedStickout: z.number().optional().describe('mm; only when one is set'),
        stickoutNeeded: z
          .number()
          .nullable()
          .describe('mm: max(deepest cut, clamp under the holder) + 5 mm; null without a tool'),
        stickoutReason: StickoutReasonDTO.nullable().describe(
          'What decides the recommended stickout; null without a tool',
        ),
        feeds: z.object(
          Object.fromEntries(FEED_FIELDS.map((f) => [f, FeedValue])) as Record<
            FeedField,
            typeof FeedValue
          >,
        ),
        chipLoad: z.number().nullable().describe('feed ÷ (rpm × flutes), mm; derived'),
        finishFeeds: z
          .partialRecord(
            z.enum(['walls', 'floor']),

            z.record(
              z.string(),
              z.object({ value: z.number(), unit: z.string(), source: z.string() }).nullable(),
            ),
          )
          .describe('PW6: the enabled walls and floor passes’ own feeds'),
        level: LevelDTO.nullable().describe('PW11: the feeds level; null without a tool'),
        levels: z
          .array(LevelRowDTO)
          .describe('PW11: the cutting pass at each level (mm, mm/min, %); empty without a tool'),
        why: z
          .array(z.object({ factor: z.string(), effect: z.string() }))
          .describe("PW11: the factors behind the cutting pass's feeds"),
        spindleLoad: z.number().nullable().describe('Pc / Pavail, %; derived'),
        strategy: z
          .record(z.string(), z.union([z.number(), z.string()]))
          .describe('Resolved strategy parameters (mm, °)'),
        throughDepth: z
          .number()
          .nullable()
          .describe(
            'mm; a through profile or pocket: the material it cuts through below the stock face (less what an earlier setup cleared under it from the opposite face). Cut depth = throughDepth + strategy.breakthrough; to cut to depth D set breakthrough = D − throughDepth. Null otherwise',
          ),
        rework: z
          .number()
          .nullable()
          .describe(
            'DF246, mm below the stock face: a recut pocket re-clears what the earlier run cut only from this depth (its floor less 0.5 mm); null otherwise',
          ),
        laserFill: z.string().optional().describe('Id of the toolpath of its laser fill'),
      }),
    ),
  }),
  run(doc, args, ctx) {
    const all = loadPlan(doc, args.planId, 'plan.operation.list')
    if (all.isErr()) return all
    // RE4: as machined, without the chamfers that are not cut; those have their rows too
    const loaded = loadPlan(
      machinedDoc(doc, args.planId, ctx.services),
      args.planId,
      'plan.operation.list',
    )
    if (loaded.isErr()) return loaded
    const machined = loaded.unwrap()
    const cut = new Map(machined.setups.flatMap((x) => x.operations).map((o) => [o.id, o]))
    const port = ctx.services.region2d
    // DF945: what each operation needs, from its outline (docs/modes/plan-v0.1.md#stickout-in-the-plan-df945)
    const needs = operationNeeds(machined, port)
    // LZ6: the fills drawn beside a cut, operations of the laser's own in the machining view
    const fills = new Map(
      machiningDTO(machined.dto)
        .setups.flatMap((x): readonly PlanOperationDTO[] => x.operations)
        .flatMap((o) => (o.laser?.instead === false ? [[o.laser.of, o.id] as const] : [])),
    )
    return Ok({
      // tile copies too (DF184): their rows show their own values
      operations: all
        .unwrap()
        .setups.flatMap((x) => x.operations)
        .map((stored) => {
          const op = cut.get(stored.id) ?? stored
          const plan = op === stored && !cut.has(op.id) ? all.unwrap() : machined
          const e = evaluateOperation(plan, op, undefined, undefined, port)
          const need = needs.get(op.tileOf ?? op.id)
          const planned = e.stickoutPlan.mapOr<PlanStickout | undefined>(undefined, (s) => s)
          const snap = plan.dto.snapshots.find((s) => s.id === op.tool)
          const feeds = Object.fromEntries(
            FEED_FIELDS.map((f) => [
              f,
              e.feeds.mapOr(null, (r) =>
                r.fields[f].mapOr(null, (v) => ({
                  value: v.value,
                  unit: v.unit,
                  source: v.source,
                  ...adaptedOf(v),
                  locked: r.locked.includes(f),
                  recommended: r.recommended[f].mapOr(null, (value) => ({ value, unit: v.unit })),
                  lock: lockDTO(r.locks[f]),
                })),
              ),
            ]),
          ) as Record<FeedField, z.output<typeof FeedValue>>
          const auto = e.feeds.mapOr<z.output<typeof AutoDTO>>(
            e.autoRequested ? 'on' : 'off',
            (r) => (typeof r.auto === 'string' ? r.auto : { unavailable: r.auto.unavailable }),
          )
          const { kind: _, ...strategy } = e.strategy
          return {
            id: op.id,
            kind: e.kind,
            designOperationIds: [...stored.designOperationIds],
            passes: operationPasses(plan.dto, op).map((p) => p.id),
            ...(fills.has(op.id) ? { laserFill: fills.get(op.id)! } : {}),
            tool:
              snap === undefined || e.tool.isNone()
                ? null
                : {
                    snapshotId: snap.id,
                    // tool copies always come from the library
                    libraryItemId: snap.libraryItemId ?? '',
                    name: e.tool.unwrap().name,
                  },
            presetName: e.preset.mapOr(null, (p) => p.name),
            auto,
            stickout: e.stickout.unwrapOr(null as unknown as number),
            stickoutSource: planned?.source ?? null,
            ...(planned?.source === 'set' ? { recommendedStickout: planned.recommended } : {}),
            stickoutNeeded: need?.needed ?? null,
            stickoutReason: planned === undefined ? null : stickoutReason(plan, op, planned, port),
            feeds,
            chipLoad: e.feeds.andThen((f) => f.chipLoad).unwrapOr(null as unknown as number),
            finishFeeds: finishFeedsOf(e),
            ...levelsOf(e),
            // PW14: a decorative operation's resolved params (its pattern, depths, pitch, seed)
            strategy: (e.decor === undefined
              ? strategy
              : decorStrategyView(e.decor.params)) as Record<string, number | string>,
            throughDepth: planThroughDepth(plan, e.ops, port),
            rework: planRework(plan, e.ops, port),
          }
        }),
    })
  },
})

/** PW11: an operation's level, its values at each level, its Why and its spindle load. */
function levelsOf(e: ReturnType<typeof evaluateOperation>): {
  level: z.output<typeof LevelDTO> | null
  levels: z.output<typeof LevelRowDTO>[]
  why: { factor: string; effect: string }[]
  spindleLoad: number | null
} {
  const cut = e.passFeeds.find((p) => p.pass !== 'walls' && p.pass !== 'floor')
  const n = (o: Opt<number>): number | null => o.unwrapOr(null as unknown as number)
  return {
    level: e.feeds.mapOr(null, (f) => ({ ...f.level })),
    levels: e.feedsInput.mapOr([], (i) =>
      feedsLevels(i).map((r) => ({
        level: r.level,
        stepdown: n(r.stepdown),
        stepover: n(r.stepover),
        feedRate: n(r.feedRate),
        spindleLoad: n(r.spindleLoad),
        rate: n(r.rate),
        held: r.held,
      })),
    ),
    why: (cut?.why ?? []).map((w) => ({ ...w })),
    spindleLoad: n(e.feeds.andThen((f) => f.used.andThen((u): Opt<number> => u.spindleLoad))),
  }
}

/** PW6: an operation's walls and floor passes' feeds, by pass type (the derived pass ids). */
function finishFeedsOf(
  e: ReturnType<typeof evaluateOperation>,
): Partial<Record<'walls' | 'floor', Record<string, FeedBrief | null>>> {
  const out: Partial<Record<'walls' | 'floor', Record<string, FeedBrief | null>>> = {}
  if (e.feeds.isNone()) return out
  for (const p of e.passFeeds) {
    if (p.pass !== 'walls' && p.pass !== 'floor') continue
    // a walls pass finishes only at an allowance (switched off: none)
    const s = e.strategy
    if (
      p.pass === 'walls' &&
      !((s.kind === 'pocket' || s.kind === 'profile') && s.finishAllowance > 0)
    )
      continue
    out[p.pass] = Object.fromEntries(
      FEED_FIELDS.map((f) => [
        f,
        p.fields[f].mapOr<FeedBrief | null>(null, (v) => ({
          value: v.value,
          unit: v.unit,
          source: v.source,
        })),
      ]),
    )
  }
  return out
}
type FeedBrief = { value: number; unit: string; source: string }

const Num = z.number()
const FeedExplained = z
  .object({
    value: Num,
    unit: z.string(),
    source: z.enum(['override', 'preset', 'calculator', 'strategy']),
    adapted: AdaptedDTO,
    derivation: z.array(StepSchema).nullable().describe('calculator source only'),
  })
  .nullable()
const PresetRowDTO = z.object({
  id: z.string(),
  source: z.enum(['library', 'builtin', 'tool']),
  name: z.string(),
  provenance: z.enum(PROVENANCES),
  score: z.number(),
  match: z.object({
    tool: z.enum(['same', 'similar', 'other', 'any']),
    material: z.enum(['same', 'class', 'neighbour', 'other', 'any']),
    machine: z.enum(['same', 'rigidity']).optional(),
  }),
})

/** PW12: the cutting pass's ranked presets (`rank.ts`) and the library's unreadable count. */
function rankedPresetsOf(
  plan: LoadedPlan,
  e: ReturnType<typeof evaluateOperation>,
  services: Services,
  now: number,
): { presets: z.output<typeof PresetRowDTO>[]; unreadablePresets: number } {
  const lib = libraryPresets(services.library?.list('cuttingPreset'))
  const pass = cutPassOf(plan.dto, e.planOperation)
  if (pass === undefined) return { presets: [], unreadablePresets: lib.unreadable }
  const ranked = passPresets(plan.dto, e.planOperation.tool, pass.type, lib.candidates, now, e.kind)
  return {
    presets: ranked.slice(0, PRESETS_SHOWN).map((r) => ({
      id: r.candidate.id,
      source: r.candidate.source,
      name: r.candidate.name,
      provenance: r.candidate.provenance,
      score: r.score,
      match: {
        tool: r.match.tool,
        material: r.match.material,
        ...(r.match.machine === undefined ? {} : { machine: r.match.machine }),
      },
    })),
    unreadablePresets: lib.unreadable,
  }
}

const operationFeedsGet = defineQuery({
  name: 'plan.operation.feeds.get',
  summary:
    "Explain a plan operation's feeds and speeds: calculator inputs, each field's source and formulas, surface speed, chip thinning, power and spindle load.",
  args: z.object(PlanOpArg),
  result: z.object({
    auto: AutoDTO,
    inputs: z
      .object({
        materialClass: z.string(),
        toolMaterial: z.string().nullable(),
        diameter: Num.describe('mm'),
        fluteCount: Num,
        cornerRadius: Num.describe('Effective corner radius, mm'),
        engagement: z.object({
          kind: z.enum(['slot', 'stepover', 'helix', 'drill', 'chamfer', 'taper', 'adaptive']),
          ae: Num.optional().describe('Stepover, mm'),
          ap: Num.optional().describe(
            'Helix pitch; a chamfer cut in levels: one level (F6 ap, DF157), mm',
          ),
          depth: Num.optional().describe(
            'Chamfer depth below the tip, the taper Line depth, or the deepest hole, mm',
          ),
          plungeEdgeDiameter: Num.optional().describe(
            'Plunged chamfer: the hole Ø; power is the annulus at the plunge rate, mm',
          ),
          offset: Num.optional().describe('Contoured chamfer: tip below the bevel (DF886), mm'),
          offsetLimit: z.string().optional().describe('Why the tip offset is smaller than asked'),
        }),
        rigidity: z.string().describe('Machine rigidity (default without a machine)'),
        spindlePower: Num.nullable().describe('W; null: power check skipped'),
      })
      .nullable()
      .describe('null without a tool'),
    fields: z.object(
      Object.fromEntries(FEED_FIELDS.map((f) => [f, FeedExplained])) as Record<
        FeedField,
        typeof FeedExplained
      >,
    ),
    used: z
      .object({
        dCalc: Num.describe('mm'),
        vc: Num.describe('Surface speed, m/min'),
        fz: Num.describe('Chip load after chip thinning, mm (drills: mm/rev)'),
        chipThinning: Num,
        Q: Num.nullable().describe('mm³/min'),
        Pc: Num.nullable().describe('kW'),
        spindleLoad: Num.nullable().describe('%'),
      })
      .nullable()
      .describe('At the values used; null without calculator data'),
    finish: z
      .object({
        allowance: Num.describe('Finishing allowance (radial engagement), mm'),
        feedRate: Num.describe('Finishing feed, mm/min'),
        chipThinning: Num,
        fz: Num.describe('Finishing chip after chip thinning, mm'),
        clamped: z.boolean().describe('Held at the machine feed limit'),
      })
      .nullable()
      .describe('Finishing pass (DF74); null without a finishing pass or calculator data'),
    arc: z
      .object({
        wallDiameter: Num.describe('Hole Ø the edge cuts (the smallest of the operation), mm'),
        factor: Num.describe('(Dw − D) / Dw: centre feed share of the feed rate before the floor'),
        feedRate: Num.describe('Centre feed the helix circles run at (F13), mm/min'),
        edgeChip: Num.describe('Chip at the hole wall, mm'),
      })
      .nullable()
      .describe(
        'Helical bore (DF166): the inside-arc feed that keeps the planned chip at the wall; null otherwise',
      ),
    concaveArcs: z
      .object({
        belowRadius: Num.describe('2R = D: arcs of a smaller tool-centre radius r slow down, mm'),
        floor: Num.describe('The lowest feed they slow to: the plunge rate, mm/min'),
      })
      .nullable()
      .describe(
        "Pocket or profile (DF220 A3): arcs with the material outside them (pocket corners, an inside profile's corners, finishing leads) and r < belowRadius feed their pass's feed × r/(r + R) at the tool centre (F13), at least floor; null otherwise",
      ),
    // PW12: output only (no tools/list cost)
    presets: z
      .array(PresetRowDTO)
      .describe(
        'Cutting presets for its cutting pass, best first (top 8); apply: plan_operation_update passes[].feeds.preset (source tool: presetName)',
      ),
    unreadablePresets: z
      .number()
      .int()
      .describe('Library cutting preset files that do not load (skipped)'),
  }),
  run(stored, args, ctx) {
    const where = 'plan.operation.feeds.get'
    const doc = isLeftOut(stored, args.planId, args.planOperationId, ctx.services)
      ? stored
      : machinedDoc(stored, args.planId, ctx.services)
    const loaded = loadPlan(doc, args.planId, where)
    if (loaded.isErr()) return loaded
    const plan = loaded.unwrap()
    const index = findPlanOperation(plan, args.planOperationId, where)
    if (index.isErr()) return index
    const e = evaluateOperation(
      plan,
      index.unwrap().op,
      undefined,
      undefined,
      undefined,
      ctx.services.region2d,
    )
    const auto = e.feeds.mapOr<z.output<typeof AutoDTO>>(e.autoRequested ? 'on' : 'off', (r) =>
      typeof r.auto === 'string' ? r.auto : { unavailable: r.auto.unavailable },
    )
    const machine = plan.machine.map(machineLimits)
    const inputs = e.tool.isNone()
      ? null
      : (() => {
          const t = e.tool.unwrap()
          const g = e.feeds.unwrap().engagement
          return {
            materialClass: plan.stock.material.class,
            toolMaterial: t.toolMaterial.mapOr<string | null>(null, (m) => m),
            diameter: t.diameter.canonical,
            fluteCount: t.fluteCount.canonical,
            cornerRadius: t.effectiveCornerRadius.toNumber(),
            engagement:
              g.kind === 'stepover'
                ? { kind: g.kind, ae: g.ae }
                : g.kind === 'adaptive'
                  ? { kind: g.kind, ...(g.ae === undefined ? {} : { ae: g.ae }) }
                  : g.kind === 'helix'
                    ? { kind: g.kind, ap: g.ap }
                    : g.kind === 'chamfer'
                      ? {
                          kind: g.kind,
                          depth: g.depth,
                          ...(g.ap === undefined ? {} : { ap: g.ap }),
                          ...(g.plunge === undefined
                            ? {}
                            : { plungeEdgeDiameter: g.plunge.edgeDiameter }),
                          ...(g.offset === undefined ? {} : { offset: g.offset }),
                          ...(g.offsetLimit === undefined ? {} : { offsetLimit: g.offsetLimit }),
                        }
                      : g.kind === 'taper'
                        ? { kind: g.kind, depth: g.depth }
                        : g.kind === 'drill' && g.depth !== undefined
                          ? { kind: g.kind, depth: g.depth }
                          : { kind: g.kind },
            rigidity: machine.mapOr<string>(DEFAULT_RIGIDITY, (m) => m.rigidity),
            spindlePower: machine.andThen((m) => m.power).unwrapOr(null as unknown as number),
          }
        })()
    const fields = Object.fromEntries(
      FEED_FIELDS.map((f) => [
        f,
        e.feeds.mapOr(null, (r) =>
          r.fields[f].mapOr(null, (v) => ({
            value: v.value,
            unit: v.unit,
            source: v.source,
            ...adaptedOf(v),
            derivation: v.derivation === undefined ? null : v.derivation.map(stepToDTO),
          })),
        ),
      ]),
    ) as Record<FeedField, z.output<typeof FeedExplained>>
    const used = e.feeds
      .andThen((r) => r.used)
      .mapOr(null, (d) => ({
        dCalc: d.dCalc,
        vc: d.vc,
        fz: d.fz,
        chipThinning: d.chipThinning,
        Q: d.Q.unwrapOr(null as unknown as number),
        Pc: d.Pc.unwrapOr(null as unknown as number),
        spindleLoad: d.spindleLoad.unwrapOr(null as unknown as number),
      }))
    const finish = e.feeds
      .andThen((r) => r.finish)
      .mapOr(null, (f) => ({
        allowance: f.allowance,
        feedRate: f.feedRate,
        chipThinning: f.chipThinning,
        fz: f.fz,
        clamped: f.clamped,
      }))
    const arc = e.feeds
      .andThen((r) => r.arc)
      .mapOr(null, (a) => ({
        wallDiameter: a.wallDiameter,
        factor: a.factor,
        feedRate: a.feedRate,
        edgeChip: a.edgeChip,
      }))
    const concaveArcs = e.feeds
      .andThen((r) => r.concaveArcs)
      .mapOr(null, (a) => ({ belowRadius: a.belowRadius, floor: a.floor }))
    const presets = rankedPresetsOf(plan, e, ctx.services, Date.now())
    return Ok({ auto, inputs, fields, used, finish, arc, concaveArcs, ...presets })
  },
})

const staleList = defineQuery({
  name: 'plan.stale.list',
  summary:
    'List what is stale in a plan: operations changed or removed in the design or edited in the plan, library copies whose item changed or went.',
  args: z.object(PlanArg),
  result: z.object({
    pendingApply: z
      .boolean()
      .describe('Its inputs have changes not applied yet: this plan updates on Apply'),
    partRemoved: z.boolean(),
    partChanged: z
      .array(z.string())
      .describe('Part-level fields that differ from the design, e.g. generalTolerance, stock'),
    stock: z
      .object({
        state: z
          .enum(['changed', 'planOnly'])
          .describe(
            "changed: the design has a new stock (rebuild takes it); planOnly: only the plan's copy was updated from the library",
          ),
        plan: z.array(z.number()).describe('Length, width, thickness (mm) the plan cuts'),
        design: z.array(z.number()).describe("The part's"),
        shapes: z
          .array(z.string())
          .exactOptional()
          .describe("The plan's and the part's shape, unless both are blocks"),
      })
      .nullable()
      .describe("How the plan's stock differs from its part's; null = the same"),
    rebuildBlocked: z.string().nullable().describe('A draft that could not follow the design: why'),
    rebuildBlockedFields: z
      .array(z.string())
      .describe("The design part's fields that block the rebuild, e.g. operations.pocket1.depth"),
    operations: z.array(
      z.object({
        operationId: OperationIdSchema,
        changedInDesign: z.boolean(),
        removedFromDesign: z.boolean(),
        disabledInDesign: z
          .boolean()
          .describe('Switched off in Design (DF106): a rebuild leaves it out until enabled there'),
        editedInPlan: z.boolean(),
        designToolChanged: z
          .boolean()
          .describe("The design's tool field changed; a plan-assigned tool was kept"),
      }),
    ),
    libraryCopies: z.array(
      z.object({
        snapshotId: z.string(),
        kind: z.enum(['stock', 'tool', 'machine']),
        libraryItemId: z.string(),
        status: z.enum(['libraryChanged', 'libraryRemoved', 'libraryUnreadable']),
        blocked: z
          .string()
          .nullable()
          .describe("Why re-importing this copy can't be applied (it stays a notice)"),
        blockedFields: z
          .array(z.string())
          .describe(
            "The part's fields that don't fit the new stock, e.g. operations.pocket1.depth",
          ),
      }),
    ),
  }),
  run(doc, args, ctx) {
    return findPlanDTO(doc, args.planId, 'plan.stale.list').map((plan) => {
      const s = planStale(plan, doc, ctx.services.library?.lookup, ctx.services.region2d)
      return {
        pendingApply: planPendingApply(plan, ctx.apply?.pending() ?? []),
        partRemoved: s.partRemoved,
        partChanged: [...s.partChanged],
        stock:
          s.stock === null
            ? null
            : { state: s.stock.state, plan: [...s.stock.plan], design: [...s.stock.design] },
        rebuildBlocked: s.rebuildBlocked,
        rebuildBlockedFields: [...s.rebuildBlockedFields],
        operations: [...s.operations],
        libraryCopies: s.libraryCopies.map((c) => ({ ...c, blockedFields: [...c.blockedFields] })),
      }
    })
  },
})

const toolSuggest = defineQuery({
  name: 'plan.tool.suggest',
  summary:
    "Rank library tools passing a plan operation's checks (design tool match, material preset, already used, largest diameter), with reasons.",
  args: z.object(PlanOpArg),
  result: z.object({
    tools: z.array(
      z.object({
        toolLibraryItemId: z.string(),
        name: z.string(),
        diameter: z.number().describe('mm'),
        designTool: z.boolean().describe("The library tool of the design's specific tool"),
        matchesDesign: z.boolean().describe("Type and diameter (and RE) of the design's tool"),
        hasPreset: z.boolean(),
        usedInPlan: z.boolean(),
        reasons: z.array(z.string()),
      }),
    ),
  }),
  run(doc, args, ctx) {
    const where = 'plan.tool.suggest'
    const loaded = loadPlan(doc, args.planId, where)
    if (loaded.isErr()) return loaded
    const index = findPlanOperation(loaded.unwrap(), args.planOperationId, where)
    if (index.isErr()) return index
    const op = index.unwrap().op
    // DF1133: a roughing pass takes the tools its pass may be given
    const items = passToolItems(doc.plans[args.planId]!, op.id, {
      tools: libraryTools(ctx.services),
      units: doc.unitSystem,
      region2d: ctx.services.region2d,
    })
    if (items.isErr()) return Err(items.unwrapErr().withContext(where))
    return Ok({
      tools: suggestTools(loaded.unwrap(), op, items.unwrap(), ctx.services.region2d).map((t) => ({
        ...t,
        reasons: [...t.reasons],
      })),
    })
  },
})

/** A blocked finding's failing part fields for agents (`params.fields`, comma-separated paths). */
const fieldsParam = (fields: readonly string[]): Record<string, string> =>
  fields.length === 0 ? {} : { fields: fields.join(',') }

const ZRefCandidateSchema = z.object({
  surface: z.string(),
  label: z.string(),
  level: z.number().describe('Setup-frame Z of the surface, mm (≤ 0)'),
  at: z.tuple([z.number(), z.number()]).describe('Touch-off spot X, Y in the setup WCS, mm'),
  area: z.number().describe('Flat patch area, mm²'),
  small: z.boolean().describe('Room for the tool but not the touch plate'),
  top: z.boolean().describe("The setup's up face"),
  bridged: z.boolean().describe('The touch plate lies across cuts smaller than half of it'),
  blocked: z
    .literal(true)
    .optional()
    .describe('DF1592: the workholding covers every spot; do not use `at`'),
})
const ZRefPoint = z.tuple([z.number(), z.number()])
const ZRefPolygonSchema = z.object({
  outer: z.array(ZRefPoint),
  holes: z.array(z.array(ZRefPoint)),
})
const ZRefRunSchema = z.object({
  setupId: z.string(),
  planOperationId: z.string().describe("The tool run's first operation (stores a choice)"),
  toolNumber: z.number().int(),
  zRef: ZRefCandidateSchema.extend({
    chosen: z.boolean(),
    rule: z.enum(['top', 'facing', 'largest', 'chosen']),
    manual: z.boolean().describe('Confirmed by the user although the rules reject it (DF670)'),
  }).nullable(),
  onPlane: z
    .object({ below: z.number().optional() })
    .optional()
    .describe('DF1562: Z0 on the tilted setup’s plane, mm below the highest point left'),
  // DF1573, output only: the chosen surface and why it cannot be used
  unusable: z
    .object({
      label: z.string(),
      rule: z.enum(['notLevel', 'missing', 'notFlat', 'notYetCut', 'cutAway']),
    })
    .optional(),
  // DF1692, output only: the last run cut otherwise, or its X/Y zero moved: zRef.at is another place
  noSpot: z.literal(true).optional(),
  place: z
    .object({
      at: ZRefPoint.optional(),
      uncut: z.literal(true).optional(),
      ifUncut: z.literal(true).optional().describe('Uncut by the plan: check it on the piece'),
      cutSince: z
        .array(z.string())
        .optional()
        .describe('No spot known: find an uncut one; what cut the piece'),
      faced: z.object({ label: z.string(), lower: z.number().optional() }).optional(),
      raw: z
        .object({ off: z.number(), over: z.literal(true).optional() })
        .optional()
        .describe('DF1132: an uneven stock: its raw top may be off this much, mm'),
      blocked: z.literal(true).optional().describe('DF1592: no place clear of the workholding'),
    })
    .optional()
    .describe('DF978: the place on the stock top, with the faced surface that is not the one'),
  candidates: z.array(ZRefCandidateSchema),
  pickable: z
    .array(
      z.object({
        surface: z.string(),
        label: z.string(),
        level: z.number(),
        at: ZRefPoint.describe('Suggested spot, setup WCS mm'),
        area: z.number(),
        top: z.boolean(),
        eligible: z.boolean().describe('A candidate: no confirmation needed'),
        patch: z.array(ZRefPolygonSchema).describe('Flat patch: a spot outside it is over a cut'),
      }),
    )
    .describe(
      'DF670: surfaces to confirm with zRef { surface, at, manual: true }; only with a Z reference error or a confirmed choice',
    ),
  outline: z
    .object({
      patch: z.array(ZRefPolygonSchema).describe('The flat patch, setup WCS mm'),
      spotArea: z
        .array(ZRefPolygonSchema)
        .describe('Where the spot may lie: the patch eroded by the clearance radius'),
      clearance: z.number().describe('Room around the spot for the tool or plate, mm'),
      grid: z.number().describe('Spot grid, mm'),
      keepOut: z
        .array(
          z.object({
            item: z.string(),
            footprint: z.discriminatedUnion('kind', [
              z.object({ kind: z.literal('polygon'), points: z.array(ZRefPoint) }),
              z.object({ kind: z.literal('circle'), center: ZRefPoint, radius: z.number() }),
            ]),
            reach: z.number(),
          }),
        )
        .describe('Workholding in the way of a spot nearer than reach to its footprint, WCS mm'),
    })
    .nullable()
    .describe("The reference's outline for the viewport (left out of agents' results)"),
})

/** DF1692: a place before a start, once `cut` (`cutSincePlan`): never called uncut. */
const placeBefore = (p: TouchOffPlace | undefined, cut: readonly string[] | undefined) =>
  p === undefined || cut === undefined ? unproven(p) : noSpot(p, cut)

const placeDTO = (p: TouchOffPlace | undefined): Pick<z.output<typeof ZRefRunSchema>, 'place'> =>
  p === undefined
    ? {}
    : {
        place: {
          ...(p.at === undefined ? {} : { at: [p.at[0], p.at[1]] as [number, number] }),
          ...(p.uncut === undefined ? {} : { uncut: p.uncut }),
          ...(p.ifUncut === undefined ? {} : { ifUncut: p.ifUncut }),
          ...(p.cutSince === undefined ? {} : { cutSince: [...p.cutSince] }),
          ...(p.faced === undefined ? {} : { faced: { ...p.faced } }),
          ...(p.raw === undefined ? {} : { raw: { ...p.raw } }),
          ...(p.blocked === undefined ? {} : { blocked: p.blocked }),
        },
      }

const candidateDTO = (c: ZRefCandidate): z.output<typeof ZRefCandidateSchema> => ({
  surface: c.surface,
  label: c.label,
  level: c.level,
  at: [c.at[0], c.at[1]],
  area: c.area,
  small: c.small,
  top: c.top,
  bridged: c.bridged,
  ...(c.blocked === undefined ? {} : { blocked: c.blocked }),
})

const polygonsDTO = (ps: ZRefOutline['patch']) =>
  ps.map((p) => ({
    outer: p.outer.map((q): [number, number] => [q[0], q[1]]),
    holes: p.holes.map((h) => h.map((q): [number, number] => [q[0], q[1]])),
  }))

const pointDTO = (p: readonly [number, number]): [number, number] => [p[0], p[1]]

const outlineDTO = (o: ZRefOutline, keepOut: readonly KeepOut[]) => ({
  patch: polygonsDTO(o.patch),
  spotArea: polygonsDTO(o.spotArea),
  clearance: o.clearance,
  grid: o.grid,
  keepOut: keepOut.map((k) => ({
    item: k.item,
    footprint:
      k.footprint.kind === 'circle'
        ? { ...k.footprint, center: pointDTO(k.footprint.center) }
        : { kind: k.footprint.kind, points: k.footprint.points.map(pointDTO) },
    reach: k.reach,
  })),
})

const SetupLinksSchema = z.object({
  setupId: z.string(),
  links: z
    .object({
      count: z.number().int().describe('Links between operations of one tool run, no pause'),
      low: z.number().int().describe('Lowered below the clearance height'),
      atClearance: z.number().int(),
      seconds: z.number().nullable().describe('Their rapid time (s); null without a machine'),
      savedSeconds: z.number().nullable().describe('Saved against the clearance height (s)'),
      raised: z.number().int().describe('Runs of rapids raised to keep 1 mm over material'),
      raisedSeconds: z.number().nullable().describe('Time they add (s)'),
      lowered: z
        .array(
          z.object({
            from: z.string(),
            into: z.string(),
            trim: z.number().int(),
            tail: z.array(z.tuple([z.number(), z.number(), z.number()])),
            head: z.array(z.tuple([z.number(), z.number(), z.number()])),
            savedSeconds: z.number(),
            savedLength: z.number(),
          }),
        )
        .describe('Lowered links as rapids for the plan and run scenes (not in plan_get)'),
      raisedRuns: z
        .array(
          z.object({
            planOperationId: z.string(),
            seconds: z.number(),
            length: z.number(),
            edit: z.object({
              start: z.number().int(),
              count: z.number().int(),
              moves: z.array(TravelEditMoveSchema),
            }),
          }),
        )
        .describe('Raised runs per operation for the class totals and scenes (not in plan_get)'),
    })
    .nullable(),
})

export const warningList = defineQuery({
  name: 'plan.warning.list',
  summary:
    'List the checks of a plan: tool, feeds and order errors (they block toolpaths), machine and calculator warnings.',
  args: z.object(PlanArg),
  result: z.object({
    warnings: z.array(PlanWarningSchema),
    dismissed: z
      .array(PlanWarningSchema)
      .describe('Findings dismissed in this plan (DF893 PR2): out of warnings and every count'),
    pendingApply: z
      .boolean()
      .describe('Its inputs have changes not applied yet: the checks are outdated until Apply'),
    zRefs: z
      .array(ZRefRunSchema)
      .describe('Z reference and touch-off spot per tool run (DF69); empty without geometry'),
    links: z
      .array(SetupLinksSchema)
      .describe('Links between operations per setup (DF64); null until its toolpaths are current'),
    alignment: z
      .array(SetupAlignmentSchema)
      .describe('Work zero and alignment points of each setup that has either (alignment phase 1)'),
    alignmentSources: z
      .array(
        z.object({
          setupId: z.string(),
          sources: z.array(
            z.object({
              source: AlignmentSourceDtoSchema,
              name: z.string(),
              kind: z.enum(['point', 'hole', 'edge']),
              at: z.tuple([z.number(), z.number()]).describe('X, Y in the setup frame (mm)'),
            }),
          ),
        }),
      )
      .describe('Sources each setup may use for a point (the inspector menu; not in plan_get)'),
  }),
  run(stored, args, ctx) {
    const where = 'plan.warning.list'
    const dto = findPlanDTO(stored, args.planId, where)
    if (dto.isErr()) return dto
    // RE4: chamfers that are not cut have that finding only
    const doc = machinedDoc(stored, args.planId, ctx.services)
    // PW8: the machining view (a roughing pass's operations), findings on their owners
    const loaded = loadMachiningPlan(doc.plans[args.planId]!, stored.unitSystem, where)
    // DF198: the current toolpaths decide the placement findings of their setups
    const reach = loaded.isOk() ? planReach(doc, loaded.unwrap(), ctx.services) : undefined
    // DF1399, DF1410: what stays uncut is read from the moves where they are current
    const currentPaths = (): PathOf => {
      const cache = ctx.services.toolpaths
      if (cache === undefined) return () => undefined
      const made = planOperationInputs(doc, args.planId, undefined, ctx.services.region2d).mapOr(
        new Map<string, string>(),
        (v) => new Map(v.map((i) => [i.planOperationId, i.inputHash])),
      )
      return (id) => {
        const hash = made.get(id)
        return hash === undefined ? undefined : cache.get(hash)
      }
    }
    const findings: PlanWarning[] = loaded.isOk()
      ? [
          ...slopeStepsTools(
            planFindings(loaded.unwrap(), undefined, ctx.services.region2d, reach?.extents),
            doc.plans[args.planId]!,
            loaded.unwrap().part,
            libraryTools(ctx.services),
          ),
          ...(ctx.services.region2d === undefined
            ? []
            : shapeFindings(loaded.unwrap(), ctx.services.region2d, currentPaths())),
          ...designToolFindings(loaded.unwrap(), libraryTools(ctx.services), ctx.services.region2d),
          ...zRefFindings(loaded.unwrap(), ctx.services.region2d),
          ...alignmentFindings(loaded.unwrap(), ctx.services.region2d),
          ...zeroCutAwayFindings(loaded.unwrap(), ctx.services.region2d),
          ...pinHoleFindings(loaded.unwrap(), ctx.services.region2d),
          ...tabFindings(loaded.unwrap(), ctx.services.region2d),
          ...skinGoneFindings(loaded.unwrap(), ctx.services.region2d),
          ...skinThickFindings(loaded.unwrap(), doc.unitSystem, ctx.services.region2d),
          ...tabsGoneFindings(loaded.unwrap(), ctx.services.region2d),
          ...facingFindings(loaded.unwrap(), ctx.services.region2d),
          ...facingFinishFindings(loaded.unwrap()),
          ...rawTopFindings(loaded.unwrap(), ctx.services.region2d),
          // FR1: docs/modes/fits.md#findings
          ...planFitFindings(loaded.unwrap()),
          ...vBitAngleFindings(loaded.unwrap(), ctx.services.region2d),
          ...planWorkholdingFindings(doc, loaded.unwrap(), ctx.services),
          ...(reach?.findings ?? []),
        ]
      : [
          {
            code: 'plan.broken',
            severity: 'error',
            message: `the plan record does not load: ${loaded.unwrapErr().message}`,
            rule: 'load',
            params: {},
          },
        ]
    dropShadowedNoTool(findings)
    // DF135: an already-cut operation keeps its errors (they block its removal) and its cut
    // findings only (docs/modes/cut-state.md#what-a-cut-operation-means-in-its-plan)
    if (loaded.isOk()) {
      const cut = cutIds(loaded.unwrap().dto)
      for (let i = findings.length - 1; i >= 0; i--) {
        const f = findings[i]!
        if (
          f.planOperationId !== undefined &&
          cut.has(f.planOperationId) &&
          f.severity !== 'error' &&
          !f.code.startsWith('plan.cut')
        )
          findings.splice(i, 1)
      }
    }
    findings.push(...partFailedFindings(stored, args.planId, ctx.services))
    findings.push(...leftOutFindings(stored, args.planId, ctx.services))
    const stale = planStale(
      dto.unwrap(),
      stored,
      ctx.services.library?.lookup,
      ctx.services.region2d,
    )
    for (const c of stale.libraryCopies)
      if (c.blocked !== null)
        findings.push({
          code: 'plan.libraryBlocked',
          severity: 'warning',
          message: c.blocked,
          field: `snapshots.${c.snapshotId}`,
          rule: 'partFits',
          params: {
            snapshotId: c.snapshotId,
            libraryItemId: c.libraryItemId,
            ...fieldsParam(c.blockedFields),
          },
        })
    if (stale.rebuildBlocked !== null)
      findings.push({
        code: 'plan.rebuildBlocked',
        severity: 'warning',
        message: stale.rebuildBlocked,
        rule: 'partFits',
        params: fieldsParam(stale.rebuildBlockedFields),
      })
    findings.push(...stockShapeFindings(dto.unwrap()))
    findings.push(...stockChangedFindings(dto.unwrap(), stored, ctx.services.region2d))
    const runs = loaded.isOk() ? planZReferences(loaded.unwrap(), ctx.services.region2d) : []
    const keepOuts = loaded.isOk()
      ? zRefKeepOuts(loaded.unwrap(), ctx.services.region2d)
      : new Map<string, readonly KeepOut[]>()
    const places = new Map(
      loaded.isOk()
        ? loaded
            .unwrap()
            .setups.map((s) => [s.id, setupTouchOffs(loaded.unwrap(), s, ctx.services.region2d)])
        : [],
    )
    // DF1692: the last run cut the piece otherwise: no place on it is known to be uncut
    const cutBefore = cutSincePlan(dto.unwrap(), ctx.services.machine)
    // DF64: the links of every setup whose toolpaths are current, and their findings
    const links: z.output<typeof SetupLinksSchema>[] = []
    if (loaded.isOk()) {
      const plan = loaded.unwrap()
      const cache = ctx.services.toolpaths
      const inputs =
        cache === undefined
          ? undefined
          : planOperationInputs(doc, args.planId, undefined, ctx.services.region2d).mapOr<
              PlanOperationInput[] | undefined
            >(undefined, (v) => v)
      if (ctx.services.region2d !== undefined)
        findings.push(...regionFindings(plan, ctx.services.region2d, currentPaths()))
      const timed = plan.machine.isSome()
      for (const s of plan.setups) {
        findings.push(...clampFindings(s, plan))
        // DF1317: an earlier setup that cannot be generated: the material check does not know its cut
        const missing = unknownBefore(doc, plan, s, inputs, cache, ctx.services.region2d)
        if (missing.length > 0) findings.push(earlierUnknownFinding(plan, s, missing))
        const own =
          inputs === undefined || cache === undefined
            ? undefined
            : currentSetupLinks(
                inputs,
                cache,
                s,
                plan.stock,
                plan.machine,
                // DF225 T2: the travel pass starts from the earlier setups of the face
                currentSetupTravel(plan, inputs, cache, s, ctx.services.region2d),
              )
        if (own !== undefined && setupRetraction(s) === 'minimum')
          findings.push(
            ...linksFindings(
              s.id,
              own,
              timed,
              inputs!.filter((i) => i.setup.id === s.id).map((i) => i.planOperationId),
            ),
          )
        const program =
          inputs === undefined || cache === undefined
            ? undefined
            : currentSetup(plan, inputs, cache, s, own, ctx.services.region2d)
        // from the documents alone: also before the toolpaths are made
        findings.push(...misplacedCopyFindings(stored, plan.dto.id, s, ctx.services.region2d))
        findings.push(...bevelOvercutFindings(stored, plan.dto.id, s, ctx.services))
        if (program !== undefined)
          findings.push(
            ...currentOvercutFindings(stored, plan, inputs!, s, program, ctx.services),
            ...tipOnFloorFindings(stored, plan, s, program, ctx.services),
            // UXP2: the depth and the feeds against the machine, before the export
            ...programFindings(plan, s, program, findings),
          )
        // DF225 T1: the export's material check, once the toolpaths it needs are current
        const material =
          inputs === undefined || cache === undefined
            ? undefined
            : // the travel pass runs with full retraction too (DF225 T2)
              currentSetupMaterial(plan, inputs, cache, s, own, ctx.services.region2d)
        if (material !== undefined)
          findings.push(
            ...materialFindings(
              s.id,
              inputs!.filter((i) => i.setup.id === s.id),
              material,
              // DF891 PM2: Add margin on a slope finish's cutting hit
              material.isOk()
                ? currentSlopeMarginFixes(
                    plan,
                    inputs!,
                    cache!,
                    s,
                    own,
                    material.unwrap(),
                    ctx.services.region2d,
                  )
                : undefined,
              s.name,
              (i) =>
                chamferSteps(
                  plan,
                  inputs!.filter((x) => x.setup.id === s.id)[i]!,
                  libraryTools(ctx.services),
                ),
            ),
          )
        // DF904: a slope finish that takes the clearing's steps in layers says so; RE7: what a
        // chamfer's tool leaves sharp
        if (inputs !== undefined && cache !== undefined)
          findings.push(
            ...chamferReachFindings(
              inputs.filter((i) => i.setup.id === s.id),
              (i) => cache.get(i.inputHash),
              libraryTools(ctx.services),
              ctx.services.region2d,
            ),
            ...slopeLayerFindings(
              inputs.filter((i) => i.setup.id === s.id),
              (i) => cache.get(i.inputHash),
            ),
          )
        // SM-9: the nut, body and a wider shank against the stock as cut, once current
        const holder =
          inputs === undefined || cache === undefined
            ? undefined
            : currentSetupHolder(plan, inputs, cache, s, own, ctx.services.region2d)
        if (holder !== undefined) {
          findings.push(
            ...holderStockFindings(
              s.id,
              inputs!.filter((i) => i.setup.id === s.id),
              holder,
            ),
          )
        }
        // DF832: the laser module beside the spindle (docs/modes/module-clearance.md)
        findings.push(...moduleFindings(plan, s, holder?.module ?? [], holder?.program ?? []))
        const planned = (inputs ?? []).flatMap((i) =>
          i.setup.id === s.id ? [i.planOperationId] : [],
        )
        links.push({
          setupId: s.id,
          links: own === undefined ? null : linksSummaryDTO(own, timed, planned),
        })
      }
      // FR3: a roughing pass suggested by the time of its generated trial
      // (docs/modes/rough-suggestion.md#when-it-is-shown)
      if (cache !== undefined && inputs !== undefined)
        findings.push(
          // DF1143: a stepdown entered by hand, over twice as slow as the automatic one
          ...slowStepdownFindings(plan, inputs, (i) =>
            cache.has(i.inputHash) ? cache.get(i.inputHash) : undefined,
          ),
          // DF1279: an adaptive pass over twice as slow as the plain ones, as generated beside it
          ...slowAdaptiveFindings(inputs, (i) =>
            cache.has(i.inputHash) ? cache.get(i.inputHash) : undefined,
          ),
          // TP5: separate regions cut level by level, slower than one after the other
          ...regionOrderFindings(inputs, (i) =>
            cache.has(i.inputHash) ? cache.get(i.inputHash) : undefined,
          ),
          ...roughSuggestionFindings(doc, args.planId, {
            cache,
            tools: libraryTools(ctx.services),
            region2d: ctx.services.region2d,
            inputs,
          }),
          // DF1159: a slope's other pair, by the time of its generated trial
          ...slopePairFindings(doc, args.planId, {
            cache,
            region2d: ctx.services.region2d,
            inputs,
          }),
        )
    }
    if (loaded.isOk())
      findings.push(
        ...roughPassFindings(doc.plans[args.planId]!, loaded.unwrap().tools),
        ...toollessPassFindings(doc.plans[args.planId]!),
        // DF1187: a mark that no longer fits its pass
        ...cutPassFindings(doc.plans[args.planId]!),
      )
    // docs/modes/reference-model.md#match-with-the-model
    findings.push(...planModelFindings(stored, dto.unwrap(), ctx.services))
    // DF984: a better machining order is offered, where the plan can still take it
    if (
      loaded.isOk() &&
      ctx.services.region2d !== undefined &&
      checkAllowed(args.planId, dto.unwrap().status, 'plan.setup.update').isOk()
    )
      findings.push(...toolOrderFindings(dto.unwrap(), ctx.services.region2d))
    // DF893 PR2: the plan's dismissed findings apart, out of every count
    const named = namedPlanMessages(dto.unwrap(), ownerFindings(findings)).map((w) => ({
      ...w,
      params: { ...w.params },
    }))
    const split = splitDismissed(named, dto.unwrap().dismissed)
    return Ok({
      warnings: split.active,
      dismissed: split.dismissed,
      pendingApply: planPendingApply(dto.unwrap(), ctx.apply?.pending() ?? []),
      zRefs: runs
        .filter((r) => r.run >= 0)
        .map((r) => ({
          setupId: r.setupId,
          planOperationId: r.planOperationId,
          toolNumber: r.toolNumber,
          zRef:
            r.zRef === undefined
              ? null
              : {
                  ...candidateDTO(r.zRef),
                  chosen: r.zRef.chosen,
                  rule: r.zRef.rule,
                  manual: r.zRef.manual,
                },
          ...(r.onPlane === undefined
            ? {}
            : { onPlane: (cutBefore(r.setupId)?.length ?? 0) > 0 ? {} : { ...r.onPlane } }),
          ...(r.unusable === undefined ? {} : { unusable: { ...r.unusable } }),
          ...(cutBefore(r.setupId) === undefined ? {} : { noSpot: true as const }),
          ...placeDTO(
            placeBefore(places.get(r.setupId)?.get(r.planOperationId), cutBefore(r.setupId)),
          ),
          candidates: r.candidates.map(candidateDTO),
          pickable: r.pickable.map((p) => ({
            surface: p.surface,
            label: p.label,
            level: p.level,
            at: [p.at[0], p.at[1]] as [number, number],
            area: p.area,
            top: p.top,
            eligible: p.eligible,
            patch: polygonsDTO(p.patch),
          })),
          outline:
            r.outline === undefined
              ? null
              : outlineDTO(r.outline, keepOuts.get(r.planOperationId) ?? []),
        })),
      links,
      alignment: loaded.isOk() ? alignmentView(loaded.unwrap(), ctx.services.region2d) : [],
      alignmentSources: loaded.isOk()
        ? loaded.unwrap().setups.map((s) => ({
            setupId: s.id,
            sources: alignmentSources(loaded.unwrap(), s, ctx.services.region2d).map((o) => ({
              source: o.source,
              name: o.name,
              kind: o.kind,
              at: [
                Math.round(o.frame[0] * 1000) / 1000 || 0,
                Math.round(o.frame[1] * 1000) / 1000 || 0,
              ] as [number, number],
            })),
          }))
        : [],
    })
  },
  // DF630: findings computed through a 2D-library trap are not shown; the plan reads unchecked
  trapped: (e) => ({
    warnings: [trapFinding(e)],
    dismissed: [],
    pendingApply: false,
    zRefs: [],
    links: [],
    alignment: [],
    alignmentSources: [],
  }),
})

/**
 * The workholding findings of a plan (docs/modes/workholding.md#collision-check): the move check
 * runs on each setup whose toolpaths are all current in the cache.
 */
function planWorkholdingFindings(
  doc: ProjectDoc,
  plan: LoadedPlan,
  services: Services,
): PlanWarning[] {
  const inputs = planOperationInputs(doc, plan.dto.id, undefined, services.region2d)
  const cache = services.toolpaths
  return workholdingFindings(
    plan,
    // DF135: already-cut operations are not in the program
    inputs.isOk() ? inputs.unwrap().filter((i) => i.cut !== true) : undefined,
    (i) => cache?.get(i.inputHash),
    services.region2d,
  )
}

/**
 * DF198 SP3 (docs/modes/stock-placement.md#checks-that-use-it): each placed setup's toolpaths
 * that are current in the cache, with the touch-off spots its tool runs rapid to, against the
 * reach (`outsideReach` per operation); the export checks its program's final moves the same
 * way. DF255: every setup's current toolpaths against the travel and work area on its unplaced
 * axes (`toolpathSpanFindings`). `extents`: the placed setups whose toolpaths are all current,
 * for `planFindings` (there the toolpaths decide over the cut extent,
 * docs/modes/stock-placement.md#implementation-notes-sp3-follow-ups).
 */
function planReach(
  doc: ProjectDoc,
  plan: LoadedPlan,
  services: Services,
): { findings: PlanWarning[]; extents: Map<string, ToolpathExtent> } {
  const extents = new Map<string, ToolpathExtent>()
  const cache = services.toolpaths
  if (cache === undefined || plan.machine.isNone()) return { findings: [], extents }
  const machine = plan.machine.unwrap()
  const inputs = planOperationInputs(doc, plan.dto.id, undefined, services.region2d)
  if (inputs.isErr()) return { findings: [], extents }
  const part = plan.dto.design.part
  const findings = plan.setups.flatMap((setup) => {
    // DF135: already-cut operations are not in the program
    const kept = inputs.unwrap().filter((i) => i.setup.id === setup.id && i.cut !== true)
    const spots = touchOffSpots(
      setupZReferences(plan, setup.id, services.region2d),
      kept.map((i) => ({ id: i.planOperationId, tool: i.toolSnapshotId })),
    )
    const ops = kept.flatMap((input) => {
      const tp = cache.get(input.inputHash)
      if (tp === undefined) return []
      const id = input.planOperationId
      const label = planOpLabel(part, {
        designOperationIds: input.operations.map((o) => o.id),
        ...aidName(plan.dto, id),
      })
      const touchOff = spots.get(id)
      return [
        {
          planOperationId: id,
          label,
          ...toolpathSpan(tp),
          ...facingRows(input),
          ...(touchOff && { touchOff }),
        },
      ]
    })
    const spans = toolpathSpanFindings(machine, setup, ops)
    if (setup.placement === undefined) return spans
    // SM-10: a tilted setup's toolpaths from its posed stock's low side (`placementZero`)
    const zero = placementZero(plan, setup, setupZero(plan, setup, services.region2d))
    if (ops.length > 0 && ops.length === kept.length)
      extents.set(setup.id, toolpathExtent(zero, ops))
    return [...spans, ...toolpathReachFindings(machine, setup, zero, ops)]
  })
  return { findings, extents }
}

export const PLAN_COMMANDS: readonly AnyCommand[] = [
  planCreate,
  planDuplicate,
  planUpdate,
  planRemove,
  planStatusSet,
  planRebuild,
  libraryItemUpdate,
  designOperationUpdate,
  designOperationRevert,
  machineSet,
  setupUpdate,
  setupSplit,
  setupMerge,
  setupMove,
  planAlignmentSet,
  planAidSet,
  operationUpdate,
  cutMarksClear,
  operationMove,
  toolAssign,
  workholdingSet,
]

export const PLAN_QUERIES: readonly QueryDef[] = [
  planList,
  planGet,
  operationList,
  operationFeedsGet,
  passTypes,
  staleList,
  toolSuggest,
  warningList,
]
