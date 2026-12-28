/**
 * `plan.rawTop`: what the raw top or bottom of an uneven stock does to a setup's cuts. Z0 is set at
 * one spot of it, and it may stand the stock's flatness higher or lower elsewhere. Only a stock
 * that says it is uneven gives a finding, and only where the raw face is still there.
 * Doc: docs/modes/z-reference.md#findings-on-a-raw-uneven-top-df1235-df1236
 *
 * Pure and headless; mm.
 */
import { regionArea, type Region } from '../geometry/2d/model'
import { grooveWidth } from '../geometry/line'
import type { Region2dPort } from '../geometry/2d/port'
import { standing } from '../geometry/flat-patch'
import { flatDepth, lineDeepest, type Operation } from '../design/operation'
import type { RawOff } from '../library/stock'
import { Quantity } from '../quantity/quantity'
import { holdLevels, levels } from '../toolpath/common'
import { cutterOf, linePassCount } from '../toolpath/line'
import type { ToolpathTool } from '../toolpath/model'
import { toolpathTool } from '../toolpath/inputs'
import { depthAllowed, TRAVEL_MARGIN } from '../toolpath/material-check'
import type { PlanWarning } from './checks'
import { cutTest } from './cut'
import { evaluateOperation, type OperationEvaluation } from './evaluate'
import { laserMarks, laserMarksOf } from './laser-marks'
import type { LoadedPlan } from './plan'
import type { PlanOperationDTO, SetupDTO } from './plan.dto'
import type { ResolvedFeeds } from './feeds'
import { materialBelow } from './strategy'
import { setupWorkholding } from './workholding/setup'
import { setupFaces, unevenFace, type SetupFaces } from './z-reference'

const EPS = 1e-6
/** Less of the raw face than this is not counted as standing or cut (mm²). */
const RAW_AREA = 1
/** The same for one hole: a drill of 0.3 mm takes 0.07 mm². */
const HOLE_AREA = 0.05

/** The raw face's area before step `k` of a setup. */
const rawArea = (faces: SetupFaces, k: number): number =>
  (faces.surfaces[k] ?? [])
    .filter((s) => s.owner === undefined)
    .reduce((sum, s) => sum + regionArea(standing(s)), 0)

/** Whether step `k` cuts into the raw face: it takes some of it, or is a Line that starts on it. */
function cutsRaw(
  plan: LoadedPlan,
  faces: SetupFaces,
  op: PlanOperationDTO,
  k: number,
  least = RAW_AREA,
): boolean {
  const before = rawArea(faces, k)
  if (before < RAW_AREA) return false
  if (before - rawArea(faces, k + 1) > least) return true
  // a groove leaves the face standing (`standing`, flat-patch.ts)
  return op.designOperationIds.some((id) => {
    const d = plan.part.operations.find((o) => o.id === id)
    return d?.kind === 'line' && /^stock\./.test(d.on)
  })
}

const flatness = (raw: RawOff): Record<string, number> => ({
  flatness: raw.off,
  ...(raw.over === undefined ? {} : { over: 1 }),
})

const offText = (raw: RawOff) => `${raw.over === undefined ? '' : 'more than '}${raw.off} mm`

/**
 * DF1236 `heightLow` (warning): the setup's retract height (and its clearance height, which is
 * above it) is below the flatness + `TRAVEL_MARGIN`, while an operation of its program cuts the
 * raw face. The heights are the user's: nothing raises them by itself.
 */
function heightFindings(
  plan: LoadedPlan,
  setup: SetupDTO,
  raw: RawOff,
  port: Region2dPort,
): PlanWarning[] {
  // a tile copy has its first tile's heights
  if ((setup.tile?.index ?? 0) > 0) return []
  const retract = Quantity.fromDTO(setup.retractHeight).mapOr(0, (q) => q.canonical)
  const { clearance } = setupWorkholding(setup, plan)
  const needed = raw.off + TRAVEL_MARGIN
  if (Math.min(retract, clearance) >= needed - EPS) return []
  const faces = setupFaces(plan, setup.id, port)
  if (faces === undefined) return []
  const isCut = cutTest(plan.dto.design.part)
  if (!faces.operations.some((op, k) => !isCut(op) && cutsRaw(plan, faces, op, k))) return []
  const low = clearance < needed - EPS
  return [
    {
      code: 'plan.rawTop',
      severity: 'warning',
      message:
        `the retract height of ${setup.name} (${num(retract)} mm)` +
        `${low ? ` and its clearance height (${num(clearance)} mm)` : ''} may be too low: the raw ` +
        `top may stand ${offText(raw)} higher than where Z0 is set, and travel keeps ` +
        `${TRAVEL_MARGIN} mm above it: use at least ${num(needed)} mm`,
      field: 'setup.retractHeight',
      rule: 'heightLow',
      params: {
        setupId: setup.id,
        retractHeight: retract,
        clearanceHeight: clearance,
        needed,
        margin: TRAVEL_MARGIN,
        ...flatness(raw),
      },
    },
  ]
}

const stepdownOf = (f: ResolvedFeeds): number | undefined =>
  f.fields.stepdown.mapOr<number | undefined>(undefined, (v) => v.value)

/**
 * DF1235 `facingShallow` (warning): a flat facing's floor is less deep than the flatness, so low
 * spots of the raw face may stay.
 */
function facingFindings(
  plan: LoadedPlan,
  setup: SetupDTO,
  raw: RawOff,
  port: Region2dPort,
): PlanWarning[] {
  // a tile copy cuts as its first tile does
  if ((setup.tile?.index ?? 0) > 0) return []
  const faces = setupFaces(plan, setup.id, port)
  if (faces === undefined) return []
  const isCut = cutTest(plan.dto.design.part)
  const rawAtStart = (faces.surfaces[0] ?? []).filter((s) => s.owner === undefined)
  const overlap = (floor: Region) =>
    rawAtStart.reduce(
      (sum, s) => sum + port.intersect(floor, standing(s)).mapOr(0, (r) => regionArea(r)),
      0,
    )
  return faces.operations.flatMap((op, k): PlanWarning[] => {
    if (isCut(op) || faces.operations.indexOf(op) < k) return []
    return op.designOperationIds.flatMap((id): PlanWarning[] => {
      const d = plan.part.operations.find((o) => o.id === id)
      // a sloped facing is meant to run out (sloped-floor.md)
      if (d?.kind !== 'facing' || d.slope !== undefined) return []
      // what is still its floor when the setup ends: a deeper cut over it takes the raw spots too
      const left = faces.surfaces.at(-1)?.find((s) => s.owner === id)
      if (left === undefined) return []
      const depth = -left.level
      const shallow = raw.over === undefined ? depth < raw.off - EPS : depth <= raw.off + EPS
      if (!shallow || overlap(standing(left)) <= RAW_AREA) return []
      return [
        {
          code: 'plan.rawTop',
          severity: 'warning',
          planOperationId: op.id,
          message:
            `${id} is ${num(depth)} mm deep, and the raw top may be ${offText(raw)} lower in ` +
            `places than where Z0 is set: raw spots may stay`,
          rule: 'facingShallow',
          params: { setupId: setup.id, operation: id, depth, ...flatness(raw) },
        },
      ]
    })
  })
}

/**
 * How deep (mm below the raw top) the program's first level of `d` goes, as its generator splits
 * the depth; undefined for a cut that is not judged: a chamfer (its load is the edge's), a hole
 * (`sizeFindings`), a sloped floor, or one that starts on another surface.
 */
function firstLevel(
  plan: LoadedPlan,
  d: Operation,
  { strategy, tool }: OperationEvaluation,
  stepdown: number,
): number | undefined {
  const first = (total: number) => (total > EPS ? -levels(0, -total, stepdown)[0]! : undefined)
  if (d.kind === 'facing') {
    if (strategy.kind !== 'facing' || d.slope !== undefined) return undefined
    // the clearing stops the floor pass's allowance short (`flatFacing`)
    const total = d.depth.canonical
    return first(total - (strategy.floorAllowance ?? 0)) ?? total
  }
  if ((d.kind !== 'pocket' && d.kind !== 'profile' && d.kind !== 'line') || !/^stock\./.test(d.on))
    return undefined
  const below = () => materialBelow(d.on, plan.part.operations, plan.stock, plan.part.planes)
  if (d.kind === 'line') {
    if (strategy.kind !== 'line') return undefined
    const total = lineDeepest(d.depth, below() + (strategy.breakthrough ?? 0))
    // equal passes (`cutLine`)
    return total > EPS ? total / linePassCount(total, stepdown) : undefined
  }
  if (d.kind === 'pocket') {
    if (strategy.kind !== 'pocket' || d.slope !== undefined) return undefined
    const total = d.through === true ? below() + (strategy.breakthrough ?? 0) : flatDepth(d)
    return first(total - (strategy.floorAllowance ?? 0)) ?? first(total)
  }
  if (strategy.kind !== 'profile') return undefined
  return d.depth.mapOrElse(
    () => {
      const under = below()
      const bottom = -under - strategy.breakthrough
      // DF1213: the walls finished over a floor that holds the part (`holdLevels`)
      const finishing =
        d.side !== 'on' &&
        strategy.finishAllowance > EPS &&
        tool.mapOr(false, (t) => d.slotWidth.canonical > t.diameter.canonical + EPS)
      const hold = finishing ? holdLevels(0, bottom, stepdown, -under, undefined) : undefined
      return hold?.rough[0] === undefined ? first(-bottom) : -hold.rough[0]
    },
    (depth) => first(depth.canonical),
  )
}

/**
 * `firstPassDeep` (DF1235, DF1332; warning): where the raw face stands higher, the first level of
 * a cut that starts on it may cut deeper than the feeds are for (`depthAllowed` of the stepdown),
 * however deep it goes in all. One per setup, on the operation that is over by most; `more` counts
 * the others.
 */
function firstPassFinding(
  plan: LoadedPlan,
  setup: SetupDTO,
  raw: RawOff,
  port: Region2dPort,
): PlanWarning[] {
  // a tile copy cuts as its first tile does
  if ((setup.tile?.index ?? 0) > 0) return []
  const faces = setupFaces(plan, setup.id, port)
  if (faces === undefined) return []
  const isCut = cutTest(plan.dto.design.part)
  const deep = faces.operations.flatMap((op, k) => {
    if (isCut(op) || faces.operations.indexOf(op) < k || !cutsRaw(plan, faces, op, k)) return []
    // the faces may be those of an equal plan (unheld.ts): the plan's own operation is kept
    const own = setup.operations.find((o) => o.id === op.id) ?? op
    const evaluation = evaluateOperation(plan, own, undefined, undefined, undefined, port)
    const { feeds, resetFeeds } = evaluation
    const stepdown = feeds.mapOr(undefined, stepdownOf)
    if (stepdown === undefined) return []
    // a stepdown entered below the automatic one leaves room (DF1143's feeds without the entry)
    const rated = resetFeeds === undefined ? undefined : stepdownOf(resetFeeds.feeds)
    const allowed = Math.max(stepdown, rated ?? 0)
    const worst = op.designOperationIds
      .flatMap((id) => {
        const d = plan.part.operations.find((o) => o.id === id)
        const first = d === undefined ? undefined : firstLevel(plan, d, evaluation, stepdown)
        return first === undefined ? [] : [{ op, id, first, reach: first + raw.off, allowed }]
      })
      .reduce<Deep | undefined>(
        (a, b) => (a !== undefined && a.reach >= b.reach ? a : b),
        undefined,
      )
    return worst !== undefined && worst.reach > depthAllowed(allowed) + EPS ? [worst] : []
  })
  const over = (d: Deep) => d.reach - depthAllowed(d.allowed)
  const worst = deep.reduce<Deep | undefined>(
    (a, b) => (a !== undefined && over(a) >= over(b) - EPS ? a : b),
    undefined,
  )
  if (worst === undefined) return []
  const { op, id, first, reach, allowed } = worst
  const more = deep.length - 1
  return [
    {
      code: 'plan.rawTop',
      severity: 'warning',
      planOperationId: op.id,
      message:
        `the first pass of ${id} is ${num(first)} mm deep, and the raw top may stand ` +
        `${offText(raw)} higher in places than where Z0 is set: it may cut ` +
        `${raw.over === undefined ? '' : 'more than '}${num(reach)} mm there, and the feeds ` +
        `are for ${num(allowed)} mm` +
        (more === 0 ? '' : `; ${more} more operation${more === 1 ? '' : 's'} of the setup too`),
      field: 'stepdown',
      rule: 'firstPassDeep',
      params: {
        setupId: setup.id,
        operation: id,
        first,
        reach,
        allowed,
        ...(more === 0 ? {} : { more }),
        ...flatness(raw),
      },
    },
  ]
}

interface Deep {
  readonly op: PlanOperationDTO
  readonly id: string
  readonly first: number
  readonly reach: number
  readonly allowed: number
}

/**
 * DF1237: what is measured from the surface comes out by the flatness off where the raw top stands
 * higher or lower, though every move is where the plan has it:
 * - `grooveUneven` (warning): the width of an engraved Line cut with a pointed or round tool;
 * - `holeUneven` (warning): a blind hole's depth, or a spot's width.
 * One of each per setup, on the operation that is off by most; `more` counts the others.
 */
function sizeFindings(
  plan: LoadedPlan,
  setup: SetupDTO,
  raw: RawOff,
  port: Region2dPort,
): PlanWarning[] {
  // a tile copy cuts as its first tile does
  if ((setup.tile?.index ?? 0) > 0) return []
  const faces = setupFaces(plan, setup.id, port)
  if (faces === undefined) return []
  const isCut = cutTest(plan.dto.design.part)
  const off: SizeOff[] = faces.operations.flatMap((op, k): SizeOff[] => {
    if (isCut(op) || faces.operations.indexOf(op) < k) return []
    const cut = op.designOperationIds.flatMap((id): SizeOff[] => {
      const d = plan.part.operations.find((o) => o.id === id)
      if ((d?.kind !== 'line' && d?.kind !== 'drilling') || !/^stock\./.test(d.on)) return []
      const own = setup.operations.find((o) => o.id === op.id) ?? op
      const tool = evaluateOperation(plan, own, undefined, undefined, undefined, port).tool
      const size = tool.mapOr<Size | undefined>(undefined, (t) =>
        sizeOnRaw(d, toolpathTool(t, ''), raw.off),
      )
      return size === undefined ? [] : [{ ...size, op, id }]
    })
    return cut.length > 0 && cutsRaw(plan, faces, op, k, HOLE_AREA) ? [worstOf(cut)!] : []
  })
  return (['grooveUneven', 'holeUneven'] as const).flatMap((rule): PlanWarning[] => {
    const of = off.filter((o) => o.rule === rule)
    const worst = worstOf(of)
    if (worst === undefined) return []
    const { op, id, size, least, most } = worst
    const what = worst.of === 'width' ? 'wide' : 'deep'
    const more = of.length - 1
    return [
      {
        code: 'plan.rawTop',
        severity: 'warning',
        planOperationId: op.id,
        message:
          `${id} is ${num(size)} mm ${what} where Z0 is set, and the raw top may be ` +
          `${offText(raw)} higher or lower elsewhere: it may come out ` +
          `${least <= EPS ? 'not cut at all' : `${num(least)} mm`} to ${num(most)} mm ${what} ` +
          `there; face the top first, or follow a surface map in Run` +
          (more === 0 ? '' : `; ${more} more operation${more === 1 ? '' : 's'} of the setup too`),
        rule,
        params: {
          setupId: setup.id,
          operation: id,
          [worst.of]: size,
          least,
          most,
          ...(more === 0 ? {} : { more }),
          ...flatness(raw),
        },
      },
    ]
  })
}

/** A size measured from the surface, and what it is on a top `off` lower and higher (mm). */
interface Size {
  readonly rule: 'grooveUneven' | 'holeUneven'
  readonly of: 'width' | 'depth'
  readonly size: number
  readonly least: number
  readonly most: number
}
interface SizeOff extends Size {
  readonly op: PlanOperationDTO
  readonly id: string
}

const worstOf = (all: readonly SizeOff[]): SizeOff | undefined =>
  all.reduce<SizeOff | undefined>(
    (a, b) => (a !== undefined && relative(a) >= relative(b) - EPS ? a : b),
    undefined,
  )
const relative = (s: Size) => (s.most - s.least) / s.size

/** Undefined: nothing of `d` is measured from the surface, or the tool does not change it. */
function sizeOnRaw(
  d: Extract<Operation, { kind: 'line' | 'drilling' }>,
  tool: ToolpathTool,
  off: number,
): Size | undefined {
  if (d.kind === 'line') {
    const cutter = cutterOf(tool)
    // a flat end mill's groove has one width at every depth
    if (cutter === undefined || cutter.kind === 'flat' || d.depth.kind === 'through')
      return undefined
    const depth = lineDeepest(d.depth, 0)
    const wide = (h: number) => (h <= EPS ? 0 : grooveWidth(cutter, h))
    const [size, least, most] = [wide(depth), wide(depth - off), wide(depth + off)]
    return most - least > EPS ? { rule: 'grooveUneven', of: 'width', size, least, most } : undefined
  }
  if (d.bottom === 'spot') {
    if (tool.angle === undefined) return undefined
    const size = d.diameter.canonical
    const more = 2 * off * Math.tan((tool.angle * Math.PI) / 360)
    const least = Math.max(0, size - more)
    return { rule: 'holeUneven', of: 'width', size, least, most: size + more }
  }
  return d.depth.mapOr<Size | undefined>(undefined, ({ canonical: size }) => ({
    rule: 'holeUneven',
    of: 'depth',
    size,
    least: Math.max(0, size - off),
    most: size + off,
  }))
}

/**
 * `laserUneven` (DF1237; info): the laser draws on the raw top, which leaves the focus by the
 * flatness. A note: how much a module takes is not known, and no metal is cut. The surface map does
 * not move the laser (`applyHeightMap`), so only a facing helps.
 */
function laserFinding(
  plan: LoadedPlan,
  setup: SetupDTO,
  raw: RawOff,
  port: Region2dPort,
): PlanWarning[] {
  if ((setup.tile?.index ?? 0) > 0) return []
  const all = laserMarks(plan, port)
  const onRaw = laserMarksOf(setup).filter((op) => {
    // a witness mark only has to be seen
    const m = op.laser === undefined ? undefined : all.get(op.id)
    return m !== undefined && m.strokes.length > 0 && Math.abs(m.surfaceZ) <= EPS
  })
  const [op] = onRaw
  if (op === undefined) return []
  const more = onRaw.length - 1
  return [
    {
      code: 'plan.rawTop',
      severity: 'info',
      planOperationId: op.laser?.of ?? op.id,
      message:
        `the laser draws on the raw top, which may be ${offText(raw)} higher or lower in places ` +
        `than where Z0 is set: out of focus there; face the top first` +
        (more === 0 ? '' : `; ${more} more operation${more === 1 ? '' : 's'} of the setup too`),
      rule: 'laserUneven',
      params: { setupId: setup.id, ...(more === 0 ? {} : { more }), ...flatness(raw) },
    },
  ]
}

const num = (v: number) => String(Math.round(v * 1000) / 1000)

/** The `plan.rawTop` findings of the plan; none without geometry or on a stock not said uneven. */
export function rawTopFindings(plan: LoadedPlan, port?: Region2dPort): PlanWarning[] {
  if (port === undefined) return []
  return plan.setups.flatMap((setup) => {
    const raw = unevenFace(plan, setup)
    return raw === undefined
      ? []
      : [
          ...heightFindings(plan, setup, raw, port),
          ...facingFindings(plan, setup, raw, port),
          ...firstPassFinding(plan, setup, raw, port),
          ...sizeFindings(plan, setup, raw, port),
          ...laserFinding(plan, setup, raw, port),
        ]
  })
}
