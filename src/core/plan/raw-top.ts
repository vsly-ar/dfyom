/**
 * `plan.rawTop`: what the raw top or bottom of an uneven stock does to a setup's cuts. Z0 is set at
 * one spot of it, and it may stand the stock's flatness higher or lower elsewhere. Only a stock
 * that says it is uneven gives a finding, and only where the raw face is still there.
 * Doc: docs/modes/z-reference.md#findings-on-a-raw-uneven-top-df1235-df1236
 *
 * Pure and headless; mm.
 */
import { regionArea, type Region } from '../geometry/2d/model'
import type { Region2dPort } from '../geometry/2d/port'
import { flatDepth, lineDeepest, type Operation } from '../design/operation'
import type { RawOff } from '../library/stock'
import { Quantity } from '../quantity/quantity'
import { holdLevels, levels } from '../toolpath/common'
import { linePassCount } from '../toolpath/line'
import { depthAllowed, TRAVEL_MARGIN } from '../toolpath/material-check'
import type { PlanWarning } from './checks'
import { cutTest } from './cut'
import { evaluateOperation, type OperationEvaluation } from './evaluate'
import type { LoadedPlan } from './plan'
import type { PlanOperationDTO, SetupDTO } from './plan.dto'
import type { ResolvedFeeds } from './feeds'
import { materialBelow } from './strategy'
import { setupWorkholding } from './workholding/setup'
import { setupFaces, unevenFace, type SetupFaces } from './z-reference'

const EPS = 1e-6
/** Less of the raw face than this is not counted as standing or cut (mm²). */
const RAW_AREA = 1

/** The raw face's area before step `k` of a setup. */
const rawArea = (faces: SetupFaces, k: number): number =>
  (faces.surfaces[k] ?? [])
    .filter((s) => s.owner === undefined)
    .reduce((sum, s) => sum + regionArea(s.patch), 0)

/** Whether step `k` cuts into the raw face: it takes some of it, or is a Line that starts on it. */
function cutsRaw(plan: LoadedPlan, faces: SetupFaces, op: PlanOperationDTO, k: number): boolean {
  const before = rawArea(faces, k)
  if (before < RAW_AREA) return false
  if (before - rawArea(faces, k + 1) > RAW_AREA) return true
  // a groove leaves the flat patches as they are (`flat-patch.ts`)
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
      (sum, s) => sum + port.intersect(floor, s.patch).mapOr(0, (r) => regionArea(r)),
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
      if (!shallow || overlap(left.patch) <= RAW_AREA) return []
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
 * (DF1237), a sloped floor, or one that starts on another surface.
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
        ]
  })
}
