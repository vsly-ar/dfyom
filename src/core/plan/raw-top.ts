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
import type { RawOff } from '../library/stock'
import { Quantity } from '../quantity/quantity'
import { levels } from '../toolpath/common'
import { depthAllowed, TRAVEL_MARGIN } from '../toolpath/material-check'
import type { PlanWarning } from './checks'
import { cutTest } from './cut'
import { evaluateOperation } from './evaluate'
import type { LoadedPlan } from './plan'
import type { PlanOperationDTO, SetupDTO } from './plan.dto'
import type { ResolvedFeeds } from './feeds'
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
 * DF1235, both warnings on a flat facing's operation:
 * - `facingShallow`: its floor is less deep than the flatness, so low spots of the raw face may stay;
 * - `firstPassDeep`: where the raw face stands higher its first level may cut deeper than the
 *   feeds are for (`depthAllowed` of the stepdown), however deep the facing goes in all.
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
      const out: PlanWarning[] = []
      const base = { code: 'plan.rawTop', severity: 'warning', planOperationId: op.id } as const
      // what is still its floor when the setup ends: a deeper cut over it takes the raw spots too
      const left = faces.surfaces.at(-1)?.find((s) => s.owner === id)
      if (left !== undefined) {
        const depth = -left.level
        const shallow = raw.over === undefined ? depth < raw.off - EPS : depth <= raw.off + EPS
        if (shallow && overlap(left.patch) > RAW_AREA)
          out.push({
            ...base,
            message:
              `${id} is ${num(depth)} mm deep, and the raw top may be ${offText(raw)} lower in ` +
              `places than where Z0 is set: raw spots may stay`,
            rule: 'facingShallow',
            params: { setupId: setup.id, operation: id, depth, ...flatness(raw) },
          })
      }
      if (!cutsRaw(plan, faces, op, k)) return out
      const { strategy, feeds, resetFeeds } = evaluateOperation(
        plan,
        op,
        undefined,
        undefined,
        undefined,
        port,
      )
      const stepdown = feeds.mapOr(undefined, stepdownOf)
      if (stepdown === undefined || strategy.kind !== 'facing') return out
      // the clearing stops the floor pass's allowance short (`flatFacing`)
      const total = d.depth.canonical
      const cleared = total - (strategy.floorAllowance ?? 0)
      const first = cleared > EPS ? -levels(0, -cleared, stepdown)[0]! : total
      const reach = first + raw.off
      // a stepdown entered below the automatic one leaves room (DF1143's feeds without the entry)
      const rated = resetFeeds === undefined ? undefined : stepdownOf(resetFeeds.feeds)
      const allowed = Math.max(stepdown, rated ?? 0)
      if (reach > depthAllowed(allowed) + EPS)
        out.push({
          ...base,
          message:
            `the first pass of ${id} is ${num(first)} mm deep, and the raw top may stand ` +
            `${offText(raw)} higher in places than where Z0 is set: it may cut ` +
            `${raw.over === undefined ? '' : 'more than '}${num(reach)} mm there, and the feeds ` +
            `are for ${num(allowed)} mm`,
          field: 'stepdown',
          rule: 'firstPassDeep',
          params: { setupId: setup.id, operation: id, first, reach, allowed, ...flatness(raw) },
        })
      return out
    })
  })
}

const num = (v: number) => String(Math.round(v * 1000) / 1000)

/** The `plan.rawTop` findings of the plan; none without geometry or on a stock not said uneven. */
export function rawTopFindings(plan: LoadedPlan, port?: Region2dPort): PlanWarning[] {
  if (port === undefined) return []
  return plan.setups.flatMap((setup) => {
    const raw = unevenFace(plan, setup)
    return raw === undefined
      ? []
      : [...heightFindings(plan, setup, raw, port), ...facingFindings(plan, setup, raw, port)]
  })
}
