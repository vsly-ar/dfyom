/**
 * Pocket: offset clearing from the center outwards, helix/ramp/plunge entry, wall finishing.
 * Doc: docs/modes/plan-v0.1.md#pocket-offset-clearing and #toolpath-generators-task-210
 */
import { EPSILON, type AnalyticContour as Contour, type Vec2, type Vec3 } from '../geometry/model'
import { Err, Ok, type AppResult } from '../../shared/result'
import { insideArcFeed } from '../feeds-speeds/formulas'
import { noSteps, type Steps } from '../workers/steps'
import {
  commonIssues,
  cutLevels,
  cutTop,
  offsetCutting,
  passSteps,
  springLevels,
  toolpath,
} from './common'
import { rowPositions } from './facing'
import type { PocketInput, Toolpath } from './model'
import {
  flat,
  MoveBuilder,
  ringSegs,
  segPoint,
  segsLength,
  slope,
  stayDownRamp,
  walkRing,
  type Seg,
} from './path'
import { contourDistance, offsetContour } from '../geometry/contour'
import { cornerCap, MIN_CORNER_RADIUS, ringCornerRadius } from './corner-rounding'
import {
  arcLeads,
  blendLink,
  leadOptions,
  segInside,
  tangentEnd,
  type Lead,
  type Pose,
} from './leads'
import { ringClosest, ringFrom } from './region-rings'
import { engagedPieces, pieceFeed } from './wall-engagement'
import { helixTurns } from './entry-geometry'
import { helixPlunges } from './drilling'

/** DF246: how far above an as-cut air column's bottom the entry's rapid stops (region-pocket.ts' `SLOT_CLEARANCE`). */
const AIR_DOWN_CLEARANCE = 0.5

/** Sizes within this count as equal when a tool must fit (mm), as in the DFM tool checks. */
export const TOOL_FIT_TOLERANCE = 0.01

/** Half the narrowest size: the inward offset at which the contour collapses. */
export function inradius(c: Contour): number {
  return c.kind === 'circle' ? c.radius : Math.min(c.length, c.width) / 2
}

/** Arc length of the middle of `wall[0]` (circle: the front point): where rings start. */
export function wallMiddle(c: Contour): number {
  return c.kind === 'circle' ? 0 : (c.length - 2 * c.cornerRadius) / 2
}

/**
 * Largest ring spacing for which the flat of the tool (radius `flatRadius`) still covers the
 * floor: 2·flat between parallel rings, √2·flat between the sharp corners of rectangle rings.
 */
export function coverSpacing(c: Contour, stepover: number, flatRadius: number): number {
  return Math.min(stepover, (c.kind === 'circle' ? 2 : Math.SQRT2) * flatRadius)
}

/**
 * Offsets of the clearing rings, innermost first: from `outermost` towards the center in equal
 * steps of at most `spacing`, the innermost no more than `spacing / 2` from the collapse
 * offset `m`, so it covers the center.
 */
export function ringOffsets(outermost: number, m: number, spacing: number): number[] {
  return rowPositions(outermost, Math.max(outermost, m - spacing / 2), spacing).reverse()
}

/**
 * AD3: the clearing rings of a pocket whose middle one straight pass has slotted: that pass
 * widens to both sides, so the innermost ring stands up to a whole `spacing` from it (without it
 * the ring closes on itself across the middle: half). None where the pass reaches the walls.
 */
export function ringsBesideSlot(outermost: number, m: number, spacing: number): number[] {
  if (m - outermost <= EPSILON) return []
  return rowPositions(outermost, Math.max(outermost, m - spacing), spacing).reverse()
}

/** `steps.step()` before every roughing level and every finishing level. */
export function generatePocket(input: PocketInput, steps: Steps = noSteps): AppResult<Toolpath> {
  // AC3: feeds rated as adaptive clearing reach the offset generator only as its slot values
  if (input.cutting.adaptive !== undefined)
    return generatePocket({ ...input, cutting: offsetCutting(input.cutting) }, steps)
  const { tool, cutting, heights, operation: op, strategy: st } = input
  const contour = op.shape.contour
  const c = op.shape.center
  const issues = commonIssues(input)
  issues.positive('operation.depth', op.depth)
  issues.nonNegative('strategy.finishAllowance', st.finishAllowance)
  issues.positive('strategy.finishStepdown', st.finishStepdown)
  issues.positive('strategy.helixDiameter', st.helixDiameter)
  if (!(st.rampAngle >= 0.5 && st.rampAngle <= 30))
    issues.rule('invariant', 'strategy.rampAngle', 'range', 'rampAngle must be 0.5°–30°', {
      rampAngle: st.rampAngle,
    })
  if (cutting.stepover > 0.9 * tool.diameter + EPSILON)
    issues.rule(
      'invariant',
      'cutting.stepover',
      'atMost',
      'stepover must be ≤ 0.9 × tool diameter',
      {
        stepover: cutting.stepover,
        max: 0.9 * tool.diameter,
      },
    )
  const R = tool.diameter / 2
  const m = inradius(contour)
  const flatRadius = R - tool.cornerRadius
  if (R > m + TOOL_FIT_TOLERANCE)
    issues.rule('check', 'tool.diameter', 'toolTooLarge', 'the tool is wider than the pocket', {
      diameter: tool.diameter,
      narrowest: 2 * m,
    })
  if (tool.diameter > 0 && flatRadius <= EPSILON)
    issues.rule('check', 'tool', 'noFlat', 'the tool has no flat bottom to clear a floor', {
      cornerRadius: tool.cornerRadius,
    })
  if (
    op.floorRadius > EPSILON &&
    !(
      tool.cornerRadius > EPSILON &&
      Math.abs(tool.cornerRadius - op.floorRadius) <= TOOL_FIT_TOLERANCE
    )
  )
    issues.rule(
      'check',
      'tool.cornerRadius',
      'floorRadiusTool',
      'the floor fillet needs a bull nose end mill of the same corner radius',
      {
        cornerRadius: tool.cornerRadius,
        floorRadius: op.floorRadius,
      },
    )
  const ok = issues.result('generatePocket', input.planOperationId)
  if (ok.isErr()) return Err(ok.unwrapErr())

  const wall = Math.min(R, m)
  const outermost = Math.min(R + st.finishAllowance, m)
  const s0 = wallMiddle(contour)
  const longX = contour.kind === 'circle' || contour.length >= contour.width
  const longSize =
    contour.kind === 'circle' ? 2 * contour.radius : Math.max(contour.length, contour.width)
  // Entry: helix → ramp → plunge, whichever fits first (from the requested one on), keeping the
  // finishing allowance. The helix is at most D wide, so its bore leaves no post at the center.
  const helixRadius = Math.min(st.helixDiameter, tool.diameter) / 2
  const helixFits = 2 * helixRadius + 2 * outermost <= 2 * m + EPSILON
  const rampLength = longSize - 2 * outermost
  const rampFits = rampLength >= tool.diameter - EPSILON
  const order = ['helix', 'ramp', 'plunge'] as const
  const entry = order
    .slice(order.indexOf(st.entry))
    .find((e) => (e === 'helix' ? helixFits : e === 'ramp' ? rampFits : true))!
  // AD3: a rectangle entered by a ramp is slotted once along its middle where that saves a ring
  // (`slot`: the middle line's ends), else ramped into along its innermost ring; never both
  const spacing = coverSpacing(contour, cutting.stepover, flatRadius)
  const closing = ringOffsets(outermost, m, spacing)
  const beside = ringsBesideSlot(outermost, m, spacing)
  const half = (longSize - 2 * m) / 2
  const along = entry === 'ramp' && contour.kind === 'rectangle'
  const slot: readonly [Vec2, Vec2] | undefined =
    along && 2 * half >= tool.diameter - EPSILON && beside.length < closing.length
      ? longX
        ? [
            [c[0] - half, c[1]],
            [c[0] + half, c[1]],
          ]
        : [
            [c[0], c[1] - half],
            [c[0], c[1] + half],
          ]
      : undefined
  const offsets = slot === undefined ? closing : beside
  const cw = st.direction === 'conventional'
  // DF220 A1: the roughing rings' corner radii (rectangles); the wall ring keeps the shape's
  const corners = roughCorners(
    contour,
    offsets,
    outermost,
    finishing0(outermost, wall) ? st.finishAllowance : undefined,
    ringCornerRadius(st.cornerRadius, tool.diameter),
    flatRadius,
  )
  /** The ring at offset `o` as a contour, its corners rounded (DF220 A1). */
  const ringShape = (o: number): Contour | undefined =>
    offsetContour(contour, o)
      .map((rc) =>
        rc.kind === 'rectangle' && corners.has(o) ? { ...rc, cornerRadius: corners.get(o)! } : rc,
      )
      .into()
  const ring = (o: number): Seg[] => {
    const rc = ringShape(o)
    return rc === undefined ? [] : ringSegs(contour, rc, c, s0, cw)
  }
  // PW13: the walls pass's own direction (absent: the clearing's)
  const fcw = st.finishDirection === undefined ? cw : st.finishDirection === 'conventional'
  const wallRingOf = (o: number): Seg[] =>
    offsetContour(contour, o)
      .map((rc) => ringSegs(contour, rc, c, s0, fcw))
      .unwrapOr([])
  const floor = op.onZ - op.depth
  const retract = op.onZ + heights.retractHeight
  const tan = Math.tan((st.rampAngle * Math.PI) / 180)
  // PW13: the entry helix's own slope
  const helixTan = Math.tan(((st.helixAngle ?? st.rampAngle) * Math.PI) / 180)
  const feed = cutting.feedRate

  // DF166: the entry helix bores a hole of 2·helixRadius + D; its centre feed keeps the planned
  // chip at that wall (F13)
  const helixFeed = insideArcFeed(
    feed,
    cutting.plungeRate,
    2 * helixRadius + tool.diameter,
    tool.diameter,
  )
  const dir: Vec2 = longX ? [1, 0] : [0, 1]
  const rampA: Vec2 = [c[0] - (dir[0] * rampLength) / 2, c[1] - (dir[1] * rampLength) / 2]
  const rampB: Vec2 = [c[0] + (dir[0] * rampLength) / 2, c[1] + (dir[1] * rampLength) / 2]
  const helixStart: Vec2 = [c[0], c[1] - helixRadius]
  const at = (p: Vec2, z: number): Vec3 => [p[0], p[1], z]
  // DF241 stay-down between levels: where the next level's first ring starts
  const firstRing = offsets.map((o) => ring(o)).find((r) => r.length > 0)
  const firstRingStart = firstRing === undefined ? undefined : segPoint(firstRing[0]!, 0)
  // AD3: the ring a rectangle's ramp goes along (long enough whenever `rampFits`)
  const rampRing =
    along && firstRing !== undefined && segsLength(firstRing) >= tool.diameter - EPSILON
      ? firstRing
      : undefined
  /** Where the entry of a level starts, `here` being where the last level ended. */
  const entryFrom = (here: Vec2 | undefined): Vec2 => {
    if (entry === 'helix') return helixStart
    if (entry === 'plunge') return c
    if (rampRing === undefined) return rampA
    return here === undefined ? firstRingStart! : ringClosest(rampRing, here)!.point
  }
  /**
   * AD3: how a level enters the middle slot: down over a stretch at the end nearer to `here`, an odd
   * number of legs of at least D, so that the last one ends at `near`, and from there the slot to
   * `far` cleans the wedge. Starting off the end, a level never turns back on the spot into what
   * the last one has just cut: the export's depth check reads the stock a little behind the tool.
   */
  const slotEntry = (
    [a, b]: readonly [Vec2, Vec2],
    here: Vec2 | undefined,
    drop: number,
  ): { readonly start: Vec2; readonly legs: Seg[]; readonly near: Vec2; readonly far: Vec2 } => {
    const away = (p: Vec2) => (here === undefined ? 0 : Math.hypot(p[0] - here[0], p[1] - here[1]))
    const [near, far] = away(b) < away(a) ? [b, a] : [a, b]
    const length = drop / Math.tan((st.rampAngle * Math.PI) / 180)
    const most = Math.floor(length / tool.diameter + 1e-9)
    let n = Math.max(1, most % 2 === 0 ? most - 1 : most)
    if (length / n > 2 * half + 1e-9) n += 2
    const leg = Math.min(2 * half, Math.max(tool.diameter, length / n))
    const share = leg / (2 * half)
    const start: Vec2 = [near[0] + (far[0] - near[0]) * share, near[1] + (far[1] - near[1]) * share]
    const legs = Array.from({ length: n }, (_, i): Seg =>
      i % 2 === 0
        ? { kind: 'line', from: start, to: near }
        : { kind: 'line', from: near, to: start },
    )
    return { start, legs, near, far }
  }
  const rampAllowed = order.slice(order.indexOf(st.entry)).includes('ramp')
  /**
   * DF241: how the level at z is entered from `here` on the level above (`top`): `ramped` when
   * the strategy allows ramping and the straight way to the first ring is at least D and the ramp
   * length (Δz / tan `rampAngle`) long: one ramp along it from `top` to the ring's start at z
   * (`stayDownRamp`); else `link`: a feed link at `top` to the entry's start, which then enters
   * from there as before. The ramp's slot lies in the rings' region, cut at z anyway.
   */
  const stayDown = (here: Vec2, top: number, z: number): 'ramped' | 'link' => {
    const s0 = firstRingStart
    if (s0 === undefined || !rampAllowed) return 'link'
    const ramp = stayDownRamp(here, s0, top, z, tan, tool.diameter)
    if (ramp === undefined) return 'link'
    for (const s of ramp) b.seg(s, feed, 'ramp')
    return 'ramped'
  }

  // DF220 A3: the material lies outside the rings (right of the travel for climb), so their
  // corner arcs, the finishing ring's and the leads feed at the concave-arc feed
  const b = new MoveBuilder({ diameter: tool.diameter, floor: cutting.plungeRate })
  const materialLeft = cw
  const finishing = finishing0(outermost, wall)
  // over the material earlier cuts left (DF61): no passes wholly in air
  const roughZ = cutLevels(op.onZ, floor, cutting.stepdown, input.material)
  const finishZ = finishing
    ? springLevels(cutLevels(op.onZ, floor, st.finishStepdown, input.material), st.springPass)
    : []
  // TP1: a pocket barely wider than its tool all round has no room for its chips: the tool goes out
  // to the retract plane between its levels, as a pecked bore
  const widest =
    contour.kind === 'circle' ? 2 * contour.radius : Math.max(contour.length, contour.width)
  const pecks = entry === 'plunge' && helixPlunges(widest, tool.diameter)
  const pass = passSteps(steps, roughZ.length + finishZ.length)
  let previous = cutTop(op.onZ, floor, input.material)
  for (const [k, z] of roughZ.entries()) {
    const step = pass(k)
    if (step.isErr()) return Err(step.unwrapErr())
    b.pass('rough')
    const first = b.position === undefined
    // DF241 stay-down: the tool stands on the level above (on its outermost ring); the rings'
    // region is convex (a rounded rectangle or a circle), so any straight move between two of its
    // points at that level stays in what the level cut
    const here = first ? undefined : xyOf(b.position!)
    // (AD3: a middle slot is cut at every level, so its own entry is taken)
    const stay =
      here === undefined || pecks ? undefined : slot ? 'link' : stayDown(here, previous, z)
    const into = slot === undefined ? undefined : slotEntry(slot, here, previous - z)
    const entryStart = into?.start ?? entryFrom(here)
    // the first ring where the entry went along it, and the pose the middle slot ends in
    let entered: Seg[] | undefined
    let from: { o: number; pose: Pose } | undefined
    if (stay === 'ramped') {
      // entered by the ramp along the way to the first ring: no helix, no lift
    } else if (stay === 'link') b.line(at(entryStart, previous), feed, 'link')
    else if (pecks && here !== undefined) {
      b.rapid(at(here, retract), 'retract')
      b.rapid(at(entryStart, retract), 'traverse')
      b.rapid(at(entryStart, Math.min(retract, previous + AIR_DOWN_CLEARANCE)), 'approach')
    } else {
      b.rapid(at(entryStart, heights.clearanceHeight), 'traverse')
      b.rapid(at(entryStart, retract), 'approach')
      // DF246: over a recut's as-cut air the entry rapids down to just above the material
      const low = previous + AIR_DOWN_CLEARANCE
      if (input.material?.airDown === true && low < retract - 1e-9)
        b.rapid(at(entryStart, low), 'approach')
    }
    if (stay === 'ramped') {
      // nothing: the tool is at the first ring's start at z
    } else if (entry === 'helix') {
      const circle: Seg = {
        kind: 'arc',
        center: c,
        radius: helixRadius,
        start: -Math.PI / 2,
        sweep: cw ? -2 * Math.PI : 2 * Math.PI,
      }
      const turns = helixTurns(previous - z, helixRadius, helixTan)
      b.line(at(helixStart, previous), cutting.plungeRate, 'approach')
      for (const s of slope(Array<Seg>(turns).fill(circle), previous, z))
        b.seg(s, helixFeed, 'ramp')
      for (const s of flat([circle], z)) b.seg(s, helixFeed, 'cut') // flatten the helix floor
    } else if (into !== undefined) {
      b.line(at(entryStart, previous), cutting.plungeRate, 'approach')
      for (const x of slope(into.legs, previous, z)) b.seg(x, feed, 'ramp')
      b.line(at(into.far, z), feed, 'cut')
      const u: Vec2 = [
        (into.far[0] - into.near[0]) / (2 * half),
        (into.far[1] - into.near[1]) / (2 * half),
      ]
      from = { o: m, pose: { at: into.far, t: u } }
    } else if (rampRing !== undefined) {
      // AD3: down along the innermost ring, whose whole lap from there cleans the ramp's wedge
      const p = ringClosest(rampRing, entryStart)!
      b.line(at(entryStart, previous), cutting.plungeRate, 'approach')
      const { walked, lap } = walkRing(ringFrom(rampRing, p.index, p.u), (previous - z) / tan)
      for (const s of slope(walked, previous, z)) b.seg(s, feed, 'ramp', materialLeft)
      entered = lap
    } else if (entry === 'ramp') {
      const legs = Math.max(1, Math.ceil((previous - z) / (rampLength * tan) - 1e-9))
      const leg = (i: number): Seg =>
        i % 2 === 0
          ? { kind: 'line', from: rampA, to: rampB }
          : { kind: 'line', from: rampB, to: rampA }
      b.line(at(rampA, previous), cutting.plungeRate, 'approach')
      const ramp = Array.from({ length: legs }, (_, i) => leg(i))
      for (const s of slope(ramp, previous, z)) b.seg(s, feed, 'ramp')
      for (const s of flat([leg(legs)], z)) b.seg(s, feed, 'cut') // clean the wedge under the last leg
      b.line(at(c, z), feed, 'link')
    } else b.line(at(c, z), cutting.plungeRate, 'plunge')
    // DF220 A2: from ring to ring an arc–line–arc blend between the two rings where it fits,
    // else straight to the next ring's nearest point (the first ring: straight from the entry)
    for (const o of offsets) {
      let segs = entered ?? ring(o)
      entered = undefined
      if (segs.length === 0) continue
      if (from === undefined) b.line(at(segPoint(segs[0]!, 0), z), feed, 'link')
      else {
        const p = ringClosest(segs, from.pose.at)!
        segs = ringFrom(segs, p.index, p.u)
        const band = inBand(c, ringShape(o)!, ringShape(from.o))
        const blend = blendLink(from.pose, segs, (link) =>
          link.every((s) => segInside(s, band, BAND_SAMPLES)),
        )
        if (blend === undefined) b.line(at(segPoint(segs[0]!, 0), z), feed, 'link')
        else {
          for (const s of flat(blend.link, z)) b.seg(s, feed, 'link')
          segs = blend.ring
        }
      }
      for (const s of flat(segs, z)) b.seg(s, feed, 'cut', materialLeft)
      const last = segs.at(-1)!
      from = { o, pose: { at: segPoint(last, 1), t: tangentEnd(last) } }
    }
    // DF241: no lift at the level's end; the next level stays down, the finishing lifts
    previous = z
  }
  if (b.position !== undefined) b.rapid(at(xyOf(b.position), retract), 'retract')

  // finishing: the wall ring at full size; DF220 A2: tangent quarter-arc leads of R (then ½, ¼)
  // inside the wall ring, starting and ending in the roughed region, else straight leads from
  // the roughed ring
  if (finishing) {
    b.pass('finish')
    // DF74: the finishing feed keeps the chip load at the allowance's radial engagement
    const finishFeed = cutting.finishFeedRate ?? feed
    const wallRing = wallRingOf(wall)
    const roughed = inBand(c, ringShape(outermost)!, undefined)
    // PW13: the walls pass's lead options
    const leads = leadOptions(st, R, outermost - wall)
    const lead: Lead =
      wallRing.length > 0
        ? arcLeads(
            wallRing,
            !fcw,
            leads.radius,
            inBand(c, offsetContour(contour, wall).unwrap(), undefined),
            leads.straight,
            roughed,
          )
        : { start: c, leadIn: [], ring: [], leadOut: [] }
    b.rapid(at(lead.start, retract), 'traverse')
    // DF272 (DF136's rule, region-pocket.ts): a lead start in the roughed region (the roughing's
    // tool-centre region) is cleared down to the floor by the roughing levels (its disc lies in
    // their sweep; + the corner radius for a bull nose's scallops), and above the band's top by
    // earlier cuts over the whole region: the walls' entry rapids down to just above the first
    // walls level, recut (DF271) or not, and feeds the last AIR_DOWN_CLEARANCE only
    const low = (finishZ[0] ?? retract) + AIR_DOWN_CLEARANCE + tool.cornerRadius
    if (roughZ.length > 0 && low < retract - 1e-9 && roughed(lead.start))
      b.rapid(at(lead.start, low), 'approach')
    // DF241: slower where the ring's engagement rises above the wall's (inside corners, the
    // corner material the rounded last roughing ring leaves), keeping the wall's chip
    const finishLeft = fcw
    const roughShape = ringShape(outermost)
    const pieces = engagedPieces(lead.ring, {
      radius: R,
      allowance: outermost - wall,
      gap: (p) =>
        roughShape === undefined
          ? outermost - wall
          : contourDistance(roughShape, [p[0] - c[0], p[1] - c[1]]),
      materialLeft: finishLeft,
    })
    for (const [k, z] of finishZ.entries()) {
      const step = pass(roughZ.length + k)
      if (step.isErr()) return Err(step.unwrapErr())
      if (k > 0) relead(b, lead.start, roughed, retract, finishFeed)
      b.line(at(lead.start, z), cutting.plungeRate, 'plunge')
      for (const s of flat(lead.leadIn, z)) b.seg(s, finishFeed, 'leadIn', finishLeft)
      for (const p of pieces) {
        const f = pieceFeed(p, finishFeed, cutting.plungeRate, tool.diameter, finishLeft)
        for (const s of flat([p.seg], z)) b.seg(s, f, 'cut')
      }
      for (const s of flat(lead.leadOut, z)) b.seg(s, finishFeed, 'leadOut', finishLeft)
    }
    b.rapid(at(xyOf(b.position!), retract), 'retract')
  }
  b.rapid(at(xyOf(b.position!), heights.clearanceHeight), 'retract')
  return Ok(toolpath(input, b.build()))
}

const xyOf = (p: Vec3): Vec2 => [p[0], p[1]]

/** Samples per piece of the analytic band checks (DF220 A2). */
export const BAND_SAMPLES = 32

/**
 * DF220 A2: whether a point lies between two nested analytic contours placed at `at` (inside the
 * larger, outside the smaller; either order), or inside `a` alone when `b` is undefined, within
 * 1e-6 mm. Of nested regions the smaller one's signed distance is never below the larger one's,
 * so the smaller and the larger of the two distances decide.
 */
export function inBand(at: Vec2, a: Contour, b: Contour | undefined): (p: Vec2) => boolean {
  return (p) => {
    const q: Vec2 = [p[0] - at[0], p[1] - at[1]]
    const da = contourDistance(a, q)
    if (b === undefined) return da <= 1e-6
    const db = contourDistance(b, q)
    return Math.min(da, db) <= 1e-6 && Math.max(da, db) >= -1e-6
  }
}

/**
 * DF220 A2: from where the last finishing level's lead-out ended to the lead-in's start, at that
 * level: a feed `link` when the line stays in the roughed region, else over the retract plane.
 */
function relead(
  b: MoveBuilder,
  start: Vec2,
  roughed: (p: Vec2) => boolean,
  retract: number,
  feed: number,
): void {
  const pos = b.position!
  const from = xyOf(pos)
  if (Math.hypot(start[0] - from[0], start[1] - from[1]) <= EPSILON) return
  if (segInside({ kind: 'line', from, to: start }, roughed, BAND_SAMPLES))
    b.line([start[0], start[1], pos[2]], feed, 'link')
  else {
    b.rapid([pos[0], pos[1], retract], 'retract')
    b.rapid([start[0], start[1], retract], 'traverse')
  }
}

/** Whether the roughing rings stop short of the wall (a finishing ring follows). */
const finishing0 = (outermost: number, wall: number) => outermost - wall > EPSILON

/**
 * DF220 A1: corner radius per roughing ring offset of a rectangle pocket (absent: the shape's
 * own, `max(cornerRadius − offset, 0)`), rounded analytically to at most `target`: an inner ring
 * within the coverage cap of the ring outside it (`cornerCap`, 90° corners, the step between
 * them, the flat radius), the outermost within the finishing allowance's cap (AQ3), or not at all
 * when it is the wall ring itself (`allowance` undefined). Radii gaining less than
 * `MIN_CORNER_RADIUS` are left as they are. Doc: docs/modes/plan-v0.1.md#pocket-offset-clearing
 */
export function roughCorners(
  contour: Contour,
  offsets: readonly number[],
  outermost: number,
  allowance: number | undefined,
  target: number,
  flatRadius: number,
): Map<number, number> {
  const out = new Map<number, number>()
  if (contour.kind !== 'rectangle' || !(target >= MIN_CORNER_RADIUS)) return out
  const natural = (o: number) => Math.max(contour.cornerRadius - o, 0)
  const right = Math.PI / 2
  for (const [i, o] of offsets.entries()) {
    const outer = offsets[i + 1]
    let cap: number
    if (outer === undefined || Math.abs(o - outermost) <= EPSILON) {
      if (allowance === undefined) continue
      cap = natural(o) + cornerCap(right, { kind: 'leftover', allowance })
    } else
      cap =
        natural(outer) + cornerCap(right, { kind: 'coverage', step: outer - o, reach: flatRadius })
    const half = Math.min(contour.length, contour.width) / 2 - o
    const r = Math.min(target, cap, half)
    if (r - natural(o) >= MIN_CORNER_RADIUS) out.set(o, r)
  }
  return out
}
