/**
 * What every pass generator shares (proposal PW2): the plan operation's input, the geometry of
 * the pass's targets in the face frame, the setup's stock and WCS, the tool and the inputs'
 * common fields. Built by `requestOf` (toolpath/inputs.ts) once per generating pass.
 * Doc: docs/architecture/workers.md#plan-operation-to-generator-input
 */
import { None, Ok, fail, type AppResult, type Option } from '../../../shared/result'
import type { Region2dPort } from '../../geometry/2d/port'
import type { OperationGeometry, StockGeometry } from '../../geometry/model'
import type { MaterialBand } from '../../geometry/through-depth'
import type { Machine } from '../../library/machine'
import { FEED_FIELD_LABEL, type ResolvedFeeds } from '../../plan/feeds'
import type { PlanOperationInput } from '../../plan/inputs'
import type { DerivedPass } from '../../plan/passes/model'
import type { FeedField } from '../../plan/plan.dto'
import type { AxisRates, CuttingParams, ToolpathTool } from '../model'
import type { PlannerSettings } from '../motion-time'
import type { GeneratorRequest } from '../request'
import type { SetupWcs } from '../wcs'
import { engagementDeg, engagementFeedApplies } from '../engagement-feed'
import type { FrameWaste } from './waste'

export const WHERE = 'toGeneratorInputs'

/** The fields every generator input of a plan operation starts with. */
export interface InputBase {
  readonly planOperationId: string
  readonly tool: ToolpathTool
  readonly heights: { readonly clearanceHeight: number; readonly retractHeight: number }
  readonly stock: StockGeometry
  readonly maxFeedRate?: AxisRates
  readonly planner?: PlannerSettings
}

export interface RequestContext {
  readonly input: PlanOperationInput
  readonly region2d: Region2dPort | undefined
  /** The plan operation's id. */
  readonly id: string
  /** The pass's targets as the generators read them (face frame, through depths applied). */
  readonly targets: readonly OperationGeometry[]
  /** The stock as seen in the setup. */
  readonly stock: StockGeometry
  readonly wcs: SetupWcs | undefined
  /** The request's `wcs` field, spread into it. */
  readonly turned: { readonly wcs?: SetupWcs }
  readonly tool: ToolpathTool
  readonly machine: Machine | undefined
  readonly base: InputBase
  /** The material earlier cuts left (DF61): the band only. */
  readonly band: MaterialBand
  /** The inputs' `material` field (absent for an empty band), spread into them. */
  readonly material: { readonly material?: MaterialBand }
  /**
   * AC7b: every operation of the part by id, as `partGeometry` resolves them (each in its own
   * face frame), for a widened roughing slot's keep-outs.
   */
  readonly partOperations: ReadonlyMap<string, OperationGeometry>
  /**
   * PF3: a framed part's waste on the setup's face (its frame's sides open into it); absent
   * without a frame, on a side face or a tilted setup (docs/plans/proposal-stock-and-part.md).
   */
  readonly waste?: FrameWaste
}

/** A pass generator: the request of one pass over its targets (`passes`: its operation's). */
export type PassGenerator<P> = (
  ctx: RequestContext,
  pass: P,
  passes: readonly DerivedPass[],
) => AppResult<GeneratorRequest>

/** The applicable feeds unwrapped; a missing one is a 2.13 bug (`plan.check` if reached). */
export function cutting(
  feeds: ResolvedFeeds,
  fields: readonly FeedField[],
  planOperationId: string,
): AppResult<Record<FeedField, number>> {
  const out: Partial<Record<FeedField, number>> = {}
  const missing: FeedField[] = []
  for (const f of fields) {
    const v = feeds.fields[f]
    if (v.isSome()) out[f] = v.unwrap().value
    else missing.push(f)
  }
  if (missing.length > 0)
    return fail(
      'plan.check',
      `no value for ${missing.map((f) => FEED_FIELD_LABEL[f].toLowerCase()).join(', ')}: enter one or pick a preset`,
      {
        issues: missing.map((f) => ({
          path: [planOperationId, f],
          rule: 'unresolved',
          message: `${FEED_FIELD_LABEL[f].toLowerCase()} is not resolved: enter a value or pick a preset (plan_operation_update)`,
        })),
        where: WHERE,
        data: { planOperationId },
      },
    )
  return Ok(out as Record<FeedField, number>)
}

/** Speed, feed and plunge rate: drillings, chamfers, marks. */
export const SPF: readonly FeedField[] = ['spindleSpeed', 'feedRate', 'plungeRate']

/**
 * A milled cut's five feeds (`pass`, the cutting pass's), with the `walls` pass's own feed rate
 * (DF74, PW3) as `finishFeedRate` when it has the finishing feed (pockets and profiles with an
 * allowance and calculator data).
 */
export function milling(
  pass: DerivedPass,
  passes: readonly DerivedPass[],
  planOperationId: string,
  tool?: ToolpathTool,
): AppResult<CuttingParams> {
  // the walls pass's feed only when it is the DF74 finishing feed or entered for it (PW6; else
  // it is the cutting feed)
  const walls = passes.find(
    (p) =>
      p.type === 'walls' &&
      (p.feeds.finish.isSome() ||
        p.feeds.fields.feedRate.mapOr(false, (f) => f.source === 'override')),
  )
  const finish: Option<number> =
    walls === undefined ? None : walls.feeds.fields.feedRate.map((f) => f.value)
  return cutting(
    pass.feeds,
    ['spindleSpeed', 'feedRate', 'plungeRate', 'stepdown', 'stepover'],
    planOperationId,
  )
    .map((c) => finish.mapOr<CuttingParams>(c, (finishFeedRate) => ({ ...c, finishFeedRate })))
    .map((c): CuttingParams =>
      pass.feeds.firstRowStepdown === undefined
        ? c
        : { ...c, firstRowStepdown: pass.feeds.firstRowStepdown },
    )
    .map((c): CuttingParams =>
      pass.feeds.stepUp === undefined ? c : { ...c, stepUp: pass.feeds.stepUp },
    )
    .map((c): CuttingParams => {
      // AC3: an adaptive pass's slot values (its entry, offset rings in its place)
      const a = pass.feeds.adaptive
      return a === undefined
        ? c
        : {
            ...c,
            adaptive: {
              slotFeedRate: a.slotFeedRate,
              slotPlungeRate: a.slotPlungeRate,
              slotStepdown: a.slotStepdown,
              slotStepover: a.slotStepover,
              ...(a.maxFeed === undefined ? {} : { maxFeed: a.maxFeed }),
            },
          }
    })
    .map((c): CuttingParams => {
      // DF165: the engagements its feeds were rated at, when feed by engagement applies
      const rated = tool === undefined ? undefined : ratedEngagement(pass.feeds, tool)
      if (rated === undefined || tool === undefined) return c
      const d = tool.diameter
      const own = walls?.feeds.fields.feedRate.mapOr(false, (f) => f.source === 'override')
      const finishRated =
        walls === undefined
          ? // no finishing feed of its own: the walls pass runs at the cutting feed
            passes.some((p) => p.type === 'walls')
            ? rated
            : undefined
          : own === true
            ? undefined
            : walls.feeds.finish.mapOr<number | undefined>(undefined, (f) =>
                engagementDeg(f.allowance, d),
              )
      return {
        ...c,
        engagementFeed: { rated, ...(finishRated === undefined ? {} : { finishRated }) },
      }
    })
}

/**
 * DF165: the engagement (degrees) a pass's feed rate was rated at, when feed by engagement
 * applies to it (`engagementFeedApplies`): the slot 90°, a stepover its angle; else undefined.
 * Doc: docs/architecture/feeds-speeds.md#feed-by-engagement-hardening-df165
 */
export function ratedEngagement(feeds: ResolvedFeeds, tool: ToolpathTool): number | undefined {
  const e = feeds.engagement
  const applies = engagementFeedApplies({
    // the rule's kinds are those `milling` serves; the engagement tells the clearing
    kind: 'pocket',
    clearing: feeds.adaptive !== undefined || e.kind === 'adaptive' ? 'adaptive' : 'offset',
    toolType: tool.type,
    feedSource: feeds.fields.feedRate.mapOr<string | undefined>(undefined, (f) => f.source),
    locked: feeds.locked.includes('feedRate'),
  })
  if (!applies) return undefined
  if (e.kind === 'slot') return 90
  if (e.kind === 'stepover') return engagementDeg(e.ae, tool.diameter)
  return undefined
}

/**
 * A floor pass's feeds (PW6): its own resolution (`resolvePassFeeds`: the cutting pass's values,
 * its stepdown the floor allowance, its entered values on top).
 */
export function floorCutting(
  floor: DerivedPass,
  planOperationId: string,
  tool?: ToolpathTool,
): AppResult<CuttingParams> {
  return cutting(
    floor.feeds,
    ['spindleSpeed', 'feedRate', 'plungeRate', 'stepdown', 'stepover'],
    planOperationId,
  ).map((c): CuttingParams => {
    // DF165: the floor pass at its own feed's rating
    const rated = tool === undefined ? undefined : ratedEngagement(floor.feeds, tool)
    return rated === undefined ? c : { ...c, engagementFeed: { rated } }
  })
}

/** The pass's only target, of `kind`; else a mapper bug. */
export function single<K extends OperationGeometry['kind']>(
  ctx: RequestContext,
  kind: K,
): AppResult<Extract<OperationGeometry, { kind: K }>> {
  const op = ctx.targets[0]
  return ctx.targets.length === 1 && op!.kind === kind
    ? Ok(op as Extract<OperationGeometry, { kind: K }>)
    : fail('internal.unexpected', `a ${kind} plan operation machines exactly one operation`, {
        where: WHERE,
        data: { planOperationId: ctx.id, operations: ctx.targets.length },
      })
}

/**
 * A drilling's or chamfer's input `material`: the band's top only (holes skip no levels below; a
 * chamfer's top is its as-cut bevel's depth, DF135 C4 follow-up).
 */
export const holeBand = (m: MaterialBand | undefined): { material?: MaterialBand } =>
  m?.top === undefined ? {} : { material: { top: m.top } }

/** Holes in nearest-neighbour order, starting from the one nearest the work zero (XY 0, 0). */
export function nearestNeighbourOrder<T extends { readonly center: readonly [number, number] }>(
  holes: readonly T[],
): T[] {
  const left = [...holes]
  const out: T[] = []
  let at: readonly [number, number] = [0, 0]
  while (left.length > 0) {
    let best = 0
    let bestD = Infinity
    left.forEach((h, i) => {
      const d = Math.hypot(h.center[0] - at[0], h.center[1] - at[1])
      if (d < bestD - 1e-12) {
        best = i
        bestD = d
      }
    })
    const [h] = left.splice(best, 1)
    out.push(h!)
    at = h!.center
  }
  return out
}
