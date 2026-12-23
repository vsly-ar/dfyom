/**
 * OP1 (DF1150): the stepdown and stepover that clear a sloped pocket soonest, its slope finish
 * counted with the clearing. In auto mode the pair is used; under a proven preset the preset's own
 * pair stays, and a faster one of the same load is only offered. DF1159: either is held against the
 * other by generated time (`SlopeRival`, `../slope-suggestion.ts`). OP5 (DF1177): a flat pocket's
 * pair likewise (`flat-time.ts`).
 * Doc: docs/plans/proposal-optimal-paths.md#depth-and-width-by-time-op1
 *
 * Pure, headless; needs no 2D port (feeds never depend on it).
 */
import { faceOf, slopeRange } from '../../design/slope-depth'
import type { Operation } from '../../design/operation'
import { slopeHinge } from '../../design/plane'
import { SurfaceTable } from '../../design/surfaces'
import {
  slopePairs,
  type SlopeFree,
  type SlopePair,
  type SlopeWork,
  slopeTime,
  type TimedPair,
} from '../../feeds-speeds/slope-time'
import { flatPair, type FlatWork } from '../../feeds-speeds/flat-time'
import type { FaceSize } from '../../geometry/slope'
import type { PlaneHinge } from '../../geometry/plane'
import type { Tool } from '../../library/tool'
import { toolpathTool } from '../../toolpath/inputs'
import { machinePlanner } from '../../toolpath/motion-time'
import { layerDepth, slopePlan } from '../../toolpath/slope-finish'
import type { ResolvedFeeds } from '../feeds'
import type { LoadedPlan } from '../plan'
import type { DecorStrategy } from '../../toolpath/decorative'
import { SLOPE_SCALLOP } from './slope'

/** The slope finish as far as its time goes: its tool, params and feeds. */
export interface SlopeFinish {
  readonly tool: Tool
  readonly toolId: string
  readonly params: DecorStrategy
  readonly feedRate: number
  readonly plungeRate: number
}

/** What a layer cut upward stays below the flutes (mm). */
const FLUTE_SPARE = 0.5

/** How near (mm) two edges count as the same. */
const SAME = 0.01

/** The slope's own directions on its face: down the fall from the hinge, and along it. */
interface Ways {
  readonly hinge: PlaneHinge
  readonly side: PlaneHinge
  readonly face: FaceSize
  /** The face's size down the fall and along it. */
  readonly size: readonly [number, number]
}

/** An axis-aligned rectangle pocket's extent down the fall and along it (mm, from the hinge). */
function extent(
  op: Operation & { readonly kind: 'pocket' },
  w: Ways,
): { readonly fall: [number, number]; readonly lane: [number, number] } | undefined {
  if (op.shape.kind !== 'rectangle') return undefined
  const fall = slopeRange(op, w.hinge, w.face)
  const lane = slopeRange(op, w.side, w.face)
  if (fall === undefined || lane === undefined) return undefined
  // `slopeRange` is the linear part (`hingeDistance`): a far hinge adds the face's size
  const c = w.hinge === 'uMax' || w.hinge === 'vMax' ? w.size[0] : 0
  // its corners' radius off the ends: straight sides only
  const r = op.shape.cornerRadius.canonical
  return { fall: [fall[0] + c, fall[1] + c], lane: [lane[0] + r, lane[1] - r] }
}

/**
 * The work a sloped pocket's clearing is timed on; undefined where the estimate does not hold.
 * It counts side passes alone, so only a slope all of whose levels are cut by them and by nothing
 * else is timed: an axis-aligned rectangle that runs out of the stock at both ends, whose low side
 * opens all along into a flat pocket cut before (`cutBefore`) at least as deep, in a strip too
 * narrow for adaptive clearing (`narrowForAdaptive`). Elsewhere the walls' rings along the steps
 * take most of the time (DF1152), and more levels cost more than the estimate says.
 */
export function slopeWork(
  plan: LoadedPlan,
  op: Operation | undefined,
  tool: Tool,
  at: {
    readonly allowance: number
    /** What the slope pass leaves (normal, mm), with its finish; absent: the steps stay. */
    readonly leave?: number
    readonly finish?: SlopeFinish
    readonly tilted: boolean
    /** How deep the tool goes before its holder meets the face (mm). */
    readonly reach: number
    readonly cutBefore: readonly Operation[]
  },
): SlopeWork | undefined {
  if (op?.kind !== 'pocket' || op.slope === undefined || op.roughing === true) return undefined
  if (at.tilted || plan.machine.isNone()) return undefined
  if (tool.type !== 'flatEndMill' || tool.cornerRadius.mapOr(false, (r) => r.canonical > 0))
    return undefined
  const table = SurfaceTable.build(plan.part.operations, plan.stock, undefined, plan.part.planes)
  const on = table.get(op.on)
  const tilt = table.planeTilt(op.slope)
  if (on.isNone() || tilt === undefined || on.unwrap().plane !== undefined) return undefined
  const top = on.unwrap()
  const face = faceOf(top, plan.stock)
  const hinge = slopeHinge(op, tilt)
  const u = hinge === 'uMin' || hinge === 'uMax'
  const ways: Ways = {
    hinge,
    side: u ? 'vMin' : 'uMin',
    face,
    size: u ? [face.length, face.width] : [face.width, face.length],
  }
  const own = extent(op, ways)
  if (own === undefined) return undefined
  const [across, along] = ways.size
  if (own.lane[0] > SAME || own.lane[1] < along - SAME) return undefined
  const from = Math.max(0, own.fall[0])
  const to = own.fall[1]
  const run = to - from
  const D = tool.diameter.canonical
  const reach = D / 2 + at.allowance
  const g = Math.tan((tilt.angle * Math.PI) / 180)
  // the low side past the stock's edge is open to it, not to a cut
  if (!(run > 0 && g > 1e-9) || to > across - D || run > 4 * reach) return undefined
  // DF1196: a floor that runs out in the surface has no wall to pair against
  if (op.depth.canonical < 0) return undefined
  const deepest = op.depth.canonical + run * g
  const open = at.cutBefore.some((o) => {
    if (o.kind !== 'pocket' || o.slope !== undefined || o.roughing === true) return false
    const its = table.get(o.on)
    if (its.isNone()) return false
    const s = its.unwrap()
    if (s.plane !== undefined || s.direction !== top.direction) return false
    if (s.faceZ.toNumber() - o.depth.canonical > top.faceZ.toNumber() - deepest + SAME) return false
    const e = extent(o, ways)
    return (
      e !== undefined &&
      e.fall[0] <= to + SAME &&
      e.fall[1] >= to + D &&
      e.lane[0] <= SAME &&
      e.lane[1] >= along - SAME
    )
  })
  if (!open) return undefined
  const machine = plan.machine.unwrap()
  const f = at.finish
  return {
    run,
    fall: run * g,
    above: op.depth.canonical,
    leave: (at.leave ?? 0) * Math.sqrt(1 + g * g),
    past: reach,
    lane: along + D,
    backFeed: Math.min(machine.maxFeedRate.x.canonical, machine.maxFeedRate.y.canonical),
    acceleration: Math.min(...machinePlanner(machine).acceleration.slice(0, 2)),
    // within a layer the uncut slope stands beside the tool: no higher than its flutes or holder
    upMost: Math.min(tool.fluteLength.canonical - FLUTE_SPARE, at.reach),
    ...(f === undefined ? {} : { finish: finishWork(f, g, { run, along }) }),
  }
}

/** The finish's part of the work: its rows over the slope and what one layer of them takes. */
function finishWork(
  f: SlopeFinish,
  g: number,
  at: { readonly run: number; readonly along: number },
): NonNullable<SlopeWork['finish']> {
  const cutter = toolpathTool(f.tool, f.toolId)
  const down = f.params.angle >= 45
  const { spacing } = slopePlan(cutter, g, f.params.scallop ?? SLOPE_SCALLOP, down)
  const D = f.tool.diameter.canonical
  // across the fall the tool's centre stays its radius off the wall over the slope
  const [stepped, long] = down ? [at.along, at.run] : [Math.max(0, at.run - D / 2), at.along]
  return {
    rows: Math.max(1, Math.ceil(stepped / spacing - 1e-9)) + 1,
    lane: long + D,
    feedRate: f.feedRate,
    plungeRate: f.plungeRate,
    layer: layerDepth(cutter, g),
  }
}

/** The pair in use and the rating it is held to, from the resolved feeds; undefined: incomplete. */
function pairsOf(
  feeds: ResolvedFeeds,
): { readonly now: SlopePair; readonly rated: SlopePair } | undefined {
  const v = (f: 'stepdown' | 'stepover' | 'feedRate' | 'plungeRate') =>
    feeds.fields[f].mapOr(0, (x) => x.value)
  const now = {
    stepdown: v('stepdown'),
    stepover: v('stepover'),
    feedRate: v('feedRate'),
    plungeRate: v('plungeRate'),
  }
  if (!Object.values(now).every((x) => x > 0)) return undefined
  // with an entered stepdown the rating is what the calculator would take at this stepover
  return { now, rated: { ...now, stepdown: feeds.recommended.stepdown.unwrapOr(now.stepdown) } }
}

/** The pair auto mode takes instead of the calculator's own; undefined: its own is the fastest. */
export function chosenPair(
  work: SlopeWork | FlatWork,
  feeds: ResolvedFeeds,
  diameter: number,
  free: SlopeFree,
): { readonly pair: TimedPair; readonly own: TimedPair } | undefined {
  const pairs = pairsOf(feeds)
  if (pairs === undefined) return undefined
  if (work.kind === 'flat') return flatPair(work, pairs.rated, pairs.now, diameter, free)
  const pair = slopePairs(work, pairs.rated, pairs.now, diameter, free)[0]
  return pair === undefined ? undefined : { pair, own: slopeTime(work, pairs.now) }
}

/**
 * DF1159: the other pair to generate beside the one in use, as the values entered on the pass.
 * `offer`: a proven preset's pair is in use, this one has its load and should be faster. `own`:
 * auto mode chose the pair in use, this is the calculator's. `adaptive` (DF1162): the slope is
 * cleared by offset rings, this is adaptive clearing with its own values.
 */
export interface SlopeRival {
  readonly kind: 'offer' | 'own' | 'adaptive'
  readonly values: {
    readonly stepdown?: number
    readonly stepover?: number
    readonly feedRate?: number
  }
}

// entered values are rounded down, never up
const down = (v: number, by: number) => Math.floor(v * by + 1e-6) / by

function inWholeLevels(work: SlopeWork | FlatWork): SlopeWork | FlatWork {
  if (work.kind === 'flat') return work
  const { upMost: _, ...whole } = work
  return whole
}

/** What may be faster than a proven preset's pair at its load: a wider cut it has not proven. */
export function slopeOffer(
  work: SlopeWork | FlatWork,
  feeds: ResolvedFeeds,
  diameter: number,
): SlopeRival | undefined {
  // an entered stepdown is cut in whole levels: only such pairs are offered
  const found = chosenPair(inWholeLevels(work), feeds, diameter, { stepdown: true, stepover: true })
  if (found === undefined) return undefined
  const { stepdown, stepover, feedRate } = found.pair
  return {
    kind: 'offer',
    values: {
      stepdown: down(stepdown, 100),
      stepover: down(stepover, 100),
      feedRate: down(feedRate, 1),
    },
  }
}

/** The calculator's own pair beside the one auto mode took: its free fields, its feed follows. */
export function slopeOwn(feeds: ResolvedFeeds, free: SlopeFree): SlopeRival | undefined {
  const own = pairsOf(feeds)?.now
  if (own === undefined) return undefined
  return {
    kind: 'own',
    values: {
      ...(free.stepdown ? { stepdown: down(own.stepdown, 1000) } : {}),
      ...(free.stepover ? { stepover: down(own.stepover, 1000) } : {}),
    },
  }
}
