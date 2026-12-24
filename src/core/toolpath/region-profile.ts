/**
 * Profile of a general loop or open path (task T2): passes by offset from the offcut side to the
 * part side (`outside`, `inside`), centreline grooves (`on`, closed loops and open paths, the
 * open ones zigzag by level), ramp or plunge entry, lifts over tabs placed by arc length, and a
 * finishing pass with tangent lead-in and lead-out arcs of `leadRadius`: at full depth, of a
 * through cut down to the floor it leaves, cut through afterwards (`holdLevels`, DF1213). Every
 * offset comes from the 2D port; arcs stay exact (G2/G3).
 * Doc: docs/modes/plan-v0.3.md#profile-on-general-loops
 *
 * General profiles reach it as `regionProfile` requests (`regionProfileOperation` in requests/profile.ts);
 * v0.1 rectangle/circle profiles keep `generateProfile` (plan-v0.3.md#wiring-t1-t2).
 */
import { EPSILON, type Vec2, type Vec3 } from '../geometry/model'
import { regionLoops, reverseLoop, signedArea, type Loop, type Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { checkChain } from '../geometry/2d/wire'
import { chainLength, chainPointAt } from '../geometry/2d/measure'
import { Err, Ok, type AppResult } from '../../shared/result'
import { noSteps, type Steps } from '../workers/steps'
import {
  commonIssues,
  cutLevels,
  cutTop,
  holdLevels,
  offsetCutting,
  passSteps,
  springLevels,
  toolpath,
} from './common'
import { rowPositions } from './facing'
import type {
  AdaptiveFallback,
  FeedRole,
  GeneratorInput,
  ProfileStrategy,
  Toolpath,
  ToolpathTool,
} from './model'
import {
  flat,
  MoveBuilder,
  segPoint,
  segReverse,
  segsLength,
  slope,
  walkRing,
  type Seg,
  type Seg3,
} from './path'
import { TOOL_FIT_TOLERANCE } from './pocket'
import {
  generateRegionPocket,
  REST_TOLERANCE,
  SLOT_CLEARANCE,
  type RoughingRest,
} from './region-pocket'
import { toolpathStats } from './stats'
import { arcLeads, blendLink, leadOptions, tangentEnd, type Lead, type Pose } from './leads'
import { ringCornerRadius, roundCorners } from './corner-rounding'
import { clipRing, restArea, restLinkClear, type RestArea } from './region-rest'
import {
  elementSeg,
  linkInside,
  loopRing,
  pathInside,
  ringClosest,
  ringFrom,
  ringStart,
  type RingPoint,
} from './region-rings'
import type { TabOutline } from '../geometry/tab-hold'
import { diskHitsGeneralBands, generalTabBands, type GeneralTabBand } from '../geometry/tab-bands'
import { bandsTop, liftOverTabs } from './tabs'
import { pushAll } from '../../shared/long-arrays'

export type RegionProfileSide = 'outside' | 'inside' | 'on'

/** A profile of one loop or open path, placed in the setup's work plane (WCS XY, mm). */
export interface RegionProfileOperation {
  /**
   * The loop (closed) or path (open) of K3's `profileChain` (geometry/outline.ts), turned into
   * the setup's WCS. Tab positions and the start point are arc lengths from its first point in
   * its own direction (`profileChain` starts at the design's start point, counter-clockwise seen
   * from outside); a WCS turn that mirrors it (clockwise) is fine, offsets do not depend on it.
   */
  readonly chain: Loop
  readonly closed: boolean
  readonly side: RegionProfileSide
  readonly slotWidth: number
  /** Z of the surface the cut starts on. */
  readonly onZ: number
  /** Down to the stock bottom for a through cut, else a blind groove's or step's depth. */
  readonly depth: number
  /** Through cuts go `breakthrough` below the depth; any side may be blind (a step, DF53). */
  readonly through: boolean
  readonly tabs: {
    /**
     * Tab centres as arc lengths along the loop, in [0, length): `resolveProfileTabs` (the
     * centres of `tabStretches`, tabs moved off free sides; empty for open or blind cuts). Empty:
     * no tabs.
     */
    readonly positions: readonly number[]
    /** With corner reliefs: where the bands are built instead of on `chain` (`tabOutline`). */
    readonly bands?: TabOutline | undefined
    readonly width: number
    /** Up from the bottom of the cut (`onZ − depth`); with `heights`, the highest of them. */
    readonly thickness: number
    /**
     * DF965: each tab's own height up from the bottom of the cut, by `positions` index, when they
     * differ (another setup cut the part's bottom up unevenly). Absent: all `thickness`.
     */
    readonly heights?: readonly number[] | undefined
    /** DF1213: how far the part's bottom lies above the bottom of the cut (`partLift`); absent: 0. */
    readonly lift?: number | undefined
  }
  /**
   * DF122 R4: a roughing profile (`inside`/`outside`): its level passes only, from the part side
   * at R + `finishAllowance` (its wall margin) out to the slot's far side; no finishing pass. The
   * caller gives it no tabs and stops it above its skin (`depth`).
   */
  readonly roughing?: true | undefined
  /**
   * DF122 R4: rest machining after a roughing profile of the same loop and slot: its tool radius,
   * corner radius, wall margin and floor depth. At levels at or above its floor each level pass is
   * clipped to what the roughing left (R3's `clipRing`); below it, and the finishing pass, are
   * cut whole. Doc: docs/modes/roughing.md#implementation-r4
   */
  readonly restAfter?: ProfileRestAfter | undefined
  /**
   * AC7b (ACQ13): an adaptive through `outside` roughing profile's clearing band widened into the
   * offcut (`widenedSlot`: about 2.2 D + the wall, kept out of the workholding, the part's other
   * operations and the alignment aids, clipped to the stock's reach; always holding the slot's own
   * band). Only the adaptive clearing reads it; the offset passes (and every fallback) cut the
   * slot. Absent: the slot's band. Doc: docs/plans/proposal-adaptive-clearing.md#ac7b-implementation-notes
   */
  readonly widened?: Region | undefined
}

/**
 * DF122 R4: what a roughing profile cleared: `RoughingRest` and the slot it cut (`roughingSlot`).
 */
export interface ProfileRestAfter extends RoughingRest {
  readonly slotWidth: number
}

export interface RegionProfileStrategy extends ProfileStrategy {
  /** Lead-in/out arc radius of the finishing pass (mm, default 0.5 D); 0 = straight leads. */
  readonly leadRadius: number
}

export type RegionProfileInput = GeneratorInput<RegionProfileOperation, RegionProfileStrategy>

/**
 * Pass spacing on general loops: min(stepover, R), for a blind groove's floor min(stepover, flat
 * radius). With steps ≤ the radius every point between two offset passes lies within reach of the
 * outer one for any loop (the pocket's argument, plan-v0.3.md § Pocket); v0.1's analytic shapes
 * allowed up to 2R (√2·R inside rectangles). Larger stepovers are clamped (T-G, T-H note).
 */
export function profileStep(tool: ToolpathTool, stepover: number, blind: boolean): number {
  return Math.min(stepover, tool.diameter / 2 - (blind ? tool.cornerRadius : 0))
}

/** Whether `profileStep` clamps the requested stepover (the T-H info note). */
export function profileStepClamped(tool: ToolpathTool, stepover: number, blind: boolean): boolean {
  return profileStep(tool, stepover, blind) < stepover - EPSILON
}

/** One closed pass with the side its offcut (the cleared slot) lies on, seen along travel. */
interface Ring {
  readonly segs: Seg[]
  readonly offcutLeft: boolean
}

interface Passes {
  /** Groups of closed rings per pass distance, in cutting order; pieces nearest-first. */
  readonly rough: Ring[][]
  /** The open path's centreline (zigzag by level). */
  readonly centre?: Seg[]
  readonly finish: Ring[]
  /** Tool centres of the roughing: straight links stay inside it, else retract (T-I). */
  readonly link: Region
  /** Tool centres of the whole slot: lead arcs must stay inside it. */
  readonly free: Region
  /** Straight lead length (the allowance) when no arc fits. */
  readonly straight: number
  /** The slot covers an inside opening (no slug): no tabs. */
  readonly covers: boolean
}

const EMPTY: Region = { pieces: [] }

/** `steps.step()` before every level and before the finishing pass. */
export function generateRegionProfile(
  input: RegionProfileInput,
  port: Region2dPort,
  steps: Steps = noSteps,
): AppResult<Toolpath> {
  // AC7: the slot cleared adaptively (docs/plans/proposal-adaptive-clearing.md#ac7-implementation-notes)
  if (input.strategy.clearing === 'adaptive') return adaptiveProfile(input, port, steps)
  // AC3: feeds rated as adaptive clearing, cut by the offset passes: at the slot values
  if (input.cutting.adaptive !== undefined)
    return profileCut({ ...input, cutting: offsetCutting(input.cutting) }, port, steps)
  return profileCut(input, port, steps)
}

/** What `checkProfile` found: the loop as a region (closed), the wall's tool-centre distance. */
interface Checked {
  readonly L: Region
  readonly wallD: number
  /** The chain's length (0 when it is invalid). */
  readonly length: number
}

/** The input's invariants and checks (`commonIssues` and the profile's own). */
function checkProfile(input: RegionProfileInput, port: Region2dPort): AppResult<Checked> {
  const { tool, cutting, operation: op, strategy: st } = input
  const where = 'generateRegionProfile'
  const R = tool.diameter / 2
  const sw = op.slotWidth
  const on = op.side === 'on'
  const issues = commonIssues(input)
  issues.positive('operation.slotWidth', sw)
  issues.positive('operation.depth', op.depth)
  issues.nonNegative('strategy.breakthrough', st.breakthrough)
  issues.nonNegative('strategy.finishAllowance', st.finishAllowance)
  if (st.finishStepdown !== undefined) issues.positive('strategy.finishStepdown', st.finishStepdown)
  issues.nonNegative('strategy.leadRadius', st.leadRadius)
  if (!(st.rampAngle >= 0.5 && st.rampAngle <= 30))
    issues.rule('invariant', 'strategy.rampAngle', 'range', 'rampAngle must be 0.5°–30°', {
      rampAngle: st.rampAngle,
    })
  if (cutting.stepover > tool.diameter + EPSILON)
    issues.rule('invariant', 'cutting.stepover', 'atMost', 'stepover must be ≤ tool diameter', {
      stepover: cutting.stepover,
      max: tool.diameter,
    })
  const chainOk = checkChain(op.chain.elements, op.closed, where)
  if (chainOk.isErr())
    for (const i of chainOk.unwrapErr().issues)
      issues.rule('invariant', 'operation.chain', i.rule, i.message, i.params ?? {})
  const length = chainOk.isOk() ? chainLength(op.chain) : 0
  if (chainOk.isOk() && op.closed && Math.abs(signedArea(op.chain)) <= 1e-9)
    issues.rule('invariant', 'operation.chain', 'noArea', 'the loop encloses no area')
  if (chainOk.isOk() && length <= 1e-3)
    issues.rule('invariant', 'operation.chain', 'empty', 'the path is too short to cut', {
      length,
    })
  if (!op.closed && !on)
    issues.rule('invariant', 'operation.side', 'openNeedsOn', 'an open path needs side "on"')
  const tabs = op.tabs
  if (tabs.positions.length > 0) {
    if (!op.closed || !op.through)
      issues.rule(
        'invariant',
        'operation.tabs.positions',
        'tabsNotAllowed',
        'tabs need a closed loop cut through',
      )
    issues.positive('operation.tabs.width', tabs.width)
    if (!(tabs.thickness > 0 && tabs.thickness < op.depth))
      issues.rule(
        'invariant',
        'operation.tabs.thickness',
        'range',
        'tabs.thickness must be > 0 and < the depth',
        { thickness: tabs.thickness },
      )
    // DF965: one height per tab, none above the highest
    if (
      tabs.heights !== undefined &&
      (tabs.heights.length !== tabs.positions.length ||
        !tabs.heights.every((h) => h > 0 && h <= tabs.thickness + 1e-9))
    )
      issues.rule(
        'invariant',
        'operation.tabs.heights',
        'range',
        'one tab height per position, each > 0 and at most tabs.thickness',
        { heights: tabs.heights.length, positions: tabs.positions.length },
      )
    tabs.positions.forEach((s, i) => {
      if (!(Number.isFinite(s) && s >= 0 && s < length))
        issues.rule(
          'invariant',
          `operation.tabs.positions.${i}`,
          'tabOutside',
          'a tab lies outside the loop',
          { position: s, length },
        )
    })
    const sorted = [...(tabs.bands?.positions ?? tabs.positions)].sort((a, b) => a - b)
    const turn = tabs.bands === undefined ? length : chainLength(tabs.bands.chain)
    for (let i = 0; i < sorted.length && sorted.length > 1; i++) {
      const gap =
        i + 1 < sorted.length ? sorted[i + 1]! - sorted[i]! : sorted[0]! + turn - sorted[i]!
      if (gap < tabs.width - 1e-9) {
        issues.rule('invariant', 'operation.tabs.positions', 'tabsOverlap', 'tabs overlap', {
          width: tabs.width,
        })
        break
      }
    }
  }
  if (tool.diameter > sw + TOOL_FIT_TOLERANCE)
    issues.rule('check', 'tool.diameter', 'toolTooLarge', 'the tool is wider than the slot', {
      diameter: tool.diameter,
      slotWidth: sw,
    })
  const blind = !op.through
  const flatRadius = R - tool.cornerRadius
  if (blind && sw > tool.diameter + EPSILON && flatRadius <= EPSILON)
    issues.rule('check', 'tool', 'noFlat', 'the tool has no flat bottom to clear a wide groove', {
      cornerRadius: tool.cornerRadius,
    })
  // the loop as a region; an inside tool up to TOOL_FIT_TOLERANCE wider than it is accepted
  let L: Region = EMPTY
  let wallD = R
  if (issues.invariant.length === 0 && op.closed) {
    // counter-clockwise first: `normalise` subtracts a lone clockwise loop
    const ccw = signedArea(op.chain) > 0 ? op.chain : reverseLoop(op.chain)
    const norm = port.normalise([ccw])
    if (norm.isErr()) return Err(norm.unwrapErr())
    L = norm.unwrap()
    if (op.side === 'inside') {
      const fits = (d: number): AppResult<boolean> =>
        port.offset(L, d).map((r) => r.pieces.length > 0)
      const full = fits(R)
      if (full.isErr()) return Err(full.unwrapErr())
      if (!full.unwrap()) {
        wallD = R - TOOL_FIT_TOLERANCE
        const near = fits(wallD)
        if (near.isErr()) return Err(near.unwrapErr())
        if (!near.unwrap())
          issues.rule(
            'check',
            'tool.diameter',
            'toolTooLarge',
            'the tool is wider than the opening',
            {
              diameter: tool.diameter,
            },
          )
      }
    }
  }
  const pre = issues.result(where, input.planOperationId)
  return pre.map(() => ({ L, wallD, length }))
}

/**
 * Which rough levels `profileCut` cuts (AC7, after an adaptive clearing): `none` (only the
 * finishing pass), or those from `top` down (the levels under the tabs' top).
 */
type RoughLevels = 'none' | { readonly top: number }

/** The profile by its offset passes; `steps.step()` before every level and the finishing pass. */
function profileCut(
  input: RegionProfileInput,
  port: Region2dPort,
  steps: Steps,
  roughLevels?: RoughLevels,
): AppResult<Toolpath> {
  const { tool, cutting, heights, operation: op, strategy: st } = input
  const where = 'generateRegionProfile'
  const R = tool.diameter / 2
  const sw = op.slotWidth
  const on = op.side === 'on'
  const checked = checkProfile(input, port)
  if (checked.isErr()) return Err(checked.unwrapErr())
  const { L, wallD, length } = checked.unwrap()
  const blind = !op.through
  const tabs = op.tabs

  const spacing = profileStep(tool, cutting.stepover, blind)
  const climb = st.direction === 'climb'
  const a = st.finishAllowance
  const passesOf = (allowance: number, climbing: boolean) =>
    !op.closed
      ? onPathPasses(port, op.chain, R, sw, allowance, spacing, climbing)
      : on
        ? onLoopPasses(port, L, R, sw, allowance, spacing, climbing)
        : sidePasses(port, L, op.side === 'outside', wallD, R, sw, allowance, spacing, climbing, {
            target: ringCornerRadius(st.cornerRadius, tool.diameter),
            reach: R - (blind ? tool.cornerRadius : 0),
            roughing: op.roughing === true,
          })
  const plan = passesOf(a, climb)
  if (plan.isErr())
    return Err(plan.unwrapErr().withContext(where, { planOperationId: input.planOperationId }))
  // DF122 R4: a roughing profile has no finishing pass
  // PW13: the walls pass's own direction: its rings reversed (the offcut on the other side)
  const turnFinish = st.finishDirection !== undefined && st.finishDirection !== st.direction
  const planned = plan.unwrap()
  const passes =
    op.roughing === true
      ? { ...planned, finish: [] }
      : turnFinish
        ? { ...planned, finish: planned.finish.map(reverseRing) }
        : planned
  // DF122 R4: what an earlier roughing profile cleared, as tool-centre positions of this tool
  let rest: RestArea | undefined
  if (op.restAfter !== undefined && op.closed && !on) {
    const r = profileRestInside(port, L, op.side === 'outside', op.restAfter, R)
    if (r.isErr())
      return Err(r.unwrapErr().withContext(where, { planOperationId: input.planOperationId }))
    if (r.unwrap().pieces.length > 0) rest = restArea(r.unwrap())
  }

  // tabs: bands across the slot at the given positions (none when the slot covers an opening)
  let bands: GeneralTabBand[] = []
  if (tabs.positions.length > 0 && !passes.covers) {
    const ccw = signedArea(op.chain) > 0
    const [lo, hi]: [number, number] = on
      ? [-sw / 2, sw / 2]
      : (op.side === 'outside') === ccw
        ? [-sw, 0]
        : [0, sw]
    const { chain, positions, into } = tabs.bands ?? { ...tabs, chain: op.chain, into: 0 }
    // the part side is offset 0: the bands go on to the walls of the reliefs
    bands = generalTabBands(
      chain,
      positions,
      tabs.width,
      lo === 0 ? -into : lo,
      hi === 0 ? into : hi,
    )
  }
  // the highest tab's top; DF965: each tab its own (`heights`)
  const tabTop = op.onZ - op.depth + tabs.thickness
  const tops = bands.map((_, i) => op.onZ - op.depth + (tabs.heights?.[i] ?? tabs.thickness))
  const topAt = (p: Vec2) => bandsTop((band) => diskHitsGeneralBands(p, R, [band]), bands, tops)
  const lift = (pieces: Seg3[]): Seg3[] =>
    bands.length === 0 ? pieces : liftOverTabs(pieces, topAt, tabTop, Math.min(R / 4, 0.5))
  const liftZ = (p: Vec2, z: number) => {
    const top = z < tabTop && bands.length > 0 ? topAt(p) : undefined
    return top !== undefined && z < top ? top : z
  }

  // the start point: the chain's start, unless a tab is there (then mid-way to the next tab)
  let s0 = 0
  if (bands.length > 0) {
    const sorted = [...tabs.positions].sort((a, b) => a - b)
    const reach = tabs.width / 2 + R
    const circ = (a: number) => Math.min(Math.abs(a), length - Math.abs(a))
    const i = sorted.findIndex((c) => circ(c) < reach)
    if (i >= 0) {
      const c = sorted[i]!
      const next = i + 1 < sorted.length ? sorted[i + 1]! : sorted[0]! + length
      s0 = ((sorted.length === 1 ? c + length / 2 : (c + next) / 2) + length) % length
    }
  }
  const P0 = chainPointAt(op.chain, s0, op.closed).unwrap().point

  const bottom = op.onZ - op.depth - (op.through ? st.breakthrough : 0)
  const retract = op.onZ + heights.retractHeight
  const tan = Math.tan((st.rampAngle * Math.PI) / 180)
  const feed = cutting.feedRate
  const b = new MoveBuilder({ diameter: tool.diameter, floor: cutting.plungeRate })
  const at = (p: Vec2, z: number): Vec3 => [p[0], p[1], z]
  const xy = (): Vec2 => [b.position![0], b.position![1]]
  /**
   * Pieces in order, vertical moves (tab lifts and drops) between them at the plunge rate. The
   * lifts and drops are `cut`, as is a ramp's piece flattened on a tab's top. DF220 A3: pieces of
   * a ring name its part side (`partLeft`: the ring's `offcutLeft` negated), so its arcs with the
   * part outside them feed at the concave-arc feed; links and the open path's centreline do not.
   */
  const emit = (pieces: readonly Seg3[], role: FeedRole, f = feed, partLeft?: boolean) => {
    for (const piece of pieces) {
      const pos = b.position!
      if (Math.abs(pos[2] - piece.z0) > EPSILON)
        b.line([pos[0], pos[1], piece.z0], cutting.plungeRate, 'cut')
      b.seg(piece, f, role === 'ramp' && piece.z1 >= piece.z0 - EPSILON ? 'cut' : role, partLeft)
    }
  }
  const lineTo = (p: Vec2, z: number): Seg3[] => [
    { seg: { kind: 'line', from: xy(), to: p }, z0: z, z1: z },
  ]
  /** Up to the retract plane (if below it) and over to `p` on it. */
  const goTo = (p: Vec2) => {
    const pos = b.position
    if (pos === undefined) b.rapid(at(p, heights.clearanceHeight), 'traverse')
    else if (pos[2] < retract) b.rapid([pos[0], pos[1], retract], 'retract')
    b.rapid(at(p, retract), pos === undefined || pos[2] > retract + 1e-9 ? 'approach' : 'traverse')
  }
  // the passes being cut: the roughing's, then the through levels' (DF1213)
  let cur: Passes = passes
  let linkRings = regionLoops(passes.link).map((l) => loopRing(l))
  const canLink = (p: Vec2, q: Vec2, z: number) =>
    b.position !== undefined &&
    Math.abs(b.position[2] - z) <= 1e-9 &&
    cur.link.pieces.length > 0 &&
    linkInside(port, cur.link, linkRings, p, q)
  /** To `p` at level z: a straight feed inside the roughed band, else retract, rapid, plunge. */
  const reach = (p: Vec2, z: number) => {
    if (canLink(xy(), p, z)) emit(lift(lineTo(p, z)), 'link')
    else {
      goTo(p)
      b.line(at(p, liftZ(p, z)), cutting.plungeRate, 'plunge')
    }
  }
  /** Cut the rings of a group nearest-first, from their points closest to the tool. */
  const cutGroup = (group: readonly Ring[], z: number) => {
    const todo = [...group]
    while (todo.length > 0) {
      const here = b.position === undefined ? P0 : xy()
      let bi = 0
      let best = ringClosest(todo[0]!.segs, here)!
      todo.forEach((r, i) => {
        const c = ringClosest(r.segs, here)!
        if (c.distance < best.distance) {
          bi = i
          best = c
        }
      })
      const picked = todo.splice(bi, 1)[0]!
      let ring = ringFrom(picked.segs, best.index, best.u)
      const p = ringStart(ring)
      // DF220 A2: arc–line–arc inside the roughed band where the straight link may go and the
      // blend fits, else `reach`
      const from = heading(z)
      const blend =
        from !== undefined && canLink(xy(), p, z)
          ? blendLink(from, ring, (segs) => pathInside(port, cur.link, linkRings, segs))
          : undefined
      if (blend === undefined) reach(p, z)
      else {
        emit(lift(flat(blend.link, z)), 'link')
        ring = blend.ring
      }
      cutRing(ring, z, !picked.offcutLeft)
    }
  }
  // DF220 A2: where and heading which way the last ring cut ended (a blended link leaves there)
  let ringEnd: Pose | undefined
  const cutRing = (ring: readonly Seg[], z: number, partLeft: boolean) => {
    emit(lift(flat(ring, z)), 'cut', feed, partLeft)
    const last = ring.at(-1)
    ringEnd = last === undefined ? undefined : { at: segPoint(last, 1), t: tangentEnd(last) }
  }
  /** The pose the tool left its last ring with, if it still stands there at level z. */
  const heading = (z: number): Pose | undefined => {
    const pos = b.position
    if (ringEnd === undefined || pos === undefined || Math.abs(pos[2] - z) > 1e-9) return undefined
    return Math.hypot(pos[0] - ringEnd.at[0], pos[1] - ringEnd.at[1]) <= 1e-9 ? ringEnd : undefined
  }
  const ringCount = (p: Passes) => p.rough.reduce((n, g) => n + g.length, 0)
  let oneRing = ringCount(passes) === 1
  /** The closed rings' first one at a level, from the offcut side: the nearest to `P0`. */
  const firstRing = (groups: readonly (readonly Ring[])[]) => {
    const first = Math.max(
      0,
      groups.findIndex((g) => g.length > 0),
    )
    const group = [...groups[first]!]
    let bi = 0
    let best = ringClosest(group[0]!.segs, P0)!
    group.forEach((r, i) => {
      const c = ringClosest(r.segs, P0)!
      if (c.distance < best.distance) {
        bi = i
        best = c
      }
    })
    const picked = group.splice(bi, 1)[0]!
    return { first, group, picked, best }
  }
  /**
   * DF699: where a level that stays down starts on its first ring: the point nearest to the tool,
   * which stands at the end of the level `above`. On the only ring that is where it stands; with
   * several, the straight way there must lie in the band `above` cleared. Undefined: it lifts.
   */
  const stayEntry = (above: number, segs: readonly Seg[]): RingPoint | undefined => {
    const c = ringClosest(segs, xy())
    if (c === undefined || b.position === undefined || Math.abs(b.position[2] - above) > 1e-9)
      return undefined
    // a ring shorter than the tool is wide is bored: the lift clears its chips as a peck
    if (oneRing) return c.distance <= 1e-6 && segsLength(segs) >= tool.diameter ? c : undefined
    return canLink(xy(), ringStart(ringFrom(segs, c.index, c.u)), above) ? c : undefined
  }
  const canRamp = (segs: readonly Seg[], drop: number) =>
    st.entry === 'ramp' && drop > EPSILON && segsLength(segs) >= tool.diameter - EPSILON

  // over the material earlier cuts left (DF61): no passes wholly in air; AC7: after an adaptive
  // clearing none, or the levels under the tabs' top
  const roughMaterial =
    typeof roughLevels === 'object'
      ? { ...input.material, top: Math.min(input.material?.top ?? op.onZ, roughLevels.top) }
      : input.material
  const finishing = passes.finish.length > 0
  // DF1213: the walls are finished while a floor holds the part, then the cut goes through at final
  // size (docs/modes/plan-v0.1.md#walls-before-the-cut-through-df1213). Not where nothing comes
  // loose (a slot that covers the opening), nor after an adaptive clearing that went through
  const hold =
    finishing && op.through && !passes.covers && roughLevels !== 'none'
      ? holdLevels(
          op.onZ,
          bottom,
          cutting.stepdown,
          op.onZ - op.depth + (tabs.lift ?? 0),
          roughMaterial,
          typeof roughLevels === 'object',
        )
      : undefined
  const zs =
    roughLevels === 'none'
      ? []
      : (hold?.rough ?? cutLevels(op.onZ, bottom, cutting.stepdown, roughMaterial))
  // DF76: finishing levels of `finishStepdown` (absent: one level at full depth)
  const finishZ = finishing
    ? springLevels(
        cutLevels(op.onZ, hold?.floor ?? bottom, st.finishStepdown ?? Infinity, input.material),
        st.springPass,
      )
    : []
  const throughZ = hold?.through ?? []
  const pass = passSteps(steps, zs.length + finishZ.length + throughZ.length)
  let previous = cutTop(op.onZ, bottom, roughMaterial)
  let fromStart = true
  // DF699 stay-down between levels (docs/modes/cleared-moves.md#profile-levels-stay-down-df699):
  // the level above when these closed rings were cut over their full length there, by this
  // toolpath; undefined: the level is entered from the retract plane
  let above: number | undefined
  const stockBottom = op.through ? op.onZ - op.depth : -Infinity
  /** No tab where the tool stands nor at `p` (both ends of a short link). */
  const offTabs = (p: Vec2) => topAt(xy()) === undefined && topAt(p) === undefined
  /** A through level that ends on a wall: off it, to the roughing's ring, before the tool goes up. */
  const offWall = (z: number) => {
    const here = xy()
    const near = passes.rough
      .flat()
      .flatMap((r) => {
        const c = ringClosest(r.segs, here)
        return c === undefined ? [] : [{ c, segs: r.segs }]
      })
      .sort((a, b) => a.c.distance - b.c.distance)[0]
    if (near === undefined || Math.abs(b.position![2] - z) > 1e-9) return
    const p = ringStart(ringFrom(near.segs, near.c.index, near.c.u))
    if (canLink(here, p, z)) emit(lift(lineTo(p, z)), 'leadOut')
  }
  /** One level's rings, from `previous` down to `z`. */
  const cutLevel = (z: number, kind: 'rough' | 'through') => {
    let entry =
      above === undefined || (kind === 'rough' && bands.length > 0 && z < tabTop)
        ? undefined
        : stayEntry(above, firstRing(cur.rough).picked.segs)
    if (entry !== undefined && above! < tabTop && bands.length > 0) {
      const { picked } = firstRing(cur.rough)
      if (!offTabs(ringStart(ringFrom(picked.segs, entry.index, entry.u)))) entry = undefined
    }
    // closed loops lift after a level (v0.1) unless the next one stays down
    if (above !== undefined && entry === undefined && b.position !== undefined)
      b.rapid(at(xy(), retract), 'retract')
    b.pass(kind)
    let groups = cur.rough
    if (cur.centre !== undefined) {
      // open path: along, then back one level lower (T-E), from the end nearest the tool
      const fwd = cur.centre
      const rev = [...fwd].reverse().map(segReverse)
      if (b.position !== undefined) {
        const here = xy()
        const a = ringStart(fwd)
        const e = ringStart(rev)
        fromStart =
          Math.hypot(here[0] - a[0], here[1] - a[1]) <= Math.hypot(here[0] - e[0], here[1] - e[1])
      }
      const path = fromStart ? fwd : rev
      const e0 = ringStart(path)
      const pos = b.position
      const there =
        pos !== undefined &&
        Math.hypot(pos[0] - e0[0], pos[1] - e0[1]) <= 1e-9 &&
        Math.abs(pos[2] - previous) <= 1e-9
      if (!there) {
        goTo(e0)
        b.line(at(e0, previous), cutting.plungeRate, 'approach')
      }
      if (canRamp(path, previous - z)) {
        const { walked, back } = zigzag(path, (previous - z) / tan)
        emit(slope(walked, previous, z), 'ramp')
        emit(flat(back, z), 'cut')
      } else b.line(at(e0, z), cutting.plungeRate, 'plunge')
      emit(flat(path, z), 'cut')
      fromStart = !fromStart
    } else if (
      kind === 'rough' &&
      rest !== undefined &&
      z >= op.onZ - op.restAfter!.floorDepth - 1e-9
    ) {
      // DF122 R4: a rest level: each pass clipped to what the roughing left, pass by pass from
      // the offcut side; runs start in roughed air (a feed link through air, else a plunge)
      for (const group of groups) {
        const items: { segs: Seg[]; run: boolean; partLeft: boolean }[] = []
        for (const ring of group) {
          const partLeft = !ring.offcutLeft
          const c = clipRing(port, ring.segs, rest, R)
          if (c.kind === 'whole') items.push({ segs: ring.segs, run: false, partLeft })
          else for (const r of c.runs) items.push({ segs: [...r.segs], run: true, partLeft })
        }
        while (items.length > 0) {
          const here = b.position === undefined ? P0 : xy()
          const dist = (it: { segs: Seg[]; run: boolean }) => {
            if (!it.run) return ringClosest(it.segs, here)!.distance
            const s = ringStart(it.segs)
            return Math.hypot(s[0] - here[0], s[1] - here[1])
          }
          let bi = 0
          items.forEach((it, i) => {
            if (dist(it) < dist(items[bi]!)) bi = i
          })
          const it = items.splice(bi, 1)[0]!
          const level = b.position !== undefined && Math.abs(b.position[2] - z) <= 1e-9
          if (it.run) {
            const s0 = ringStart(it.segs)
            if (level && restLinkClear(port, rest, [], xy(), s0)) emit(lift(lineTo(s0, z)), 'link')
            else {
              goTo(s0)
              b.line(at(s0, liftZ(s0, z)), cutting.plungeRate, 'plunge')
            }
            emit(lift(flat(it.segs, z)), 'cut', feed, it.partLeft)
            continue
          }
          const c = ringClosest(it.segs, here)!
          const ring = ringFrom(it.segs, c.index, c.u)
          const p0 = ringStart(ring)
          if (level && canLink(xy(), p0, z)) emit(lift(lineTo(p0, z)), 'link')
          else {
            goTo(p0)
            if (canRamp(ring, previous - z)) {
              b.line(at(p0, liftZ(p0, previous)), cutting.plungeRate, 'approach')
              const { walked, lap } = walkRing(ring, (previous - z) / tan)
              emit(lift(slope(walked, previous, z)), 'ramp', feed, it.partLeft)
              emit(lift(flat(lap, z)), 'cut', feed, it.partLeft)
              continue
            }
            b.line(at(p0, liftZ(p0, z)), cutting.plungeRate, 'plunge')
          }
          emit(lift(flat(ring, z)), 'cut', feed, it.partLeft)
        }
      }
      if (b.position !== undefined) b.rapid(at(xy(), retract), 'retract')
      // the rest levels come first, so `above` is still undefined: the next level enters from above
      previous = z
      return
    } else {
      // closed: the first ring from the start point, entered by ramp along it or plunge
      const { first, group, picked, best } = firstRing(groups)
      const partLeft = !picked.offcutLeft
      const start = entry ?? best
      const ring = ringFrom(picked.segs, start.index, start.u)
      const p0 = ringStart(ring)
      if (entry === undefined) {
        goTo(p0)
        // DF699: the ring was cut at the level above, so this column is clear down to it
        if (
          above !== undefined &&
          (bands.length === 0 || z >= tabTop) &&
          above > stockBottom + EPSILON &&
          above + SLOT_CLEARANCE < retract
        )
          b.rapid(at(p0, above + SLOT_CLEARANCE), 'approach')
      } else if (!oneRing) emit(lineTo(p0, above!), 'link')
      if (canRamp(ring, previous - z)) {
        b.line(at(p0, liftZ(p0, previous)), cutting.plungeRate, 'approach')
        const { walked, lap } = walkRing(ring, (previous - z) / tan)
        emit(lift(slope(walked, previous, z)), 'ramp', feed, partLeft)
        cutRing(lap, z, partLeft)
      } else {
        b.line(at(p0, liftZ(p0, z)), cutting.plungeRate, 'plunge')
        cutRing(ring, z, partLeft)
      }
      cutGroup(group, z)
      groups = groups.slice(first + 1)
    }
    for (const g of groups) cutGroup(g, z)
    previous = z
    // an open groove stays down for the way back (T-E); after an adaptive clearing the rings above
    // are not this toolpath's
    if (cur.centre === undefined && typeof roughLevels !== 'object') above = z
    else if ((cur.centre === undefined || cur.rough.length > 0) && b.position !== undefined)
      b.rapid(at(xy(), retract), 'retract')
  }
  for (const [k, z] of zs.entries()) {
    const s = pass(k)
    if (s.isErr()) return Err(s.unwrapErr())
    cutLevel(z, 'rough')
  }
  if (above !== undefined && b.position !== undefined) b.rapid(at(xy(), retract), 'retract')

  // finishing: the part-side pass(es) in levels down to full depth, lead arcs from the offcut
  // side (T-D), at the finishing feed (DF74); each level re-enters from the retract plane
  if (finishing) {
    b.pass('finish')
    const finishFeed = cutting.finishFeedRate ?? feed
    const todo = [...passes.finish]
    while (todo.length > 0) {
      const here = b.position === undefined ? P0 : xy() // DF122: the finishing pass may be the first cut
      let bi = 0
      let bd = Infinity
      todo.forEach((r, i) => {
        const d = ringClosest(r.segs, here)!.distance
        if (d < bd) {
          bd = d
          bi = i
        }
      })
      const r = todo.splice(bi, 1)[0]!
      const p = ringClosest(r.segs, P0)!
      // PW13: the walls pass's lead options
      const leads = leadOptions(
        st.lead === undefined ? {} : { lead: st.lead },
        st.leadRadius,
        passes.straight,
      )
      const lead = profileLead(
        port,
        ringFrom(r.segs, p.index, p.u),
        r.offcutLeft,
        leads.radius,
        passes.free,
        leads.straight,
      )
      for (const [k, z] of finishZ.entries()) {
        const s = pass(zs.length + k)
        if (s.isErr()) return Err(s.unwrapErr())
        goTo(lead.start)
        b.line(at(lead.start, liftZ(lead.start, z)), cutting.plungeRate, 'plunge')
        // `lift` works piece by piece, so the three parts lift as one
        emit(lift(flat(lead.leadIn, z)), 'leadIn', finishFeed, !r.offcutLeft)
        emit(lift(flat(lead.ring, z)), 'cut', finishFeed, !r.offcutLeft)
        emit(lift(flat(lead.leadOut, z)), 'leadOut', finishFeed, !r.offcutLeft)
      }
      // the through levels go on from the last ring's end, on the floor
      if (todo.length > 0 || hold === undefined) b.rapid(at(xy(), retract), 'retract')
    }
  }
  if (hold !== undefined) {
    // at final size, in the walls' direction. An outside profile's part comes loose with its wall
    // ring, so that one goes first and the rest runs away from it; an inside profile's slug with
    // the ring beside it, first as in the roughing
    const last = passesOf(0, (st.finishDirection ?? st.direction) === 'climb')
    if (last.isErr())
      return Err(last.unwrapErr().withContext(where, { planOperationId: input.planOperationId }))
    const p = last.unwrap()
    cur = op.side === 'outside' ? { ...p, rough: [...p.rough].reverse() } : p
    linkRings = regionLoops(cur.link).map((l) => loopRing(l))
    oneRing = ringCount(cur) === 1
    previous = hold.floor
    above = cur.centre === undefined ? hold.floor : undefined
    for (const [k, z] of throughZ.entries()) {
      const s = pass(zs.length + finishZ.length + k)
      if (s.isErr()) return Err(s.unwrapErr())
      if (k > 0 && bands.length > 0) above = undefined
      cutLevel(z, 'through')
      if (op.side !== 'outside' && op.closed) offWall(z)
    }
  }
  if (b.position !== undefined && b.position[2] < retract) b.rapid(at(xy(), retract), 'retract')
  b.rapid(at(xy(), heights.clearanceHeight), 'retract')
  return Ok(toolpath(input, b.build()))
}

// ---------------------------------------------------------------- adaptive (AC7)

/** AC7: the profile strategy without the adaptive keys (its offset passes). */
function withoutClearing(st: RegionProfileStrategy): RegionProfileStrategy {
  const { clearing: _clearing, bothWays: _bothWays, ...rest } = st
  return rest
}

/**
 * AC7: the profile with its slot cleared adaptively, as a pocket of the slot's material
 * (`slotBand`, `generateRegionPocket` roughing with `clearing: 'adaptive'`, leaving the allowance),
 * then its finishing pass by the offset generator; with tabs the clearing stops at their top and
 * the offset passes cut the levels under it (lifting over the tabs). The whole profile is cut by
 * its offset passes at the slot values (`offsetCutting`) when the tool cannot turn in the slot
 * (`narrow`: narrower than about 2 D + the allowance, the US 7,577,490 design-around), when a
 * piece of the clearing falls back (its `adaptiveFallbacks`), and in rest machining after a
 * roughing profile (its clipped passes, as AC1's pockets without a seed).
 * Doc: docs/plans/proposal-adaptive-clearing.md#ac7-implementation-notes
 */
function adaptiveProfile(
  input: RegionProfileInput,
  port: Region2dPort,
  steps: Steps,
): AppResult<Toolpath> {
  const { tool, cutting, operation: op, strategy: st } = input
  const where = 'generateRegionProfile'
  const plain = { ...input, cutting: offsetCutting(cutting), strategy: withoutClearing(st) }
  const offset = (fallbacks: readonly AdaptiveFallback[]) =>
    profileCut(plain, port, steps).map((tp) =>
      // DF1325: the whole profile, so Plan says it as of a pocket (DF1161)
      fallbacks.length === 0
        ? tp
        : { ...tp, adaptiveFallbacks: fallbacks, adaptiveUnused: true as const },
    )
  const checked = checkProfile(input, port)
  if (checked.isErr()) return Err(checked.unwrapErr())
  if (op.restAfter !== undefined) return offset([])
  const ctx = { planOperationId: input.planOperationId }
  const R = tool.diameter / 2
  const a = st.finishAllowance
  const L = checked.unwrap().L
  // AC7b: a widened roughing slot's band (docs/plans/proposal-adaptive-clearing.md#ac7b-implementation-notes)
  const band = op.widened !== undefined ? Ok(op.widened) : slotBand(port, op, L, a)
  if (band.isErr()) return Err(band.unwrapErr().withContext(where, ctx))
  const centre = port.offset(band.unwrap(), R + a)
  if (centre.isErr()) return Err(centre.unwrapErr().withContext(where, ctx))
  if (centre.unwrap().pieces.length === 0) return offset(['narrow'])
  // tabs (a closed loop cut through, its slot not covering an opening): down to their top
  let tabbed = op.tabs.positions.length > 0
  if (tabbed && op.side === 'inside') {
    const slug = port.offset(L, op.slotWidth)
    if (slug.isErr()) return Err(slug.unwrapErr().withContext(where, ctx))
    tabbed = slug.unwrap().pieces.length > 0
  }
  const tabTop = op.onZ - op.depth + op.tabs.thickness
  const depth = tabbed
    ? op.depth - op.tabs.thickness
    : op.depth + (op.through ? st.breakthrough : 0)
  const cleared = generateRegionPocket(
    {
      ...input,
      operation: { region: band.unwrap(), onZ: op.onZ, depth, roughing: true },
      strategy: {
        entry: st.entry === 'plunge' ? 'plunge' : 'helix',
        helixDiameter: ADAPTIVE_HELIX_SHARE * tool.diameter,
        rampAngle: st.rampAngle,
        finishAllowance: a,
        finishStepdown: depth,
        direction: st.direction,
        ...(st.cornerRadius === undefined ? {} : { cornerRadius: st.cornerRadius }),
        clearing: 'adaptive',
        ...(st.bothWays === true ? { bothWays: true as const } : {}),
      },
    },
    port,
    steps,
  )
  if (cleared.isErr()) return Err(cleared.unwrapErr().withContext(where, ctx))
  const fallbacks = cleared.unwrap().adaptiveFallbacks ?? []
  if (fallbacks.length > 0) return offset(fallbacks)
  // a roughing profile (no tabs, no finishing pass) is its clearing alone
  if (op.roughing === true && !tabbed) return cleared
  const rest = profileCut(plain, port, steps, tabbed ? { top: tabTop } : 'none')
  if (rest.isErr()) return rest
  const passes = [...cleared.unwrap().passes, ...rest.unwrap().passes]
  return Ok({
    ...cleared.unwrap(),
    passes,
    stats: toolpathStats(passes, input.maxFeedRate, input.planner),
  })
}

/** AC7: the entry helix of an adaptive slot (× D; the pocket's default, profiles have no key). */
export const ADAPTIVE_HELIX_SHARE = 0.8

/**
 * AC7: the slot's material as a region: an `outside`/`inside` profile's from the loop to the
 * slot's far side plus `allowance` (the clearing leaves the allowance on both walls, so it reaches
 * the far side; an inside slot that covers the opening: the whole opening); an `on` groove's
 * between its walls (both finished), an open path's round it.
 */
export function slotBand(
  port: Region2dPort,
  op: RegionProfileOperation,
  L: Region,
  allowance: number,
): AppResult<Region> {
  const sw = op.slotWidth
  if (!op.closed) return port.offsetPath(op.chain, sw / 2)
  if (op.side === 'on')
    return port
      .offset(L, -sw / 2)
      .andThen((outer) =>
        port
          .offset(L, sw / 2)
          .andThen((inner) =>
            inner.pieces.length === 0 ? Ok(outer) : port.difference(outer, inner),
          ),
      )
  const far = sw + allowance
  if (op.side === 'outside') return port.offset(L, -far).andThen((o) => port.difference(o, L))
  return port
    .offset(L, far)
    .andThen((slug) => (slug.pieces.length === 0 ? Ok(L) : port.difference(L, slug)))
}

// ---------------------------------------------------------------- passes per kind

/** Closed rings of every loop of `region`, region-on-left unless `reverse`. */
function ringsOf(region: Region, reverse: boolean, offcutInRegion: boolean): Ring[] {
  return regionLoops(region)
    .map((l) => ({ segs: loopRing(l, reverse), offcutLeft: offcutInRegion !== reverse }))
    .filter((r) => r.segs.length > 0)
}

/** Distances from `a` to `b` in equal steps ≤ `step`, or just `a` if they meet. */
const spaced = (a: number, b: number, step: number): number[] =>
  b - a <= EPSILON ? [a] : rowPositions(a, b, step)

/**
 * `outside` / `inside`: tool-centre passes at distances from the loop, the part side at R +
 * allowance, toward the offcut in steps ≤ `spacing`, cut from the offcut side. Rings of an
 * outside pass keep the part on their left when climbing reversed (v0.1: outside climb runs
 * clockwise, inside climb counter-clockwise); every loop of an offset is cut (necks split).
 */
function sidePasses(
  port: Region2dPort,
  L: Region,
  outside: boolean,
  wallD: number,
  R: number,
  sw: number,
  allowance: number,
  spacing: number,
  climb: boolean,
  rounding?: SideRounding,
): AppResult<Passes> {
  const regions = new Map<number, Region>()
  /** The tool-centre region at distance d (cached): outside grows, inside shrinks. */
  const off = (d: number): AppResult<Region> => {
    const hit = regions.get(d)
    if (hit !== undefined) return Ok(hit)
    const r = port.offset(L, outside ? -d : d)
    if (r.isOk()) regions.set(d, r.unwrap())
    return r
  }
  const far = Math.max(wallD, sw - R)
  const first = Math.min(wallD + allowance, far)
  const reverse = outside ? climb : !climb
  const offcutIn = !outside
  const rough: Ring[][] = []
  const ds = spaced(first, far, spacing)
  for (const [i, d] of [...ds.entries()].reverse()) {
    const r = off(d)
    if (r.isErr()) return Err(r.unwrapErr())
    // DF220 A1: a pass rounded away from the part (an outside pass's concave corners, an inside
    // pass's convex ones): never the slot's far side (it would cut past it) nor the wall itself
    let region = r.unwrap()
    const limit =
      rounding === undefined || (i === ds.length - 1 && i > 0)
        ? undefined
        : i > 0
          ? ({ kind: 'coverage', step: d - ds[i - 1]!, reach: rounding.reach } as const)
          : !rounding.roughing && first - wallD > EPSILON
            ? ({ kind: 'leftover', allowance: first - wallD } as const)
            : undefined
    if (limit !== undefined) {
      const got = roundCorners(port, region, rounding!.target, limit, outside)
      if (got.isErr()) return Err(got.unwrapErr())
      region = got.unwrap().region
    }
    const rings = ringsOf(region, reverse, offcutIn)
    if (rings.length > 0) rough.push(rings)
  }
  const wall = off(wallD)
  const farR = off(far)
  const firstR = off(first)
  const slug = outside ? Ok(L) : port.offset(L, sw)
  for (const r of [wall, farR, firstR, slug]) if (r.isErr()) return Err(r.unwrapErr())
  const between = (inner: Region, outer: Region) =>
    outside ? port.difference(outer, inner) : port.difference(inner, outer)
  const link = between(firstR.unwrap(), farR.unwrap())
  if (link.isErr()) return Err(link.unwrapErr())
  const free = between(wall.unwrap(), farR.unwrap())
  if (free.isErr()) return Err(free.unwrapErr())
  const wallRings = ringsOf(wall.unwrap(), reverse, offcutIn)
  const finishing = first - wallD > EPSILON && rough.length > 0
  return Ok({
    // too narrow for the allowance anywhere: rough at the wall itself (v0.1 clamps it)
    rough: rough.length > 0 ? rough : [wallRings],
    finish: finishing ? wallRings : [],
    link: link.unwrap(),
    free: free.unwrap(),
    straight: first - wallD,
    covers: !outside && slug.unwrap().pieces.length === 0,
  })
}

/** DF220 A1: how `sidePasses` rounds its rough passes (`roundCorners`). */
interface SideRounding {
  /** The strategy's corner radius (`ringCornerRadius`). */
  readonly target: number
  /** The radius that covers the floor between passes (`profileStep`'s). */
  readonly reach: number
  /** A roughing profile (DF122 R4): its part-side pass keeps its corners (its owner's rest). */
  readonly roughing: boolean
}

/**
 * DF122 R4: the tool-centre positions (radius `R`) whose disc lies wholly in what a roughing
 * profile of loop `L` cleared: its tool centres run from R' + wall to its slot's far side
 * max(R', slot − R') (as `sidePasses` roughs it, the wall clamped to the slot), so it cleared that
 * band grown by its flat radius on both sides; that region shrunk by `R` − `REST_TOLERANCE` (as
 * the pocket's `restInside`). Empty when its tool does not fit (an inside opening too small).
 */
export function profileRestInside(
  port: Region2dPort,
  L: Region,
  outside: boolean,
  rough: ProfileRestAfter,
  R: number,
): AppResult<Region> {
  return profileRoughCleared(port, L, outside, rough).andThen((cleared) =>
    cleared.pieces.length === 0 ? Ok(EMPTY) : port.offset(cleared, R - REST_TOLERANCE),
  )
}

/**
 * DF122 R4: what a roughing profile of loop `L` cleared at its floor: its tool-centre band (as
 * `profileRestInside` describes it) grown by its flat radius on both sides. Shared with the Plan
 * viewport's rest shading (rest-shading.ts).
 */
export function profileRoughCleared(
  port: Region2dPort,
  L: Region,
  outside: boolean,
  rough: ProfileRestAfter,
): AppResult<Region> {
  const far = Math.max(rough.radius, rough.slotWidth - rough.radius)
  const near = Math.min(rough.radius + rough.wall, far)
  const flatR = rough.radius - rough.cornerRadius
  const a = port.offset(L, outside ? -near : near)
  if (a.isErr()) return a
  const b = port.offset(L, outside ? -far : far)
  if (b.isErr()) return b
  // the band's outer and inner tool-centre boundaries
  const [outer, inner] = outside ? [b.unwrap(), a.unwrap()] : [a.unwrap(), b.unwrap()]
  if (outer.pieces.length === 0) return Ok(EMPTY)
  const grown = port.offset(outer, -flatR)
  if (grown.isErr()) return grown
  const cut = inner.pieces.length === 0 ? Ok(EMPTY) : port.offset(inner, flatR)
  if (cut.isErr()) return cut
  return cut.unwrap().pieces.length === 0
    ? Ok(grown.unwrap())
    : port.difference(grown.unwrap(), cut.unwrap())
}

/** Half-width of tool-centre travel in an `on` slot; slightly negative within the fit tolerance. */
function onEdge(R: number, sw: number): number {
  return Math.max(0, sw / 2 - R)
}

/**
 * `on` a closed loop: the centreline ring, then pairs of rings at ±d (inner side: offset +d,
 * outer side: −d) out to the walls less the allowance; finishing rings at both walls. The inner
 * side runs as an outside profile of the loop (the island is the part), the outer side as an
 * inside profile; the centreline as the inner side.
 */
function onLoopPasses(
  port: Region2dPort,
  L: Region,
  R: number,
  sw: number,
  allowance: number,
  spacing: number,
  climb: boolean,
): AppResult<Passes> {
  const edge = onEdge(R, sw)
  const roughEdge = Math.max(0, edge - allowance)
  const pair = (d: number): AppResult<Ring[]> => {
    const inner = port.offset(L, d)
    if (inner.isErr()) return Err(inner.unwrapErr())
    const outer = port.offset(L, -d)
    if (outer.isErr()) return Err(outer.unwrapErr())
    return Ok([...ringsOf(inner.unwrap(), climb, false), ...ringsOf(outer.unwrap(), !climb, true)])
  }
  const band = (d: number): AppResult<Region> => {
    if (d <= EPSILON) return Ok(EMPTY)
    const outer = port.offset(L, -d)
    if (outer.isErr()) return Err(outer.unwrapErr())
    const inner = port.offset(L, d)
    if (inner.isErr()) return Err(inner.unwrapErr())
    return port.difference(outer.unwrap(), inner.unwrap())
  }
  const rough: Ring[][] = [ringsOf(L, climb, false)]
  for (const d of spaced(0, roughEdge, spacing).slice(1)) {
    const r = pair(d)
    if (r.isErr()) return Err(r.unwrapErr())
    if (r.unwrap().length > 0) rough.push(r.unwrap())
  }
  const link = band(roughEdge)
  if (link.isErr()) return Err(link.unwrapErr())
  const free = band(edge)
  if (free.isErr()) return Err(free.unwrapErr())
  let finish: Ring[] = []
  if (edge - roughEdge > EPSILON) {
    const r = pair(edge)
    if (r.isErr()) return Err(r.unwrapErr())
    finish = r.unwrap()
  }
  return Ok({
    rough,
    finish,
    link: link.unwrap(),
    free: free.unwrap(),
    straight: edge - roughEdge,
    covers: false,
  })
}

/**
 * `on` an open path: the centreline zigzag by level (T-E), then closed rings round the path
 * (`offsetPath` by d) out to the walls less the allowance, and the finishing ring(s) of the band
 * at the walls. The walls lie outside the band region, so its rings run as an inside profile.
 */
function onPathPasses(
  port: Region2dPort,
  chain: Loop,
  R: number,
  sw: number,
  allowance: number,
  spacing: number,
  climb: boolean,
): AppResult<Passes> {
  const centre: Seg[] = []
  for (const e of chain.elements) {
    const s = elementSeg(e)
    if (s !== undefined) centre.push(s)
  }
  const edge = onEdge(R, sw)
  const roughEdge = Math.max(0, edge - allowance)
  const bandOf = (d: number): AppResult<Region> =>
    d <= EPSILON ? Ok(EMPTY) : port.offsetPath(chain, d)
  const rough: Ring[][] = []
  for (const d of spaced(0, roughEdge, spacing).slice(1)) {
    const r = bandOf(d)
    if (r.isErr()) return Err(r.unwrapErr())
    const rings = ringsOf(r.unwrap(), !climb, true)
    if (rings.length > 0) rough.push(rings)
  }
  const link = bandOf(roughEdge)
  if (link.isErr()) return Err(link.unwrapErr())
  const free = bandOf(edge)
  if (free.isErr()) return Err(free.unwrapErr())
  const finish = edge - roughEdge > EPSILON ? ringsOf(free.unwrap(), !climb, true) : []
  return Ok({
    rough,
    centre,
    finish,
    link: link.unwrap(),
    free: free.unwrap(),
    straight: edge - roughEdge,
    covers: false,
  })
}

// ---------------------------------------------------------------- open-path ramp

/**
 * The first `length` mm along the open path `fwd`, turning back at its ends as often as needed
 * (`walked`), and the way back from where that ends to the path's start along the path (`back`).
 */
export function zigzag(fwd: readonly Seg[], length: number): { walked: Seg[]; back: Seg[] } {
  const total = segsLength(fwd)
  const rev = [...fwd].reverse().map(segReverse)
  const walked: Seg[] = []
  let left = length
  let forward = true
  for (;;) {
    const leg = forward ? fwd : rev
    if (left <= total + 1e-9) {
      pushAll(walked, walkRing(leg, Math.min(left, total)).walked)
      const t = forward ? Math.min(left, total) : total - Math.min(left, total)
      const back = t > 1e-9 ? walkRing(fwd, t).walked.reverse().map(segReverse) : []
      return { walked, back }
    }
    pushAll(walked, leg)
    left -= total
    forward = !forward
  }
}

// ---------------------------------------------------------------- leads

/** PW13: a closed ring the other way round (the offcut then on its other side). */
function reverseRing(r: Ring): Ring {
  return { segs: [...r.segs].reverse().map(segReverse), offcutLeft: !r.offcutLeft }
}

/**
 * Lead-in and lead-out of the finishing ring `ring` (closed, from its start): `arcLeads` (quarter
 * arcs of `leadRadius`, then ½, ¼, tangent on the offcut side) inside `free` (the slot's
 * tool-centre region, sampled); else straight leads of `straight` along the normal, else none.
 */
export function profileLead(
  port: Region2dPort,
  ring: Seg[],
  offcutLeft: boolean,
  leadRadius: number,
  free: Region,
  straight: number,
): Lead {
  return arcLeads(
    ring,
    offcutLeft,
    leadRadius,
    free.pieces.length > 0 ? (p) => port.contains(free, p) : undefined,
    straight,
  )
}
