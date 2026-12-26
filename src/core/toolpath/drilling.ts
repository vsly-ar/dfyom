/**
 * Drilling: one hole per operation, as a drill cycle (drill) or by helical boring (end mill).
 * Doc: docs/modes/plan-v0.1.md#drilling and #toolpath-generators-task-210
 */
import { EPSILON, type Vec2, type Vec3 } from '../geometry/model'
import { insideArcFeed } from '../feeds-speeds/formulas'
import { Err, Ok, type AppResult } from '../../shared/result'
import { spotDepth, spotFit } from '../design/spot'
import { noSteps, type Steps } from '../workers/steps'
import { commonIssues, cutTop, levels, toolpath } from './common'
import type { DrillingInput, Toolpath } from './model'
import { flat, MoveBuilder, slope, type Seg } from './path'
import { TOOL_FIT_TOLERANCE } from './pocket'

/** Drill point angle (SIG) and the hole's `pointAngle` count as equal within this (degrees). */
export const POINT_ANGLE_TOLERANCE = 0.5

/** Smallest helical-boring radius (mm); below it the end mill plunges straight down. */
export const HELIX_MIN_RADIUS = 0.1

/**
 * DF159: below this fraction of the tool radius a boring helix is held by the plunge rate, not
 * the ramp angle: the end mill's end covers nearly the whole hole (it plunges with an orbit), so
 * 2πρ·tan(rampAngle) only made hundreds of slow turns (a Ø6.6 hole with a Ø6.22 flat: 169 turns,
 * 33 s instead of 6 s). Each turn then descends `helixPitch` at a vertical speed ≤ `plungeRate`.
 * Doc: docs/modes/plan-v0.1.md#toolpath-generators-task-210
 */
export const HELIX_PLUNGE_FRACTION = 0.25

/**
 * The most a boring helix descends per turn (mm): min(`helixPitch`, 2πρ·tan(`rampAngle`)), or
 * `helixPitch` for a DF159 orbit (ρ < R/4) and a plunge (ρ < `HELIX_MIN_RADIUS`). The feeds' F6/F7
 * use it as the helix's `ap` (DF166 R2). Doc: docs/modes/plan-v0.1.md#toolpath-generators-task-210
 */
export function helixDescent(
  hole: number,
  tool: number,
  helixPitch: number,
  rampAngle: number,
): number {
  if (helixPlunges(hole, tool)) return helixPitch
  const radius = (hole - tool) / 2
  return Math.min(helixPitch, 2 * Math.PI * radius * Math.tan((rampAngle * Math.PI) / 180))
}

/**
 * Whether boring a hole of Ø `hole` with an end mill of Ø `tool` plunges: a DF159 orbit (ρ < R/4,
 * the end face cuts, held by the plunge rate) or a straight plunge (ρ < `HELIX_MIN_RADIUS`).
 */
export function helixPlunges(hole: number, tool: number): boolean {
  const radius = (hole - tool) / 2
  return radius < HELIX_MIN_RADIUS || radius < (HELIX_PLUNGE_FRACTION * tool) / 2
}

/** Length of a drill's conical tip: radius / tan(SIG / 2). */
export function tipLength(diameter: number, pointAngle: number): number {
  return pointAngle >= 180 ? 0 : diameter / 2 / Math.tan((pointAngle * Math.PI) / 360)
}

/**
 * One hole is one step (`steps.step()` once, after the input checks); a plan operation's holes
 * step one by one in `generateRequest`.
 */
export function generateDrilling(
  input: DrillingInput,
  steps: Steps = noSteps,
): AppResult<Toolpath> {
  const { tool, cutting, heights, stock, operation: op, strategy: st } = input
  const issues = commonIssues(input)
  issues.positive('operation.diameter', op.diameter)
  issues.nonNegative('strategy.breakthrough', st.breakthrough)
  // DF1294: a V-bit's cone, its full diameter at the surface (`depth` 0; more under a tilted top)
  const spot = tool.type === 'chamferMill'
  if (op.bottom.kind !== 'through' && !spot) issues.positive('operation.depth', op.bottom.depth)
  if (st.cycle === 'peck' || st.cycle === 'chipBreak')
    issues.positive('strategy.peckDepth', st.peckDepth)
  if (st.cycle === 'chipBreak') issues.positive('strategy.chipBreakBack', st.chipBreakBack)
  if (st.cycle === 'helix') {
    issues.positive('strategy.helixPitch', st.helixPitch)
    if (st.finish !== undefined) {
      issues.nonNegative('strategy.finish.allowance', st.finish.allowance)
      issues.positive('strategy.finish.stepdown', st.finish.stepdown)
    }
    if (!(st.rampAngle >= 0.5 && st.rampAngle <= 30))
      issues.rule('invariant', 'strategy.rampAngle', 'range', 'rampAngle must be 0.5°–30°', {
        rampAngle: st.rampAngle,
      })
  }

  const isDrill = tool.type === 'drill'
  if (st.cycle === 'helix') {
    if (isDrill)
      issues.rule(
        'check',
        'strategy.cycle',
        'helixNeedsEndMill',
        'helical boring needs an end mill',
      )
    if (!(tool.diameter > op.diameter / 2 && tool.diameter < op.diameter - EPSILON))
      issues.rule(
        'check',
        'tool.diameter',
        'boringToolSize',
        'helical boring needs diameter/2 < DC < diameter',
        {
          diameter: tool.diameter,
          hole: op.diameter,
        },
      )
    if (op.bottom.kind === 'drillPoint')
      issues.rule(
        'check',
        'operation.bottom',
        'pointNeedsDrill',
        'a drill-point bottom needs a drill',
      )
  } else if (spot) {
    if (st.cycle !== 'simple' || op.bottom.kind !== 'drillPoint')
      issues.rule('check', 'strategy.cycle', 'cycleNeedsDrill', 'a V-bit only cuts a spot')
    else {
      const unfit = spotFit(tool, { diameter: op.diameter, angle: op.bottom.pointAngle })
      if (unfit !== undefined)
        issues.rule('check', 'tool.diameter', 'spotTool', unfit.detail, { ...unfit.values })
    }
  } else {
    if (!isDrill)
      issues.rule('check', 'strategy.cycle', 'cycleNeedsDrill', `cycle ${st.cycle} needs a drill`)
    if (Math.abs(tool.diameter - op.diameter) > TOOL_FIT_TOLERANCE)
      issues.rule(
        'check',
        'tool.diameter',
        'drillSize',
        'the drill diameter differs from the hole',
        {
          diameter: tool.diameter,
          hole: op.diameter,
        },
      )
    if (op.bottom.kind === 'flat')
      issues.rule(
        'check',
        'operation.bottom',
        'flatNeedsEndMill',
        'a drill cannot make a flat bottom',
      )
    if (
      isDrill &&
      !(tool.pointAngle !== undefined && tool.pointAngle > 0 && tool.pointAngle <= 180)
    )
      issues.rule(
        'invariant',
        'tool.pointAngle',
        'range',
        'a drill needs a point angle in (0°, 180°]',
        {
          pointAngle: tool.pointAngle,
        },
      )
  }
  if (
    isDrill &&
    op.bottom.kind === 'drillPoint' &&
    tool.pointAngle !== undefined &&
    Math.abs(tool.pointAngle - op.bottom.pointAngle) > POINT_ANGLE_TOLERANCE
  )
    issues.rule(
      'check',
      'tool.pointAngle',
      'pointAngle',
      'the drill point angle differs from the hole bottom',
      {
        pointAngle: tool.pointAngle,
        bottom: op.bottom.pointAngle,
      },
    )
  const ok = issues.result('generateDrilling', input.planOperationId).andThen(() => steps.step())
  if (ok.isErr()) return Err(ok.unwrapErr())

  // z where the hole reaches its full diameter; a through hole ends on the material an earlier
  // setup left under it (DF61), else the far stock face
  const full =
    op.bottom.kind === 'through'
      ? -(op.throughDepth ?? stock.thickness) - st.breakthrough
      : op.onZ - op.bottom.depth
  // over a hole whose whole disc earlier cuts cleared below its `on` level (DF61 follow-up) the
  // cycle starts on the material: pecks count from there and the retract plane follows it
  const top = cutTop(op.onZ, full, input.material)
  const retract = top + heights.retractHeight
  const at = (p: Vec2, z: number): Vec3 => [p[0], p[1], z]
  const c = op.center
  const b = new MoveBuilder()

  if (st.cycle !== 'helix') {
    b.pass('drill')
    b.rapid(at(c, heights.clearanceHeight), 'traverse')
    b.rapid(at(c, retract), 'approach')
    b.drill({
      kind: 'drill',
      at: c,
      top,
      bottom:
        full -
        (spot
          ? spotDepth(op.diameter, tool.angle!, tool.tipDiameter)
          : tipLength(tool.diameter, tool.pointAngle!)),
      cycle: st.cycle,
      ...(st.cycle === 'simple' ? {} : { peck: st.peckDepth }),
      ...(st.cycle !== 'simple' && st.peckDecrement !== undefined
        ? { decrement: st.peckDecrement, minPeck: st.minPeck ?? st.peckDepth }
        : {}),
      ...(st.cycle === 'chipBreak' ? { back: st.chipBreakBack } : {}),
      retract,
      feed: cutting.plungeRate,
    })
    b.rapid(at(c, heights.clearanceHeight), 'retract')
    return Ok(toolpath(input, b.build()))
  }

  // Helical boring: helix of radius ρ down to `full`, a full circle there, back to the center.
  // Each turn descends at most helixPitch and at most at rampAngle; the circles feed at the
  // inside-arc feed (F13, DF166), capped so the descent is never faster than the plunge rate. Below HELIX_PLUNGE_FRACTION × R the ramp angle
  // no longer applies (DF159: the turn is a plunge with an orbit), only helixPitch and the plunge
  // rate. Below HELIX_MIN_RADIUS plunge straight down instead, in steps of helixPitch.
  // FR2: with a lap the helix leaves the allowance on the wall (ρ at the wall less it, ≥ 0: a
  // tool too big for the allowance roughs by plunging and the lap takes the rest)
  const wall = (op.diameter - tool.diameter) / 2
  const radius = st.finish === undefined ? wall : Math.max(0, wall - st.finish.allowance)
  const start: Vec2 = [c[0], c[1] - radius]
  const sweep = st.direction === 'climb' ? 2 * Math.PI : -2 * Math.PI
  const circle: Seg = { kind: 'arc', center: c, radius, start: -Math.PI / 2, sweep }
  const turn = 2 * Math.PI * radius
  // DF166: the circle's feed at the tool centre keeps the planned chip at the hole wall (F13)
  const arcFeed = insideArcFeed(
    cutting.feedRate,
    cutting.plungeRate,
    st.finish === undefined ? op.diameter : 2 * radius + tool.diameter,
    tool.diameter,
  )
  b.pass('rough')
  b.rapid(at(start, heights.clearanceHeight), 'traverse')
  b.rapid(at(start, retract), 'approach')
  b.line(at(start, top), cutting.plungeRate, 'approach')
  if (radius < HELIX_MIN_RADIUS) {
    for (const z of levels(top, full, st.helixPitch))
      b.line(at(start, z), cutting.plungeRate, 'plunge')
  } else {
    const plunging = radius < (HELIX_PLUNGE_FRACTION * tool.diameter) / 2
    // FR2: a lapped bore's helix is capped at its own (smaller) radius, not the wall's
    const roughed = st.finish === undefined ? op.diameter : 2 * radius + tool.diameter
    const pitch = helixDescent(roughed, tool.diameter, st.helixPitch, st.rampAngle)
    const turns = Math.max(1, Math.ceil((top - full) / pitch - 1e-9))
    const drop = (top - full) / turns
    // DF159's orbit is a plunge: its end face cuts, held by the plunge rate alone (no F13)
    const feed = Math.min(
      plunging ? cutting.feedRate : arcFeed,
      (cutting.plungeRate * Math.hypot(turn, drop)) / drop,
    )
    for (const s of slope(Array<Seg>(turns).fill(circle), top, full)) b.seg(s, feed, 'ramp')
  }
  // a plunge has no circle at the bottom: one under HELIX_MIN_RADIUS (0 for a tool too big for a
  // lap's allowance) would be a degenerate arc, a full turn about its own start
  if (radius >= HELIX_MIN_RADIUS) {
    for (const s of flat([circle], full)) b.seg(s, arcFeed, 'cut')
  }
  b.line(at(c, full), cutting.feedRate, 'leadOut')
  if (st.finish !== undefined && wall - radius > EPSILON) {
    // FR2: the lap (docs/modes/fits.md#bores-fr2): up the roughed bore's axis, then a helix at
    // the wall from the top down, at most `stepdown` per turn and at most `rampAngle` steep, and
    // one flat circle at the bottom
    const lapStart: Vec2 = [c[0], c[1] - wall]
    const lap: Seg = { kind: 'arc', center: c, radius: wall, start: -Math.PI / 2, sweep }
    const lapTurn = 2 * Math.PI * wall
    const lapFeed = insideArcFeed(
      cutting.finishFeedRate ?? cutting.feedRate,
      cutting.plungeRate,
      op.diameter,
      tool.diameter,
    )
    b.rapid(at(c, retract), 'retract')
    b.pass('finish')
    b.rapid(at(lapStart, retract), 'traverse')
    b.line(at(lapStart, top), cutting.plungeRate, 'approach')
    // at most `stepdown` per turn and no steeper at the wall than the bore's helix (`rampAngle`)
    // DF159: below R/4 at the wall the angle cap does not apply (the centre is cleared, the end
    // face meets only the allowance ring): turns of `stepdown`, held by the plunge rate
    const lapOrbit = wall < (HELIX_PLUNGE_FRACTION * tool.diameter) / 2
    const lapPitch = lapOrbit
      ? st.finish.stepdown
      : Math.min(st.finish.stepdown, lapTurn * Math.tan((st.rampAngle * Math.PI) / 180))
    const turns = Math.max(1, Math.ceil((top - full) / lapPitch - 1e-9))
    const drop = (top - full) / turns
    // its descent no faster than the plunge rate, as the roughing helix's
    const feed = Math.min(lapFeed, (cutting.plungeRate * Math.hypot(lapTurn, drop)) / drop)
    for (const s of slope(Array<Seg>(turns).fill(lap), top, full)) b.seg(s, feed, 'cut')
    for (const s of flat([lap], full)) b.seg(s, lapFeed, 'cut')
    b.line(at(c, full), cutting.finishFeedRate ?? cutting.feedRate, 'leadOut')
  }
  b.rapid(at(c, heights.clearanceHeight), 'retract')
  return Ok(toolpath(input, b.build()))
}
