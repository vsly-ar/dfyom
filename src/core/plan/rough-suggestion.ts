/**
 * FR3: a roughing pass with a bigger library tool, suggested by time. The operations looked at,
 * the arithmetic ranking of the tools `roughingTool` allows, the trial plan that holds the pass
 * Add would add, and the `plan.roughSuggestion` finding read from the generated trial toolpaths.
 * The generation itself is `plan.toolpath.generate`'s tail (`toolpath/generate.ts`).
 * Doc: docs/modes/rough-suggestion.md
 */
import { finish, type Stepped } from '../workers/steps'
import { Err, Ok, type AppResult } from '../../shared/result'
import type { Region2dPort } from '../geometry/2d/port'
import { keepable, trapCount } from '../geometry/2d/traps'
import type { LibraryItem } from '../library/library-item'
import { Tool } from '../library/tool'
import type { ProjectDoc, UnitSystem } from '../project/document'
import type { ToolpathCache } from '../toolpath/cache'
import { toolCopyOf } from './build'
import type { PlanWarning } from './checks'
import { cutIds } from './cut'
import { machiningDTO } from './passes/roughing'
import { evaluateOperation } from './evaluate'
import type { ResolvedFeeds } from './feeds'
import { planOperationInputs, type PlanOperationInput } from './inputs'
import { keptAnswers } from './kept-by-content'
import { isSettled, settleView } from './kept-plan'
import { editPasses } from './passes/edit'
import {
  operationKindOf,
  orderedPasses,
  passSetupOf,
  passTypesOf,
  roughable,
  targetOf,
} from './passes/persisted'
import { roughingTools } from './passes/rough-tool'
import { roughPlanOperationId } from './passes/roughing'
import { loadPlan, type LoadedPlan } from './plan'
import type { PlanDTO, PlanOperationDTO } from './plan.dto'
import { changeTool } from './set-stickout'

/** An operation whose generated toolpath is shorter (s) is not looked at. */
export const SUGGEST_MIN_SECONDS = 180
/** A suggestion is shown when it saves at least this many seconds… */
export const SUGGEST_MIN_SAVED = 60
/** …and at least this share of the operation's time. */
export const SUGGEST_MIN_SHARE = 0.2
/** A manual tool change and touch-off (s); 0 for a tool the setup already uses. */
export const TOOL_CHANGE_SECONDS = 60
/** At most this many operations (the longest first) get a trial per generation job. */
export const SUGGEST_MAX_OPERATIONS = 3

/** What a suggestion reads besides the document. */
export interface SuggestContext {
  readonly cache: ToolpathCache
  readonly tools: readonly LibraryItem[]
  readonly region2d?: Region2dPort | undefined
  /** The plan's current inputs, when the caller has them (else computed). */
  readonly inputs?: readonly PlanOperationInput[] | undefined
}

/** The best roughing tool of one operation, with the trial plan that adds its pass. */
export interface RoughTrial {
  readonly planOperationId: string
  readonly item: LibraryItem
  readonly tool: Tool
  /** The operation's generated time now (s). */
  readonly seconds: number
  /** The arithmetic estimate with the roughing pass (s, tool change included). */
  readonly estimate: number
  /** The tool change the pass adds (s). */
  readonly toolChange: number
  /** The document with the trial plan under `trialPlanId`. */
  readonly doc: ProjectDoc
  readonly trialPlanId: string
}

/** The key the trial plan of `planId` is kept under (never a stored plan's: ids have no `~`). */
export const trialPlanIdOf = (planId: string): string => `${planId}~rough`

/** Snapshot ids and time of the trial's tool copy: fixed, so the trial's hashes are stable. */
const TRIAL_NOW = '2000-01-01T00:00:00.000Z'

interface KeptTrial {
  readonly item: LibraryItem
  readonly units: UnitSystem
  readonly trial: PlanDTO
}
/** The trials of a committed plan, by operation: every reading of the findings asks for them. */
const keptTrials = new WeakMap<PlanDTO, Map<string, readonly KeptTrial[]>>()

/**
 * The document with plan `planId`'s trial: the `rough` pass `plan.operation.update { passes:
 * [{ type: 'rough', tool }] }` adds to operation `planOperationId`, with `item`'s copy.
 */
export function roughTrialDoc(
  doc: ProjectDoc,
  planId: string,
  planOperationId: string,
  item: LibraryItem,
): AppResult<{ doc: ProjectDoc; trialPlanId: string }> {
  const where = 'roughTrialDoc'
  const stored = doc.plans[planId]
  if (stored === undefined) return Ok({ doc, trialPlanId: planId })
  const trialPlanId = trialPlanIdOf(planId)
  const withTrial = (trial: PlanDTO) => ({
    doc: { ...doc, plans: { ...doc.plans, [trialPlanId]: trial } },
    trialPlanId,
  })
  const keep = keptAnswers.on && isSettled(stored)
  const known = keep ? keptTrials.get(stored)?.get(planOperationId) : undefined
  const had = known?.find((k) => k.item === item && k.units === doc.unitSystem)
  if (had !== undefined) return Ok(withTrial(had.trial))
  const trial = JSON.parse(JSON.stringify(stored)) as PlanDTO
  trial.id = trialPlanId
  const op = trial.setups.flatMap((s) => s.operations).find((o) => o.id === planOperationId)
  const setup = op === undefined ? undefined : passSetupOf(trial, op)
  const kind = op === undefined ? undefined : operationKindOf(trial, op)
  if (op === undefined || setup === undefined || kind === undefined)
    return Ok({ doc, trialPlanId: planId })
  const edited = editPasses(
    trial,
    op,
    kind,
    setup.passes,
    [{ type: 'rough' }],
    doc.unitSystem,
    () => false,
    where,
  )
  if (edited.isErr()) return Err(edited.unwrapErr())
  setup.passes = orderedPasses({ ...setup, passes: edited.unwrap().passes })
  const pass = setup.passes.find((p) => p.type === 'rough' && targetOf(p, op.id) !== undefined)
  if (pass === undefined) return Ok({ doc, trialPlanId: planId })
  let n = 0
  const copy = toolCopyOf(trial, item, {
    ids: { next: (p) => `${p}-trial-${++n}` },
    now: TRIAL_NOW,
  })
  if (copy.isErr()) return Err(copy.unwrapErr())
  changeTool(trial, pass, copy.unwrap())
  if (keep) {
    // nothing changes the trial from here on: what is derived from it is kept as the plan's is
    settleView(trial, stored)
    const own = keptTrials.get(stored) ?? new Map<string, readonly KeptTrial[]>()
    keptTrials.set(
      stored,
      own.set(planOperationId, [{ item, units: doc.unitSystem, trial }, ...(known ?? [])]),
    )
  }
  return Ok(withTrial(trial))
}

/**
 * Material removal rate (mm³/min) of feeds: feed × stepdown × stepover (a profile without a
 * stepover: the tool's width), the feed within the machine's X/Y maximum.
 */
function removalRate(
  feeds: ResolvedFeeds,
  diameter: number,
  maxFeed: number | undefined,
): number | undefined {
  const f = feeds.fields.feedRate
  const ap = feeds.fields.stepdown
  if (f.isNone() || ap.isNone()) return undefined
  const ae = feeds.fields.stepover.mapOr(diameter, (v) => v.value)
  const feed = Math.min(f.unwrap().value, maxFeed ?? Infinity)
  const rate = feed * ap.unwrap().value * ae
  return rate > 0 ? rate : undefined
}

/** The generated time (s) of `input`'s toolpath, when it is cached. */
function cachedSeconds(cache: ToolpathCache, input: PlanOperationInput | undefined) {
  if (input === undefined || !cache.has(input.inputHash)) return undefined
  return cache.get(input.inputHash)?.stats.estimatedSeconds
}

/** Library item ids of the tools setup `setupId` of `plan` already uses (operations and passes). */
function setupToolItems(plan: PlanDTO, op: PlanOperationDTO): ReadonlySet<string> {
  const setup = passSetupOf(plan, op)
  const ids = [
    ...(setup?.operations.map((o) => o.tool) ?? []),
    ...(setup?.passes.map((p) => p.tool) ?? []),
  ]
  const out = new Set<string>()
  for (const id of ids) {
    const item = plan.snapshots.find((s) => s.id === id)?.libraryItemId
    if (item !== undefined) out.add(item)
  }
  return out
}

/** The operations of `stored` a roughing pass may be suggested for (time not yet read). */
function lookedAt(stored: PlanDTO): PlanOperationDTO[] {
  const cut = cutIds(machiningDTO(stored))
  return stored.setups.flatMap((s) =>
    s.operations.filter((o) => {
      if (o.aid !== undefined || o.tileOf !== undefined || o.tool === undefined || cut.has(o.id))
        return false
      if (!passTypesOf(stored, o).includes('rough')) return false
      if (s.passes.some((p) => p.type === 'rough' && targetOf(p, o.id) !== undefined)) return false
      const d = stored.design.part.operations.find((x) => x.id === o.designOperationIds[0])
      return roughable(d) && !(d.kind === 'pocket' && d.featureRole === 'hex')
    }),
  )
}

/**
 * The trials of plan `planId`: per looked-at operation of at least `SUGGEST_MIN_SECONDS`, the
 * library tool with the lowest estimate, when even that optimistic estimate saves the threshold;
 * the longest operations first, at most `SUGGEST_MAX_OPERATIONS`. Pure arithmetic over the
 * plan's feeds: no toolpath is generated. Anything unreadable leaves the operation out.
 */
export function roughTrials(doc: ProjectDoc, planId: string, c: SuggestContext): RoughTrial[] {
  return finish(roughTrialSteps(doc, planId, c))
}

/** `roughTrials`, giving way before every operation and tool it looks at (DF1260). */
export function* roughTrialSteps(
  doc: ProjectDoc,
  planId: string,
  c: SuggestContext,
): Stepped<RoughTrial[]> {
  const stored = doc.plans[planId]
  if (stored === undefined || c.tools.length === 0) return []
  const ops = lookedAt(stored)
  if (ops.length === 0) return []
  // the cheap test first: the last toolpath of an operation is long enough
  const long = ops.filter(
    (o) =>
      (c.cache.last(planId, o.id)?.toolpath.stats.estimatedSeconds ?? 0) >= SUGGEST_MIN_SECONDS,
  )
  if (long.length === 0) return []
  const loaded = loadPlan(doc, planId, 'roughTrials')
  if (loaded.isErr()) return []
  const plan = loaded.unwrap()
  const inputs =
    c.inputs ??
    planOperationInputs(doc, planId, undefined, c.region2d).mapOr<PlanOperationInput[]>(
      [],
      (v) => v,
    )
  const maxFeed = plan.machine.mapOr<number | undefined>(undefined, (m) =>
    Math.min(m.maxFeedRate.x.canonical, m.maxFeedRate.y.canonical),
  )
  const out: RoughTrial[] = []
  for (const op of long) {
    yield
    const seconds = cachedSeconds(
      c.cache,
      inputs.find((i) => i.planOperationId === op.id),
    )
    if (seconds === undefined || seconds < SUGGEST_MIN_SECONDS) continue
    const trial = yield* bestTrial(doc, planId, plan, op, seconds, maxFeed, c)
    if (trial !== undefined) out.push(trial)
  }
  return out.sort((a, b) => b.seconds - a.seconds).slice(0, SUGGEST_MAX_OPERATIONS)
}

interface Allowed {
  readonly units: UnitSystem
  readonly port: Region2dPort | undefined
  readonly tools: readonly LibraryItem[]
  readonly items: readonly LibraryItem[]
}
const keptAllowed = new WeakMap<PlanDTO, Map<string, Allowed>>()

/**
 * `roughingTools` for operation `id`, kept by the plan's record for the same library tools:
 * Generate asks for its trials, and every reading of the findings after it (KE5). Undefined: a trap.
 */
function allowedTools(
  plan: PlanDTO,
  id: string,
  units: UnitSystem,
  { tools, region2d: port }: SuggestContext,
): readonly LibraryItem[] | undefined {
  const own = keptAllowed.get(plan)
  const k = own?.get(id)
  if (
    keptAnswers.on &&
    k?.units === units &&
    k.port === port &&
    k.tools.length === tools.length &&
    k.tools.every((t, i) => t === tools[i])
  )
    return k.items
  const traps = trapCount(port)
  const items = roughingTools(plan, [id], { tools, units, region2d: port })
  if (items.isErr()) return undefined
  if (keptAnswers.on && isSettled(plan) && keepable(port, traps))
    keptAllowed.set(plan, (own ?? new Map()).set(id, { units, port, tools, items: items.unwrap() }))
  return items.unwrap()
}

function* bestTrial(
  doc: ProjectDoc,
  planId: string,
  plan: LoadedPlan,
  op: PlanOperationDTO,
  seconds: number,
  maxFeed: number | undefined,
  c: SuggestContext,
): Stepped<RoughTrial | undefined> {
  const own = plan.tools.get(op.tool!)
  const ownOp = plan.operations.find((o) => o.id === op.id)
  if (own === undefined || ownOp === undefined) return undefined
  const ownFeeds = evaluateOperation(plan, ownOp, undefined, undefined, undefined, c.region2d).feeds
  const ownRate = ownFeeds.isNone()
    ? undefined
    : removalRate(ownFeeds.unwrap(), own.diameter.canonical, maxFeed)
  if (ownRate === undefined) return undefined
  const bigger = allowedTools(plan.dto, op.id, doc.unitSystem, c)?.filter(
    (i) => i.values instanceof Tool && i.values.diameter.canonical > own.diameter.canonical + 1e-9,
  )
  const first = bigger?.[0]
  if (bigger === undefined || first === undefined) return undefined
  yield
  // one trial plan reads every candidate's feeds (its pass's settings, the candidate's tool)
  const base = roughTrialDoc(doc, planId, op.id, first)
  if (base.isErr()) return undefined
  const trialPlan = loadPlan(base.unwrap().doc, base.unwrap().trialPlanId, 'roughTrials')
  if (trialPlan.isErr()) return undefined
  const roughOp = trialPlan.unwrap().operations.find((o) => o.id === roughPlanOperationId(op.id))
  if (roughOp === undefined) return undefined
  const used = setupToolItems(doc.plans[planId]!, op)
  let best: { item: LibraryItem; tool: Tool; estimate: number; toolChange: number } | undefined
  for (const item of bigger) {
    yield
    const tool = item.values as Tool
    const feeds = evaluateOperation(trialPlan.unwrap(), roughOp, tool, undefined, c.region2d).feeds
    const rate = feeds.isNone()
      ? undefined
      : removalRate(feeds.unwrap(), tool.diameter.canonical, maxFeed)
    if (rate === undefined) continue
    const toolChange = used.has(item.id) ? 0 : TOOL_CHANGE_SECONDS
    const estimate = (seconds * ownRate) / rate + toolChange
    if (best === undefined || estimate < best.estimate - 1e-9)
      best = { item, tool, estimate, toolChange }
  }
  if (best === undefined || !saves(seconds, best.estimate)) return undefined
  const trial = best.item === first ? base : roughTrialDoc(doc, planId, op.id, best.item)
  if (trial.isErr()) return undefined
  return {
    planOperationId: op.id,
    item: best.item,
    tool: best.tool,
    seconds,
    estimate: best.estimate,
    toolChange: best.toolChange,
    ...trial.unwrap(),
  }
}

/** Whether `after` (s, tool change included) saves the threshold on `before`. */
const saves = (before: number, after: number): boolean =>
  before - after >= SUGGEST_MIN_SAVED - 1e-9 && before - after >= SUGGEST_MIN_SHARE * before - 1e-9

/** The trial's inputs of the roughing operation and of the operation it roughs. */
export function trialInputs(
  trial: RoughTrial,
  region2d: Region2dPort | undefined,
): AppResult<PlanOperationInput[]> {
  return planOperationInputs(
    trial.doc,
    trial.trialPlanId,
    [roughPlanOperationId(trial.planOperationId), trial.planOperationId],
    region2d,
  )
}

/**
 * `plan.roughSuggestion` (info) of plan `planId`: each trial whose roughing and rest toolpaths
 * are cached and save the threshold, with the generated times and the fix's arguments.
 */
export function roughSuggestionFindings(
  doc: ProjectDoc,
  planId: string,
  c: SuggestContext,
): PlanWarning[] {
  return roughTrials(doc, planId, c).flatMap((t): PlanWarning[] => {
    const got = trialInputs(t, c.region2d)
    if (got.isErr()) return []
    const rough = cachedSeconds(
      c.cache,
      got.unwrap().find((i) => i.planOperationId === roughPlanOperationId(t.planOperationId)),
    )
    const rest = cachedSeconds(
      c.cache,
      got.unwrap().find((i) => i.planOperationId === t.planOperationId),
    )
    if (rough === undefined || rest === undefined) return []
    const after = rough + rest
    if (!saves(t.seconds, after + t.toolChange)) return []
    const saved = t.seconds - after - t.toolChange
    const round = (v: number) => Math.round(v * 10) / 10
    const name = t.tool.name
    return [
      {
        code: 'plan.roughSuggestion',
        severity: 'info',
        planOperationId: t.planOperationId,
        field: 'passes.rough',
        rule: 'faster',
        message:
          `a roughing pass with ${name} (Ø ${Math.round(t.tool.diameter.canonical * 1000) / 1000} mm) first takes ` +
          `${Math.round(after)} s instead of ${Math.round(t.seconds)} s (saves ${Math.round(saved)} s` +
          `${t.toolChange > 0 ? ` with a ${t.toolChange} s tool change` : ''}): plan.operation.update ` +
          `passes [{ type: 'rough', tool: '${t.item.id}' }]`,
        params: {
          tool: t.item.id,
          toolName: name,
          diameter: Math.round(t.tool.diameter.canonical * 1000) / 1000,
          seconds: round(t.seconds),
          suggestedSeconds: round(after),
          roughSeconds: round(rough),
          restSeconds: round(rest),
          toolChange: t.toolChange,
          saved: round(saved),
        },
      },
    ]
  })
}
