/**
 * The stickout of every tool in a plan (hardening DF945 TS2): the set one, else the recommended
 * one. One number per tool copy over all its operations in every setup, already-cut ones included,
 * so the tool is set out the same at every install.
 *
 * The need comes from what the operations cut and where, never from feeds or finished toolpaths:
 * generating cannot change it. Where the geometry is not known (no 2D port for a named shape, a
 * tilted setup's clamps) the longer reading counts.
 * Doc: docs/modes/plan-v0.1.md#stickout-in-the-plan-df945
 *
 * Pure and headless; mm.
 */
import { Option, Some } from '../../shared/result'
import type { Loop } from '../geometry/2d/model'
import { regionLoops } from '../geometry/2d/model'
import { portMemo } from '../geometry/2d/traps'
import type { Region2dPort } from '../geometry/2d/port'
import { CHORD_TOLERANCE, isLoopChamfer, isWallChamfer } from '../geometry/model'
import type { OperationGeometry, Vec2 } from '../geometry/model'
import { ON_EDGE, openReach } from '../geometry/open-sides'
import { loopChamferEdgeLoops, pocketRegion, profileLoops, shapeOutline } from '../geometry/outline'
import { flattenLoop } from '../geometry/prism'
import { SurfaceTable } from '../design/surfaces'
import { resolveHolder } from '../library/holder'
import {
  recommendedStickout,
  stickoutRange,
  toolLengthsOf,
  type StickoutLimit,
  type StickoutRange,
} from '../library/stickout'
import type { Tool } from '../library/tool'
import { Quantity } from '../quantity/quantity'
import { HOLDER_STOCK_MARGIN } from '../stock/clearance'
import { setupWcs, toWcs } from '../toolpath/wcs'
import { WIDEN_SHARE } from '../toolpath/widen-slot'
import { toolpathTool } from '../toolpath/inputs'
import { aidFootprint, isLaserMark } from './aids'
import {
  aboveOf,
  drillPoint,
  neededStickout,
  STICKOUT_CLEARANCE,
  type ToolCheckInput,
} from './checks'
import {
  operationBase,
  operationCut,
  type EvaluatedOperation,
  type OperationBase,
  type OperationCut,
} from './operation-cut'
import { resolveDecor } from './passes/decor'
import { machiningDTO } from './passes/roughing'
import { loadPlanDTO, operationFrames, type LoadedPlan } from './plan'
import type { PlanOperationDTO, SetupDTO } from './plan.dto'
import { setupTilt } from './setup-frame'
import { setupDirection, setupRotation } from './setups'
import { coneOf } from './strategy'
import { planGeometry, planThroughDepths, wholePlan } from './through'
import { framedWallCorner, planPocketOpening } from './pocket-opening'
import { setStickoutOf } from './set-stickout'
import { MODULE_MARGIN, MODULE_RADIUS } from './module-watch'
import { withoutHolding } from './unheld'
import { segmentDistance, type Prism } from './workholding/obstacles'
import { setupWorkholding } from './workholding/setup'
import { maxOf, minOf } from '../../shared/long-arrays'

/** What decides how far out one operation needs its tool. */
export interface StickoutCause {
  readonly kind: 'cut' | 'workholding' | 'module'
  readonly planOperationId: string
  /** The setup of the item (a tile copy's own). */
  readonly setupId?: string
  readonly itemId?: string
  readonly part?: 'nut' | 'body'
  /** Where the part passes over the item: X and Y in the setup frame, Z of the tip. */
  readonly at?: readonly [number, number, number]
}

/** The stickout an operation needs (mm, not rounded) and why. */
export interface OperationNeed {
  readonly needed: number
  readonly cause: StickoutCause
  /** The deepest the tip goes below the highest stock around it (mm), in any of its setups. */
  readonly cut?: number
}

/** A tool's stickout in the plan (mm). */
export interface PlanStickout {
  /** What every check, feed and toolpath counts with: the set one, else the recommended one. */
  readonly stickout: number
  readonly source: 'set' | 'recommended'
  readonly recommended: number
  readonly limit: StickoutLimit
  /** The largest need over the tool's operations, not rounded. */
  readonly need: OperationNeed
  readonly range: StickoutRange
  /**
   * The deepest the tool reaches below the stock top before its nut meets it: a set stickout, else
   * the tool's max.
   */
  readonly reach: number
}

/** The check input both the plan's checks and the need read (no stickout, no feeds). */
export function cutCheckInput(
  plan: LoadedPlan,
  base: OperationBase,
  cut: OperationCut,
  tool: Tool,
  port: Region2dPort | undefined,
): Omit<ToolCheckInput, 'stepdown' | 'stickout'> {
  return {
    ops: base.ops,
    part: plan.part,
    stock: plan.stock,
    // PF6: each operation's part's frame in a plan of several parts
    ...(plan.parts === undefined
      ? {}
      : { partFrameOf: (id: string) => operationFrames(plan, id).frame }),
    // DF942: a framed part's pocket corners by the toolpath's own rule
    framedCorner: (id, diameter) => {
      const opening = planPocketOpening(plan, id, cut.strategy, port)
      const allowance = cut.strategy.kind === 'pocket' ? cut.strategy.finishAllowance : 0
      return opening && framedWallCorner(opening, diameter, allowance, port)
    },
    throughDepths: planThroughDepths(plan, port),
    ...(cut.recesses === undefined ? {} : { recesses: cut.recesses }),
    tool,
    strategy: cut.strategy,
    ...(base.settings.bevelRough === undefined
      ? {}
      : { bevelRough: base.settings.bevelRough.role }),
  }
}

/**
 * How far an operation's tip goes below the highest stock around it (mm): the deepest cut the
 * plan's checks count, and what lies below or beside it: a drill's point, a V-bit's tip offset, a
 * decorative pass's depth, and on a tilted setup the stock standing above the plane.
 */
function tipDepth(
  plan: LoadedPlan,
  op: EvaluatedOperation,
  setup: SetupDTO | undefined,
  base: OperationBase,
  cut: OperationCut,
  tool: Tool,
  port: Region2dPort | undefined,
): number {
  if (cut.markDepth !== undefined) return cut.markDepth
  if (base.ops.length === 0) return 0
  const i = cutCheckInput(plan, base, cut, tool, port)
  const top = setup === undefined ? undefined : setupTilt(setup, plan)?.top
  const table = SurfaceTable.of(plan.part.operations, plan.stock, plan.part.planes)
  const deepest = Math.max(
    ...base.ops.map((o) => {
      const depth = neededStickout({ ...i, ops: [o] }) - STICKOUT_CLEARANCE
      return top === undefined ? depth : depth - aboveOf(o, plan.part, table) + Math.max(0, top)
    }),
  )
  const { strategy } = cut
  const offset = strategy.kind === 'chamfer' ? (strategy.tipOffsetAsked ?? 0) : 0
  // the walls around a chamfer, which put its tip deeper, need the port beside general shapes: at
  // most the cone's whole height
  const unseen =
    base.kind === 'chamfer' && planGeometry(plan, port).size === 0 ? coneHeight(tool) : 0
  const decor =
    base.settings.decor === undefined || base.settings.decor.type === 'slope'
      ? 0
      : resolveDecor(
          base.settings.decor.type,
          base.settings.decor.params,
          toolpathTool(tool, op.tool ?? ''),
          op.id,
        ).depthMax
  return deepest + offset + unseen + decor + (base.kind === 'drilling' ? drillPoint(tool) : 0)
}

function coneHeight(tool: Tool): number {
  const { diameter, tipDiameter, angle } = coneOf(tool)
  return angle === undefined
    ? 0
    : Math.max(0, (diameter - tipDiameter) / 2 / Math.tan((angle * Math.PI) / 360))
}

// ── the clamp term ───────────────────────────────────────────────────────────────────────────

/**
 * Where an operation takes the tool's axis, in its face or the setup frame: outlines flattened,
 * the area inside them too when `filled`, all grown by `grow` (mm).
 */
interface AxisArea {
  readonly rings: readonly { readonly points: readonly Vec2[]; readonly closed: boolean }[]
  readonly filled: boolean
  readonly grow: number
}

const rectangle = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
]

const ringsOf = (loops: readonly Loop[], closed: boolean): AxisArea['rings'] =>
  loops.flatMap((l) => {
    const points = flattenLoop(l, 'grow').points
    return points.length === 0 ? [] : [{ points, closed }]
  })

/**
 * The axis area of one operation's geometry (face frame; a closed pocket's axis stays the tool's
 * radius inside its outline). Undefined: not known (the whole stock
 * counts). It is never smaller than where the toolpath runs: entries and leads stay within a
 * closed pocket or a slot (an open side's overrun: `setupArea`).
 */
function axisArea(
  g: OperationGeometry | undefined,
  cut: OperationCut,
  tool: Tool,
): AxisArea | undefined {
  const D = tool.diameter.canonical
  const s = cut.strategy
  const allowance = s.kind === 'pocket' || s.kind === 'profile' ? s.finishAllowance : 0
  switch (g?.kind) {
    case 'pocket':
      return {
        rings: ringsOf(regionLoops(pocketRegion(g).region), true),
        filled: true,
        grow: -D / 2,
      }
    case 'drilling':
      return { rings: [{ points: [g.center], closed: false }], filled: false, grow: g.diameter / 2 }
    case 'profile': {
      const { chains, closed } = profileLoops(g)
      // AC7b: an adaptive roughing slot widens into the offcut
      const wide = g.roughing === true ? WIDEN_SHARE * D + allowance : 0
      return { rings: ringsOf(chains, closed), filled: false, grow: Math.max(g.slotWidth, wide, D) }
    }
    case 'line': {
      const outlines = g.paths.map(shapeOutline)
      return {
        rings: outlines.flatMap((o) =>
          o.kind === 'path'
            ? ringsOf([o.path], false)
            : o.kind === 'region'
              ? ringsOf(regionLoops(o.region), true)
              : [],
        ),
        filled: false,
        // a through Line leads out past the stock edge
        grow: 2 * D,
      }
    }
    case 'chamfer':
      if (isLoopChamfer(g))
        return {
          rings: ringsOf(
            loopChamferEdgeLoops(g).map((e) => e.loop),
            true,
          ),
          filled: false,
          grow: g.width + 2 * D,
        }
      if (isWallChamfer(g))
        return {
          rings: ringsOf([{ elements: g.wall.elements }], g.wall.closed === true),
          filled: false,
          grow: g.wall.halfWidth + g.width + 2 * D,
        }
      return {
        rings: [{ points: [g.center], closed: false }],
        filled: false,
        grow: Math.max(g.diameter, g.edgeDiameter) / 2 + D,
      }
    default:
      return undefined
  }
}

/** Whether `p` lies inside the closed rings (even–odd: islands are outside). */
function inside(p: Vec2, rings: AxisArea['rings']): boolean {
  let odd = false
  for (const { points, closed } of rings) {
    if (!closed) continue
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const a = points[i]!
      const b = points[j]!
      if (
        a[1] > p[1] !== b[1] > p[1] &&
        p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]
      )
        odd = !odd
    }
  }
  return odd
}

/** The distance from the area to an item's footprint (mm, 0 over it) and the area's point there. */
function areaDistance(area: AxisArea, p: Prism): { distance: number; at: Vec2 } {
  const own: Vec2 = p.footprint.kind === 'circle' ? p.footprint.center : p.footprint.points[0]!
  if (area.filled && inside(own, area.rings)) return { distance: 0, at: own }
  let best = { distance: Infinity, at: own }
  for (const { points, closed } of area.rings)
    for (let i = 0; i < points.length; i++) {
      const b = points[i + 1] ?? (closed ? points[0]! : points[i]!)
      const d = segmentDistance(p.footprint, points[i]!, b)
      if (d.distance < best.distance) best = { distance: d.distance, at: d.at }
    }
  // an item across the outline is inside the area too, however far the axis stays from the outline
  const distance = best.distance === 0 ? 0 : best.distance - area.grow - CHORD_TOLERANCE
  return { distance: Math.max(0, distance), at: best.at }
}

/** The axis area of a plan operation in its setup's frame (the items'); undefined: anywhere. */
function setupArea(
  plan: LoadedPlan,
  op: PlanOperationDTO,
  setup: SetupDTO,
  base: OperationBase,
  cut: OperationCut,
  tool: Tool,
  port: Region2dPort | undefined,
): AxisArea | undefined {
  // a tilted setup's cuts are in its plane's frame, the items in the stock's
  if (setup.plane !== undefined) return undefined
  if (base.aid !== undefined) {
    const f = aidFootprint(base.aid)
    return { rings: [{ points: [f.a, f.b], closed: false }], filled: false, grow: f.r }
  }
  const D = tool.diameter.canonical
  const { length, width } = setupWorkholding(setup, plan).stock
  const s = cut.strategy
  const beyond = openReach(D / 2, 0) + D / 2 + (s.kind === 'facing' ? s.overshoot : 0)
  const whole: AxisArea = {
    rings: [{ points: rectangle(0, 0, length, width), closed: true }],
    filled: true,
    grow: beyond,
  }
  const geometry = planGeometry(plan, port)
  const areas = base.ops.map((o) => axisArea(geometry.get(o.id), cut, tool))
  if (areas.length === 0 || areas.some((a) => a === undefined)) return whole
  const wcs = setupWcs(setupDirection(setup), setupRotation(setup), {
    length: plan.stock.length.canonical,
    width: plan.stock.width.canonical,
    thickness: plan.stock.thickness.canonical,
  })
  const area: AxisArea = {
    rings: areas.flatMap((a) =>
      a!.rings.map((r) => ({
        closed: r.closed,
        points: wcs === undefined ? r.points : r.points.map((p) => toWcs(p, wcs)),
      })),
    ),
    filled: areas.every((a) => a!.filled),
    grow: Math.max(...areas.map((a) => a!.grow)),
  }
  // a pocket that reaches the stock edge, or the frame of a part on it, runs past that side
  const within = (p: Vec2) =>
    p[0] > ON_EDGE && p[0] < length - ON_EDGE && p[1] > ON_EDGE && p[1] < width - ON_EDGE
  const framed = plan.part.frame !== undefined || plan.parts !== undefined
  return s.kind === 'pocket' && (framed || !area.rings.every((r) => r.points.every(within)))
    ? { ...area, grow: openReach(D / 2, s.finishAllowance) }
    : area
}

/** The box round an area: where the rapids between its cuts may pass. */
function boxOf(area: AxisArea): AxisArea {
  const all = area.rings.flatMap((r) => r.points)
  const xs = all.map((p) => p[0])
  const ys = all.map((p) => p[1])
  return {
    rings: [
      {
        points: rectangle(minOf(xs), minOf(ys), maxOf(xs), maxOf(ys)),
        closed: true,
      },
    ],
    filled: true,
    grow: area.grow,
  }
}

/** How far below the stock top the deepest face the operations start from lies (mm). */
function depthOfFace(plan: LoadedPlan, base: OperationBase): number {
  const table = SurfaceTable.of(plan.part.operations, plan.stock, plan.part.planes)
  return Math.max(
    0,
    ...base.ops.map((o) => ('on' in o ? table.get(o.on).mapOr(0, (e) => -e.faceZ.toNumber()) : 0)),
  )
}

/**
 * The clamp term: for each item the nut or the body can pass over, what keeps that part above it
 * with the tip at the operation's deepest cut, and at the retract height between its cuts.
 */
function clampNeed(
  plan: LoadedPlan,
  op: PlanOperationDTO,
  setup: SetupDTO,
  base: OperationBase,
  cut: OperationCut,
  tool: Tool,
  depth: number,
  port: Region2dPort | undefined,
): OperationNeed | undefined {
  const h = setupWorkholding(setup, plan)
  const holder = resolveHolder(tool, plan.machine)
  if (h.prisms.length === 0 || holder.isNone()) return undefined
  const { nutDiameter, nutLength, bodyDiameter } = holder.unwrap()
  const area = setupArea(plan, op, setup, base, cut, tool, port)
  const retract =
    Quantity.fromDTO(setup.retractHeight).mapOr(0, (q) => q.canonical) - depthOfFace(plan, base)
  const runs = [
    { area, tip: -depth },
    { area: area === undefined || area.rings.length === 0 ? area : boxOf(area), tip: retract },
  ]
  const parts = [
    { part: 'nut' as const, radius: nutDiameter.canonical / 2, above: 0 },
    { part: 'body' as const, radius: bodyDiameter.canonical / 2, above: nutLength.canonical },
  ]
  let best: OperationNeed | undefined
  for (const r of runs)
    for (const p of h.prisms)
      for (const e of parts) {
        const needed = p.zMax - r.tip - e.above + Math.max(STICKOUT_CLEARANCE, h.margin)
        if (needed <= (best?.needed ?? 0) + 1e-9) continue
        const d =
          r.area === undefined
            ? { distance: 0, at: areaDistance({ rings: [], filled: false, grow: 0 }, p).at }
            : areaDistance(r.area, p)
        if (d.distance >= e.radius + h.margin) continue
        best = {
          needed,
          cause: {
            kind: 'workholding',
            planOperationId: op.id,
            setupId: setup.id,
            itemId: p.itemId,
            part: e.part,
            at: [d.at[0], d.at[1], r.tip],
          },
        }
      }
  return best
}

/**
 * SF7: the module term: what keeps the nozzle of the laser module beside the spindle 2 mm above
 * the uncut stock, its base and the items it can pass over, at the deepest cut and on the way at the
 * retract height. Undefined: no measured module on the machine, taken off in this setup, or the
 * tool does not go that far out: then a longer one clears nothing and only bends more.
 * Doc: docs/modes/module-clearance.md#in-the-recommended-stickout-sf7
 */
function moduleNeed(
  plan: LoadedPlan,
  op: PlanOperationDTO,
  setup: SetupDTO,
  base: OperationBase,
  cut: OperationCut,
  tool: Tool,
  depth: number,
  port: Region2dPort | undefined,
): OperationNeed | undefined {
  if (setup.moduleOff === true) return undefined
  const laser = plan.machine.andThen((m) => m.laser)
  if (laser.isNone()) return undefined
  const { offset, focusBelowNose, focusDistance } = laser.unwrap()
  if (offset.isNone() || focusBelowNose.isNone() || focusDistance.isNone()) return undefined
  // the nozzle is this much below a tip that is not out at all
  const below = focusBelowNose.unwrap().canonical - focusDistance.unwrap().canonical
  const { x, y } = offset.unwrap()
  const beside = (a: AxisArea | undefined): AxisArea | undefined =>
    a && {
      ...a,
      rings: a.rings.map((r) => ({
        closed: r.closed,
        points: r.points.map((p): Vec2 => [p[0] + x.canonical, p[1] + y.canonical]),
      })),
    }
  const h = setupWorkholding(setup, plan)
  const stock = { points: rectangle(0, 0, h.stock.length, h.stock.width), kind: 'polygon' as const }
  const under = [
    { footprint: stock, zMin: -h.stock.thickness, zMax: 0, itemId: undefined },
    ...h.prisms,
  ]
  const retract = Quantity.fromDTO(setup.retractHeight).mapOr(0, (q) => q.canonical)
  const area = setupArea(plan, op, setup, base, cut, tool, port)
  const runs = [
    { area: beside(area), tip: -depth },
    {
      area: beside(area === undefined || area.rings.length === 0 ? area : boxOf(area)),
      tip: retract - depthOfFace(plan, base),
    },
  ]
  // the base lies under the module everywhere
  let best = { needed: depth - h.stock.thickness, itemId: undefined as string | undefined }
  for (const r of runs)
    for (const p of under) {
      const needed = p.zMax - r.tip
      if (needed <= best.needed + 1e-9) continue
      const near =
        r.area === undefined ||
        areaDistance(r.area, { ...p, itemId: '' }).distance < MODULE_RADIUS + MODULE_MARGIN
      if (near) best = { needed, itemId: p.itemId }
    }
  const needed = best.needed + below + MODULE_MARGIN
  const { stickout } = recommendedStickout(needed, rangeOf(plan, tool), plan.units)
  if (stickout < needed - 1e-6) return undefined
  return {
    needed,
    cause: {
      kind: 'module',
      planOperationId: op.id,
      setupId: setup.id,
      ...(best.itemId === undefined ? {} : { itemId: best.itemId }),
    },
  }
}

// ── one tool's stickout ──────────────────────────────────────────────────────────────────────

const depths = portMemo<LoadedPlan, number>()

/** `tipDepth`, kept while only clamps move (DF1260): they are no part of it. */
function depthOf(...of: Parameters<typeof tipDepth>): number {
  const [plan, op, setup, , , tool, port] = of
  const view = withoutHolding(plan)
  const own = view.setups.flatMap((s) => s.operations).find((o) => o.id === op.id)
  // an operation with settings of its own, or another tool, is not the plan's
  if (view === plan || own === undefined || !plan.operations.includes(op)) return tipDepth(...of)
  if (tool !== plan.tools.get(op.tool ?? '')) return tipDepth(...of)
  return depths(
    view,
    port,
    () => {
      const base = operationBase(view, own)
      const cut = operationCut(view, own, base, Some(tool), port)
      const at = view.setups.find((s) => s.id === setup?.id)
      return tipDepth(view, own, at, base, cut, tool, port)
    },
    `${op.id}|${setup?.id ?? ''}`,
  )
}

/** What `op` needs with `tool` in `setup` (a tile copy machines `op` in its own setup). */
function needIn(
  plan: LoadedPlan,
  op: EvaluatedOperation,
  setup: SetupDTO | undefined,
  tool: Tool,
  port: Region2dPort | undefined,
): OperationNeed {
  const base = operationBase(plan, op)
  const cut = operationCut(plan, op, base, Some(tool), port)
  const depth = depthOf(plan, op, setup, base, cut, tool, port)
  const own: OperationNeed = {
    needed: depth + STICKOUT_CLEARANCE,
    cause: { kind: 'cut', planOperationId: op.id },
    cut: depth,
  }
  if (setup === undefined) return own
  const others = [
    clampNeed(plan, op, setup, base, cut, tool, depth, port),
    moduleNeed(plan, op, setup, base, cut, tool, depth, port),
  ]
  return others.reduce<OperationNeed>(
    (a, b) => (b === undefined || b.needed <= a.needed + 1e-9 ? a : { ...b, cut: depth }),
    own,
  )
}

/** `needIn` over the operation's own setup and those of its tile copies. */
function needOf(
  plan: LoadedPlan,
  op: EvaluatedOperation,
  tool: Tool,
  port: Region2dPort | undefined,
): OperationNeed {
  const setups = plan.setups.filter((s) =>
    s.operations.some((o) => o.id === op.id || o.tileOf === op.id),
  )
  if (setups.length === 0) return needIn(plan, op, undefined, tool, port)
  const needs = setups.map((s) => needIn(plan, op, s, tool, port))
  return {
    ...needs.reduce((a, b) => (b.needed > a.needed + 1e-9 ? b : a)),
    cut: Math.max(...needs.map((n) => n.cut ?? 0)),
  }
}

const machined = new WeakMap<LoadedPlan, LoadedPlan>()

/**
 * The plan as it is machined, from the stored one or any view of it: a roughing or decorative
 * pass's tool has operations only there, and every caller must get the same numbers.
 */
export function machinedPlan(plan: LoadedPlan): LoadedPlan {
  const from = wholePlan(plan)
  const known = machined.get(from)
  if (known !== undefined) return known
  // a fresh object: the machining view is memoized per plan object, and a command may have edited
  // the passes of its draft
  const own = { ...from.dto }
  const view = machiningDTO(own)
  const out = view === own ? from : loadPlanDTO(view, from.units, 'planStickouts').unwrapOr(from)
  machined.set(from, out)
  return out
}

interface PlanNeeds {
  readonly byOperation: ReadonlyMap<string, OperationNeed>
  readonly byTool: ReadonlyMap<string, PlanStickout>
}

const setOf = (op: {
  readonly stickout?: PlanOperationDTO['stickout'] | undefined
}): number | undefined =>
  op.stickout === undefined
    ? undefined
    : Quantity.fromDTO(op.stickout).mapOr<number | undefined>(undefined, (q) => q.canonical)

/** The stickout set for tool copy `toolId` (mm). */
const setFor = (plan: LoadedPlan, toolId: string): number | undefined =>
  setOf({ stickout: setStickoutOf(plan.dto, toolId) })

/** How far out `tool` goes in the plan's holder. */
function rangeOf(plan: LoadedPlan, tool: Tool): StickoutRange {
  const depth = resolveHolder(tool, plan.machine).andThen((h) =>
    h.colletDepth.map((q) => q.canonical),
  )
  return stickoutRange(toolLengthsOf(tool), depth)
}

/** A tool's stickout from what its operations need and the one set for it. */
function resolved(
  plan: LoadedPlan,
  tool: Tool,
  needs: readonly OperationNeed[],
  set: number | undefined,
): PlanStickout {
  const need = needs.reduce(
    (a, b) => (b.needed > a.needed + 1e-9 ? b : a),
    needs[0] ?? { needed: 0, cause: { kind: 'cut', planOperationId: '' } },
  )
  const range = rangeOf(plan, tool)
  const { stickout: recommended, limit } = recommendedStickout(need.needed, range, plan.units)
  return {
    stickout: set ?? recommended,
    source: set === undefined ? 'recommended' : 'set',
    recommended,
    limit,
    need,
    range,
    reach: set ?? range.max,
  }
}

const memo = portMemo<LoadedPlan, PlanNeeds>()

function planNeeds(plan: LoadedPlan, port: Region2dPort | undefined): PlanNeeds {
  const view = machinedPlan(plan)
  return memo(view, port, () => {
    const byOperation = new Map<string, OperationNeed>()
    const ofTool = new Map<string, OperationNeed[]>()
    for (const op of view.operations) {
      const tool = op.tool === undefined ? undefined : view.tools.get(op.tool)
      if (tool === undefined || isLaserMark(op)) continue
      const need = needOf(view, op, tool, port)
      byOperation.set(op.id, need)
      ofTool.set(op.tool!, [...(ofTool.get(op.tool!) ?? []), need])
    }
    const byTool = new Map<string, PlanStickout>()
    for (const [id, needs] of ofTool)
      byTool.set(id, resolved(view, view.tools.get(id)!, needs, setFor(view, id)))
    return { byOperation, byTool }
  })
}

/** The stickout of tool copy `toolId`; a tool no operation uses counts as needing nothing. */
export function toolStickout(
  plan: LoadedPlan,
  toolId: string,
  port: Region2dPort | undefined,
): Option<PlanStickout> {
  const known = planNeeds(plan, port).byTool.get(toolId)
  if (known !== undefined) return Some(known)
  return Option.nonNull(plan.tools.get(toolId)).map((tool) =>
    resolved(plan, tool, [], setFor(wholePlan(plan), toolId)),
  )
}

/** What each plan operation needs (mm, not rounded), by id; laser marks and toolless ones absent. */
export const operationNeeds = (
  plan: LoadedPlan,
  port: Region2dPort | undefined,
): ReadonlyMap<string, OperationNeed> => planNeeds(plan, port).byOperation

/**
 * DF1344: how much deeper than its deepest cut `op` may go with the stickout it runs with (mm, ≥ 0,
 * rounded down): the nut stays `HOLDER_STOCK_MARGIN` over the stock. Workholding is not in it: the
 * toolpath keeps the holder off it place by place (`KeepOut`).
 */
export function stickoutSpare(
  plan: LoadedPlan,
  op: PlanOperationDTO,
  port: Region2dPort | undefined,
): number {
  const cut = operationNeeds(plan, port).get(op.id)?.cut
  if (op.tool === undefined || cut === undefined) return 0
  return toolStickout(plan, op.tool, port).mapOr(0, (s) =>
    Math.max(0, Math.floor((s.stickout - cut - HOLDER_STOCK_MARGIN) * 100) / 100),
  )
}

/**
 * The stickout `op` runs with: its tool's in the plan. With a `candidate` tool (`plan.tool.suggest`)
 * what that tool would be set to for this operation alone. An `op` edited since the plan was loaded
 * counts with its own set stickout.
 */
export function operationStickout(
  plan: LoadedPlan,
  op: EvaluatedOperation,
  tool: Tool,
  port: Region2dPort | undefined,
  candidate = false,
): PlanStickout {
  const alone = () => resolved(plan, tool, [needOf(plan, op, tool, port)], setOf(op))
  if (candidate || op.tool === undefined) return alone()
  const planned = planNeeds(plan, port).byTool.get(op.tool)
  if (planned === undefined) return alone()
  const stored = machinedPlan(plan).operations.find((o) => o.id === op.id)
  if (stored !== undefined && stored.tool === op.tool && setOf(stored) === setOf(op)) return planned
  const needs =
    stored !== undefined && stored.tool === op.tool
      ? [planned.need]
      : [planned.need, needOf(plan, op, tool, port)]
  return resolved(plan, tool, needs, setOf(op))
}
