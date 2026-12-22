/**
 * Profile with tabs: through cut along a closed shape, slot passes from the part side away from
 * it, ramp or plunge entry, lifts over the tabs, optional finishing pass before the cut through.
 * Doc: docs/modes/plan-v0.1.md#profile-with-tabs and #toolpath-generators-task-210
 */
import { contourParam, offsetContour, perimeter } from '../geometry/contour'
import {
  EPSILON,
  partLift,
  tabHeight,
  tabHeightAt,
  type AnalyticContour as Contour,
  type Vec2,
  type Vec3,
} from '../geometry/model'
import { slotCoversOpening } from '../geometry/operations'
import { analyticTabCentres } from '../geometry/tab-hold'
import { Err, Ok, type AppResult } from '../../shared/result'
import { noSteps, type Steps } from '../workers/steps'
import {
  commonIssues,
  cutLevels,
  cutTop,
  holdLevels,
  passSteps,
  springLevels,
  toolpath,
} from './common'
import { rowPositions } from './facing'
import type { FeedRole, ProfileInput, Toolpath } from './model'
import {
  flat,
  MoveBuilder,
  ringSegs,
  segPoint,
  segsLength,
  slope,
  walkRing,
  type Seg,
  type Seg3,
} from './path'
import {
  BAND_SAMPLES,
  inBand,
  inradius,
  ringOffsets,
  roughCorners,
  TOOL_FIT_TOLERANCE,
  wallMiddle,
} from './pocket'
import {
  arcLeads,
  blendLink,
  leadOptions,
  segInside,
  tangentEnd,
  type Lead,
  type Pose,
} from './leads'
import { ringCornerRadius } from './corner-rounding'
import { ringClosest, ringFrom, ringStart } from './region-rings'
import { bandsTop, diskHitsBands, liftOverTabs, tabBands } from './tabs'

/**
 * `steps.step()` before every level and before the finishing pass. `blind`: the cut ends inside the
 * material although its input is a through one (the calibration boss): nothing comes loose, so the
 * walls stay the last cut (DF1213).
 */
export function generateProfile(
  input: ProfileInput,
  steps: Steps = noSteps,
  blind = false,
): AppResult<Toolpath> {
  const { tool, cutting, heights, stock, operation: op, strategy: st } = input
  const shape = op.shape.contour
  const c = op.shape.center
  // the material left under the slot (DF50): earlier setups may have cleared some from below
  const T = op.throughDepth ?? stock.thickness
  const R = tool.diameter / 2
  const sw = op.slotWidth
  const issues = commonIssues(input)
  issues.positive('operation.slotWidth', sw)
  issues.nonNegative('strategy.breakthrough', st.breakthrough)
  issues.nonNegative('strategy.finishAllowance', st.finishAllowance)
  if (st.finishStepdown !== undefined) issues.positive('strategy.finishStepdown', st.finishStepdown)
  if (!(st.rampAngle >= 0.5 && st.rampAngle <= 30))
    issues.rule('invariant', 'strategy.rampAngle', 'range', 'rampAngle must be 0.5°–30°', {
      rampAngle: st.rampAngle,
    })
  if (cutting.stepover > tool.diameter + EPSILON)
    issues.rule('invariant', 'cutting.stepover', 'atMost', 'stepover must be ≤ tool diameter', {
      stepover: cutting.stepover,
      max: tool.diameter,
    })
  if (!(Number.isInteger(op.tabs.count) && op.tabs.count >= 0))
    issues.rule(
      'invariant',
      'operation.tabs.count',
      'integer',
      'tabs.count must be an integer ≥ 0',
      {
        count: op.tabs.count,
      },
    )
  if (op.tabs.count > 0) {
    issues.positive('operation.tabs.width', op.tabs.width)
    if (!(op.tabs.thickness > 0 && tabHeight(op) < T))
      issues.rule(
        'invariant',
        'operation.tabs.thickness',
        'range',
        'tabs.thickness must be > 0 and < the material it cuts through',
        {
          thickness: op.tabs.thickness,
        },
      )
  }
  if (tool.diameter > sw + TOOL_FIT_TOLERANCE)
    issues.rule('check', 'tool.diameter', 'toolTooLarge', 'the tool is wider than the slot', {
      diameter: tool.diameter,
      slotWidth: sw,
    })
  const m = inradius(shape)
  const outside = op.side === 'outside'
  if (!outside && R > m + TOOL_FIT_TOLERANCE)
    issues.rule('check', 'tool.diameter', 'toolTooLarge', 'the tool is wider than the opening', {
      diameter: tool.diameter,
      narrowest: 2 * m,
    })
  const ok = issues.result('generateProfile', input.planOperationId)
  if (ok.isErr()) return Err(ok.unwrapErr())

  const covers = slotCoversOpening(op)
  const tabCount = covers ? 0 : op.tabs.count
  // tabs over free sides moved (design-v0.4.md#tabs-relocate-off-free-sides-tb1)
  const { centres, moved: relocated } = analyticTabCentres(op, stock, tabCount)
  const bandsResult = tabBands(op, centres)
  if (bandsResult.isErr())
    return Err(
      bandsResult
        .unwrapErr()
        .withContext('generateProfile', { planOperationId: input.planOperationId }),
    )
  const bands = bandsResult.unwrap()
  // the highest tab's top; DF965: each tab its own (`tabHeightAt`)
  const tabTop = -T + tabHeight(op)
  const tops = bands.map((_, i) => -T + tabHeightAt(op, i))
  const topAt = (p: Vec2) => bandsTop((band) => diskHitsBands(p, R, [band]), bands, tops)
  const lift = (pieces: Seg3[]): Seg3[] =>
    bands.length === 0 ? pieces : liftOverTabs(pieces, topAt, tabTop, Math.min(R / 4, 0.5))
  const liftZ = (p: Vec2, z: number) => {
    const top = z < tabTop && bands.length > 0 ? topAt(p) : undefined
    return top !== undefined && z < top ? top : z
  }

  // Slot passes as distances from the shape into the slot, cut from the offcut/slug side to the
  // part side, so breakthrough frees the offcut with no pass beside it afterwards (a covering
  // inside slot: from the center outwards, as a pocket).
  const far = Math.max(R, sw - R)
  const first = Math.min(R + st.finishAllowance, covers ? m : far)
  const spacing = Math.min(
    cutting.stepover,
    !outside && shape.kind === 'rectangle' ? Math.SQRT2 * R : 2 * R,
  )
  const distances = covers
    ? ringOffsets(first, m, spacing)
    : rowPositions(first, Math.max(first, far), spacing).reverse()
  /** The ring at `d`; an inside slot's far ring goes round the slug (its offset by R). */
  const ringContour = (d: number): Contour | undefined => {
    if (outside) return offsetContour(shape, -d).into()
    if (!covers && Math.abs(d - far) <= EPSILON && sw - R > R + EPSILON)
      return offsetContour(shape, sw)
        .andThen((slug) => offsetContour(slug, -R))
        .into()
    return offsetContour(shape, d).into()
  }
  const cw = outside === (st.direction === 'climb')
  // DF220 A1: an inside rectangle's rough passes rounded inwards (away from the part), as the
  // pocket's rings; never the slug's ring (already round) nor the wall ring itself
  const cornersOf = (ds: readonly number[], wall: number) =>
    outside
      ? new Map<number, number>()
      : roughCorners(
          shape,
          ds,
          wall,
          wall - R > EPSILON ? wall - R : undefined,
          ringCornerRadius(st.cornerRadius, tool.diameter),
          R,
        )
  const roughRounded = cornersOf(distances, first)
  /** The pass at `d` as a contour, its corners rounded (DF220 A1). */
  const ringShape = (
    d: number,
    corners: ReadonlyMap<number, number> = roughRounded,
  ): Contour | undefined => {
    const rc0 = ringContour(d)
    const slugRing = !outside && !covers && Math.abs(d - far) <= EPSILON && sw - R > R + EPSILON
    return rc0?.kind === 'rectangle' && !slugRing && corners.has(d)
      ? { ...rc0, cornerRadius: corners.get(d)! }
      : rc0
  }
  const ring = (d: number, s: number, dir = cw, corners?: ReadonlyMap<number, number>): Seg[] => {
    const rc = ringShape(d, corners)
    return rc === undefined ? [] : ringSegs(shape, rc, c, s, dir)
  }
  // PW13: the walls pass's own direction (absent: the cut's)
  const fcw = st.finishDirection === undefined ? cw : outside === (st.finishDirection === 'climb')
  /** Shape arc length nearest to a point. */
  const paramOf = (p: Vec2) => contourParam(shape, [p[0] - c[0], p[1] - c[1]])

  // start between tabs (evenly spaced, so half a spacing after the first one; tabs moved off free
  // sides: the middle of the largest gap between them)
  const start = relocated
    ? largestGapMiddle(centres, perimeter(shape))
    : wallMiddle(shape) + (tabCount > 0 ? perimeter(shape) / (2 * tabCount) : 0)
  const retract = heights.retractHeight
  const bottom = -T - st.breakthrough
  const tan = Math.tan((st.rampAngle * Math.PI) / 180)
  const feed = cutting.feedRate
  const at = (p: Vec2, z: number): Vec3 => [p[0], p[1], z]
  const xy = (p: Vec3): Vec2 => [p[0], p[1]]

  const b = new MoveBuilder({ diameter: tool.diameter, floor: cutting.plungeRate })
  // DF220 A3: the part lies on the passes' part side (left of the travel unless the offcut is);
  // their arcs with the part outside them (an inside profile's corners, the leads) feed at the
  // concave-arc feed, links do not
  const partLeft = outside !== cw
  /**
   * Pieces in order, with vertical moves between them (lifts over tabs and drops after them) at
   * the plunge rate: a purely vertical move never exceeds it (the Z axis is the slowest). The
   * lifts and drops are `cut`, as is a ramp's piece flattened on a tab's top. Pieces on a pass
   * (`onPass`) feed arcs by the concave-arc rule (DF220 A3).
   */
  const emit = (
    pieces: readonly Seg3[],
    role: FeedRole,
    f = feed,
    onPass = role !== 'link',
    left = partLeft,
  ) => {
    for (const piece of pieces) {
      const pos = b.position!
      if (Math.abs(pos[2] - piece.z0) > EPSILON)
        b.line([pos[0], pos[1], piece.z0], cutting.plungeRate, 'cut')
      b.seg(
        piece,
        f,
        role === 'ramp' && piece.z1 >= piece.z0 - EPSILON ? 'cut' : role,
        onPass ? left : undefined,
      )
    }
  }
  const lineTo = (p: Vec2, z: number): Seg3[] => {
    const from = xy(b.position!)
    return [{ seg: { kind: 'line', from, to: p }, z0: z, z1: z }]
  }

  const finishing = first - R > EPSILON
  // DF1213: the walls are finished while a floor holds the part, then the cut goes through at final
  // size (docs/modes/plan-v0.1.md#walls-before-the-cut-through-df1213); a slot that covers the
  // opening leaves no piece to come loose
  const hold =
    finishing && !covers && !blind
      ? holdLevels(0, bottom, cutting.stepdown, -T + partLift(op.tabs), input.material)
      : undefined
  // over the material earlier cuts left (DF61): no passes wholly in air
  const zs = hold?.rough ?? cutLevels(0, bottom, cutting.stepdown, input.material)
  // DF76: finishing levels of `finishStepdown` (absent: one level at full depth)
  const finishZ = finishing
    ? springLevels(
        cutLevels(0, hold?.floor ?? bottom, st.finishStepdown ?? Infinity, input.material),
        st.springPass,
      )
    : []
  const throughZ = hold?.through ?? []
  const pass = passSteps(steps, zs.length + finishZ.length + throughZ.length)
  /** One level's rings, in cutting order. */
  interface Rings {
    readonly kind: 'rough' | 'through'
    readonly distances: readonly number[]
    readonly corners: ReadonlyMap<number, number>
    readonly dir: boolean
    /** The tool centres they cut (DF699). */
    readonly swept: (p: Vec2) => boolean
  }
  const ringsOf = (
    kind: Rings['kind'],
    ds: readonly number[],
    corners: ReadonlyMap<number, number>,
    dir: boolean,
  ): Rings => {
    const near = ringShape(Math.min(...ds), corners)
    return {
      kind,
      distances: ds,
      corners,
      dir,
      swept:
        near === undefined
          ? () => false
          : inBand(c, near, covers ? undefined : ringShape(Math.max(...ds), corners)),
    }
  }
  const rough = ringsOf('rough', distances, roughRounded, cw)
  // DF1213: the wall ring is one of them. An outside profile's part comes loose with it, so it goes
  // first and the rest runs away from the part; an inside profile's slug with the ring beside it
  const fromWall = rowPositions(R, far, spacing)
  const order = outside ? fromWall : [...fromWall].reverse()
  const through = ringsOf('through', order, cornersOf(order, R), fcw)
  /**
   * DF699: the first ring `segs` turned to start at its point nearest to the tool, which stands
   * at the end of the level above: where it stands on the only ring; with several, a straight way
   * there inside the band that level cleared (between these nested convex rings it always is; a
   * blocked way would lift as before). Undefined: the level is entered from the retract plane.
   */
  const stayEntry = (rings: Rings, segs: readonly Seg[]): { ring: Seg[]; at: Vec2 } | undefined => {
    const here = xy(b.position!)
    const n = ringClosest(segs, here)
    const turned = n === undefined ? [] : ringFrom(segs, n.index, n.u)
    const p = turned.length > 0 ? ringStart(turned) : c
    const away = Math.hypot(p[0] - here[0], p[1] - here[1])
    // a ring shorter than the tool is wide is bored: the lift clears its chips as a peck
    if (rings.distances.length === 1)
      return away <= 1e-6 && segsLength(turned) >= tool.diameter
        ? { ring: turned, at: p }
        : undefined
    return segInside({ kind: 'line', from: here, to: p }, rings.swept, BAND_SAMPLES)
      ? { ring: turned, at: p }
      : undefined
  }
  /** No tab between the tool, at rest at level `z`, and `p` (both ends of a short link). */
  const offTabs = (p: Vec2, z: number) =>
    Math.abs(b.position![2] - z) <= 1e-9 &&
    (z >= tabTop || (topAt(xy(b.position!)) === undefined && topAt(p) === undefined))
  /**
   * The rings of a level from `previous` down to `z`. `above`: the level over it, when its rings
   * were cut there and the tool stands on it.
   */
  const cutLevel = (rings: Rings, previous: number, z: number, above: number | undefined) => {
    const { distances: ds, corners, dir } = rings
    const left = outside !== dir
    const own = ring(ds[0]!, start, dir, corners)
    const stay = above === undefined ? undefined : stayEntry(rings, own)
    const entry = stay !== undefined && offTabs(stay.at, above!) ? stay : undefined
    if (b.position !== undefined && entry === undefined)
      b.rapid(at(xy(b.position), retract), 'retract')
    b.pass(rings.kind)
    const ring0 = entry?.ring ?? own
    const p0 = entry?.at ?? (ring0.length > 0 ? segPoint(ring0[0]!, 0) : c)
    if (entry === undefined) {
      const first = b.position === undefined
      if (first) b.rapid(at(p0, heights.clearanceHeight), 'traverse')
      b.rapid(at(p0, retract), first ? 'approach' : 'traverse')
    } else if (ds.length > 1) emit(lineTo(p0, above!), 'link')
    // DF220 A2: where and heading which way the last pass ended, and its distance
    let from: { d: number; pose: Pose } | undefined
    const cutPass = (d: number, segs: readonly Seg[]) => {
      emit(lift(flat(segs, z)), 'cut', feed, true, left)
      const last = segs.at(-1)!
      from = { d, pose: { at: segPoint(last, 1), t: tangentEnd(last) } }
    }
    if (ring0.length === 0) {
      // the ring collapsed to a point (tool ≈ opening): plunge straight down, as boring
      b.line(at(p0, liftZ(p0, z)), cutting.plungeRate, 'plunge')
    } else if (st.entry === 'ramp' && previous - z > EPSILON) {
      b.line(at(p0, liftZ(p0, previous)), cutting.plungeRate, 'approach')
      const { walked, lap } = walkRing(ring0, (previous - z) / tan)
      emit(lift(slope(walked, previous, z)), 'ramp', feed, true, left)
      cutPass(ds[0]!, lap)
    } else {
      b.line(at(p0, liftZ(p0, z)), cutting.plungeRate, 'plunge')
      cutPass(ds[0]!, ring0)
    }
    for (const d of ds.slice(1)) {
      let segs = ring(d, paramOf(xy(b.position!)), dir, corners)
      if (segs.length === 0) continue
      // DF706: a corner arc of the ring belongs to one point of the contour, so `paramOf` finds its
      // start, not the point nearest to the tool; a straight link there may cut the corner
      const near = ringClosest(segs, xy(b.position!))
      const s0 = segPoint(segs[0]!, 0)
      const away = Math.hypot(s0[0] - b.position![0], s0[1] - b.position![1])
      if (near !== undefined && near.distance < away - 1e-6)
        segs = ringFrom(segs, near.index, near.u)
      // DF220 A2: an arc–line–arc blend between the two passes where it fits, else straight
      const pos = b.position!
      const prev = from
      const outer = ringShape(d, corners)
      const band =
        prev !== undefined &&
        outer !== undefined &&
        Math.abs(pos[2] - z) <= 1e-9 &&
        Math.hypot(pos[0] - prev.pose.at[0], pos[1] - prev.pose.at[1]) <= 1e-9
          ? inBand(c, outer, ringShape(prev.d, corners))
          : undefined
      const blend =
        band === undefined || prev === undefined
          ? undefined
          : blendLink(prev.pose, segs, (link) =>
              link.every((s) => segInside(s, band, BAND_SAMPLES)),
            )
      if (blend === undefined) emit(lift(lineTo(segPoint(segs[0]!, 0), z)), 'link')
      else {
        emit(lift(flat(blend.link, z)), 'link')
        segs = blend.ring
      }
      cutPass(d, segs)
    }
    // an inside profile's through level ends on the wall: off it before the tool goes up
    if (rings.kind === 'through' && !outside) {
      const beside = ring(first, start)
      const off = ringClosest(beside, xy(b.position!))
      if (off !== undefined)
        emit(lift(lineTo(ringStart(ringFrom(beside, off.index, off.u)), z)), 'leadOut')
    }
  }
  for (const [k, z] of zs.entries()) {
    const step = pass(k)
    if (step.isErr()) return Err(step.unwrapErr())
    // the level above, cut over the same rings; not with a tab at this level
    const above = k > 0 && (bands.length === 0 || z >= tabTop) ? zs[k - 1]! : undefined
    cutLevel(rough, zs[k - 1] ?? cutTop(0, bottom, input.material), z, above)
  }
  if (b.position !== undefined) b.rapid(at(xy(b.position), retract), 'retract')

  // finishing: the part-side ring in levels down to the floor, else to full depth, at the finishing feed (DF74);
  // DF220 A2: tangent quarter-arc leads of R (then ½, ¼) on the offcut side inside the slot's
  // tool-centre band, starting and ending in the roughed band, else straight leads from the
  // part-side rough pass
  if (finishing) {
    b.pass('finish')
    const finishFeed = cutting.finishFeedRate ?? feed
    const wall = ring(R, start, fcw)
    const leadRing = ring(first, start, fcw)
    const finishLeft = outside !== fcw
    // the slot's tool centres (the passes at R and at the far side, unrounded) and the roughed
    // band (the rough passes from `first` to the far one)
    const wallShape = ringContour(R)
    const firstShape = ringShape(first)
    const farShape = covers ? undefined : ringContour(far)
    const roughed =
      firstShape === undefined
        ? () => false
        : inBand(c, firstShape, covers ? undefined : ringShape(far))
    // PW13: the walls pass's lead options
    const leads = leadOptions(st, R, first - R)
    const lead: Lead =
      wall.length > 0 && wallShape !== undefined
        ? arcLeads(
            wall,
            outside === fcw,
            leads.radius,
            inBand(c, wallShape, farShape),
            leads.straight,
            roughed,
          )
        : {
            start: leadRing.length > 0 ? segPoint(leadRing[0]!, 0) : c,
            leadIn: [],
            ring: wall,
            leadOut: [],
          }
    b.rapid(at(lead.start, retract), 'traverse')
    for (const [k, z] of finishZ.entries()) {
      const step = pass(zs.length + k)
      if (step.isErr()) return Err(step.unwrapErr())
      if (k > 0) {
        // back to the lead-in's start at the level above: through the roughed band, else over
        // the retract plane
        const pos = b.position!
        const to = lead.start
        if (Math.hypot(to[0] - pos[0], to[1] - pos[1]) > EPSILON) {
          if (segInside({ kind: 'line', from: xy(pos), to }, roughed, BAND_SAMPLES))
            emit(lift(lineTo(to, finishZ[k - 1]!)), 'link', finishFeed, false)
          else {
            b.rapid([pos[0], pos[1], retract], 'retract')
            b.rapid(at(to, retract), 'traverse')
          }
        }
      }
      b.line(at(lead.start, liftZ(lead.start, z)), cutting.plungeRate, 'plunge')
      emit(lift(flat(lead.leadIn, z)), 'leadIn', finishFeed, true, finishLeft)
      emit(lift(flat(lead.ring, z)), 'cut', finishFeed, true, finishLeft)
      emit(lift(flat(lead.leadOut, z)), 'leadOut', finishFeed, true, finishLeft)
    }
    if (throughZ.length === 0) b.rapid(at(xy(b.position!), retract), 'retract')
  }
  for (const [k, z] of throughZ.entries()) {
    const step = pass(zs.length + finishZ.length + k)
    if (step.isErr()) return Err(step.unwrapErr())
    // the first starts where the walls ended, on the floor
    const previous = throughZ[k - 1] ?? hold!.floor
    cutLevel(through, previous, z, k === 0 || bands.length === 0 ? previous : undefined)
  }
  if (throughZ.length > 0) b.rapid(at(xy(b.position!), retract), 'retract')
  b.rapid(at(xy(b.position!), heights.clearanceHeight), 'retract')
  return Ok(toolpath(input, b.build()))
}

/** The middle of the largest gap between tab centres around a loop of length `P`. */
function largestGapMiddle(centres: readonly number[], P: number): number {
  const sorted = centres.map((c) => ((c % P) + P) % P).sort((a, b) => a - b)
  let best = 0
  let at = 0
  sorted.forEach((c, i) => {
    const next = i + 1 < sorted.length ? sorted[i + 1]! : sorted[0]! + P
    if (next - c > best + 1e-9) {
      best = next - c
      at = (c + next) / 2
    }
  })
  return at
}
