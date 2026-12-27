/**
 * TP5: `plan.check` `regionFaster`, the price of cutting separate regions (a pattern's cells,
 * letters) level by level, the default because it spares the walls between them. The pass is
 * generated once more with `order: 'region'` in a trial plan at the end of `plan.toolpath.generate`
 * (as `slow-adaptive.ts`); what it gave is kept with the toolpath, so an edit only looks it up.
 * Offered only where every wall between two regions is thick for its height; never set by itself.
 * Doc: docs/modes/rough-suggestion.md#region-by-region-tp5
 */
import type { AppResult } from '../../shared/result'
import type { Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { pocketRegion } from '../geometry/outline'
import type { OperationGeometry } from '../geometry/model'
import type { ProjectDoc } from '../project/document'
import type { ToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import type { PlanWarning } from './checks'
import { planOperationInputs, type PlanOperationInput } from './inputs'
import { ownsTool } from './passes/fields'
import { targetOf } from './passes/persisted'
import { loadPlan } from './plan'
import type { PlanDTO } from './plan.dto'
import { planGeometry } from './through'

/**
 * A wall between two regions may be this many times as high as it is thick: half of
 * `PATTERN_TALL_WEB_RATIO`, as region by region cuts beside a wall already free on its other side.
 */
export const REGION_WALL_RATIO = 4
/** Region by region is named only when it saves at least this share of the generated time… */
export const REGION_MIN_SHARE = 0.1
/** …and at least this much (s). */
export const REGION_MIN_SAVED = 30
/** At most this many operations (the longest first) get a trial per generation job. */
export const REGION_MAX_TRIALS = 6

/** One operation cut level by level and the trial plan that cuts it region by region. */
export interface RegionTrial {
  readonly planOperationId: string
  readonly now: Toolpath
  readonly input: PlanOperationInput
  readonly doc: ProjectDoc
  readonly trialPlanId: string
}

/** The seconds region by region, by toolpath, for the `inputHash` it was compared under. */
const compared = new WeakMap<Toolpath, { readonly inputHash: string; readonly seconds: number }>()

const cached = (cache: ToolpathCache, i: PlanOperationInput): Toolpath | undefined =>
  cache.has(i.inputHash) ? cache.get(i.inputHash) : undefined

/**
 * Whether every wall between two pieces of `region` is at least `depth` / `REGION_WALL_RATIO`
 * thick: grown by half of that, no two pieces meet. A 2D-library error is a no.
 */
export function wallsAreThick(region: Region, depth: number, port: Region2dPort): boolean {
  return port
    .offset(region, -depth / REGION_WALL_RATIO / 2)
    .mapOr(false, (grown) => grown.pieces.length === region.pieces.length)
}

/** Whether cutting `input` region by region is safe to offer (its time aside). */
function offered(
  input: PlanOperationInput,
  geometry: ReadonlyMap<string, OperationGeometry>,
  port: Region2dPort,
): boolean {
  const s = input.strategy
  const op = input.operations.length === 1 ? geometry.get(input.operations[0]!.id) : undefined
  if (s.kind !== 'pocket' || s.order !== undefined || input.cut === true) return false
  // after a roughing the walls stand free already, and the generator has no such order
  if (input.restAfter !== undefined || input.roughingFloor !== undefined) return false
  if (op?.kind !== 'pocket' || op.slope !== undefined) return false
  // no floor holds the walls (or the part) once it is through
  if (op.through === true) return false
  const { region, depth } = pocketRegion(op)
  return region.pieces.length > 1 && wallsAreThick(region, depth, port)
}

/** A copy of the plan with operation `op`'s own clearing pass cut by region, as the fix sets it. */
function regionPlan(stored: PlanDTO, op: string, id: string): PlanDTO | undefined {
  const plan = JSON.parse(JSON.stringify(stored)) as PlanDTO
  plan.id = id
  const pass = plan.setups
    .flatMap((s) => s.passes)
    .find((p) => p.enabled && !ownsTool(p.type) && targetOf(p, op) !== undefined)
  // the order is the whole pass's: not offered where other operations share it
  if (pass?.type !== 'clear' || pass.targets.length !== 1) return undefined
  pass.params = { ...pass.params, order: 'region' }
  return plan
}

/** The operations among `inputs` whose order may be offered, not compared yet; longest first. */
export function regionTrials(
  doc: ProjectDoc,
  planId: string,
  cache: ToolpathCache,
  inputs: readonly PlanOperationInput[],
  port: Region2dPort | undefined,
): RegionTrial[] {
  const stored = doc.plans[planId]
  if (stored === undefined || port === undefined) return []
  const tiles = new Set(
    stored.setups.flatMap((s) => s.operations.flatMap((o) => (o.tileOf === undefined ? [] : o.id))),
  )
  // the cheap tests first
  const long = inputs.flatMap((input) => {
    const now = cached(cache, input)
    return now === undefined ||
      input.strategy.kind !== 'pocket' ||
      now.stats.estimatedSeconds < REGION_MIN_SAVED ||
      compared.get(now)?.inputHash === input.inputHash ||
      tiles.has(input.planOperationId)
      ? []
      : [{ input, now }]
  })
  if (long.length === 0) return []
  const plan = loadPlan(doc, planId, 'regionTrials')
  if (plan.isErr()) return []
  const geometry = planGeometry(plan.unwrap(), port)
  return long
    .filter(({ input }) => offered(input, geometry, port))
    .sort((a, b) => b.now.stats.estimatedSeconds - a.now.stats.estimatedSeconds)
    .slice(0, REGION_MAX_TRIALS)
    .flatMap(({ input, now }): RegionTrial[] => {
      const planOperationId = input.planOperationId
      // never a stored plan's id: they have no `~`
      const trialPlanId = `${planId}~region~${planOperationId}`
      const trial = regionPlan(stored, planOperationId, trialPlanId)
      return trial === undefined
        ? []
        : [
            {
              planOperationId,
              now,
              input,
              doc: { ...doc, plans: { ...doc.plans, [trialPlanId]: trial } },
              trialPlanId,
            },
          ]
    })
}

/** The trial's input of the operation compared. */
export const regionTrialInputs = (
  t: RegionTrial,
  region2d: Region2dPort | undefined,
): AppResult<PlanOperationInput[]> =>
  planOperationInputs(t.doc, t.trialPlanId, [t.planOperationId], region2d)

/** Keeps what a generated trial gave with the toolpath it is held against. */
export function keepRegion(
  t: RegionTrial,
  cache: ToolpathCache,
  inputs: readonly PlanOperationInput[],
): void {
  const own = inputs.find((i) => i.planOperationId === t.planOperationId)
  const tp = own === undefined ? undefined : cached(cache, own)
  if (tp !== undefined)
    compared.set(t.now, { inputHash: t.input.inputHash, seconds: tp.stats.estimatedSeconds })
}

/** The notes of the plan's operations whose toolpaths are current. */
export function regionOrderFindings(
  inputs: readonly PlanOperationInput[],
  current: (input: PlanOperationInput) => Toolpath | undefined,
): PlanWarning[] {
  return inputs.flatMap((input): PlanWarning[] => {
    if (input.cut === true || input.strategy.kind !== 'pocket') return []
    const tp = current(input)
    const c = tp === undefined ? undefined : compared.get(tp)
    if (tp === undefined || c?.inputHash !== input.inputHash) return []
    const before = tp.stats.estimatedSeconds
    const saved = before - c.seconds
    if (saved < REGION_MIN_SAVED || saved < REGION_MIN_SHARE * before) return []
    const params = { seconds: Math.round(c.seconds), before: Math.round(before) }
    return [
      {
        code: 'plan.check',
        severity: 'info',
        planOperationId: input.planOperationId,
        field: 'order',
        rule: 'regionFaster',
        message:
          `cutting level by level takes ${params.before} s here, each region to its floor ${params.seconds} s; ` +
          "level by level loads the walls between the regions less; set the pass's order to region to use the other",
        params,
      },
    ]
  })
}
