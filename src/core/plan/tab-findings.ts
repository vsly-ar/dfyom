/**
 * `plan.tabsMerge` (DF811, warning): between two neighbouring tabs of a through profile the plan's
 * own tool does not reach full depth, so the part is not cut free there. Design says the same for
 * the operation's tool (`dfm.tabsMerge`); here it is the tool the plan cuts with.
 * Doc: docs/modes/design.md#tabs-that-merge-df811
 */
import { withToolSlot } from '../geometry/line-profile'
import type { Region2dPort } from '../geometry/2d/port'
import { SKIN_BY_HAND_MAX } from '../geometry/dfm'
import { localStock } from '../geometry/face'
import { EPSILON, skinHeight } from '../geometry/model'
import { planeLocal } from '../geometry/plane'
import { slotCovers, tabGaps } from '../geometry/tab-gaps'
import type { UnitSystem } from '../project/document'
import { toolpathTool } from '../toolpath/inputs'
import type { PlanWarning } from './checks'
import { evaluateOperation } from './evaluate'
import { partGeometry } from './part-geometry'
import type { LoadedPlan } from './plan'
import { planSkinsGone, planTabLifts, planTabsGone } from './through'
import { holdsOnSurface } from './workholding/items'

/**
 * `plan.skinGone` (DF964, warning): another setup leaves no more than the skin at a skinned
 * profile's slot, so nothing of it holds the part there.
 * Doc: docs/modes/onion-skin.md#checks-and-findings
 */
export function skinGoneFindings(plan: LoadedPlan, port?: Region2dPort): PlanWarning[] {
  const gone = planSkinsGone(plan, port)
  if (gone.size === 0) return []
  return plan.operations.flatMap((op) =>
    op.designOperationIds.flatMap((id): PlanWarning[] => {
      const left = gone.get(id)
      const d = plan.part.operations.find((o) => o.id === id)
      if (left === undefined || d?.kind !== 'profile' || d.skin === undefined) return []
      const thickness = d.skin.thickness.canonical
      const mm = (v: number) => `${Math.round(v * 1000) / 1000} mm`
      return [
        {
          code: 'plan.skinGone',
          severity: 'warning',
          planOperationId: op.id,
          rule: 'skinGone',
          message:
            `${id}: another setup leaves ${left === 0 ? 'nothing' : `only ${mm(left)}`} at the slot, ` +
            `no room for the ${mm(thickness)} skin: the part comes loose there`,
          params: { operation: id, left, thickness },
        },
      ]
    }),
  )
}

/**
 * `plan.skinThick` (DF1214, warning): a skin measured from a deep cut of another setup is far
 * thicker than set wherever the bottom is lower, so the slot is hardly cut. Above what a hand can
 * free (`SKIN_BY_HAND_MAX`), with a skin pass or without.
 * Doc: docs/modes/onion-skin.md#checks-and-findings
 */
export function skinThickFindings(
  plan: LoadedPlan,
  units: UnitSystem,
  port?: Region2dPort,
): PlanWarning[] {
  const lifts = planTabLifts(plan, port)
  if (lifts.size === 0) return []
  const most = SKIN_BY_HAND_MAX[units === 'inch' ? 'inch' : 'metric']
  const mm = (v: number) => `${Math.round(v * 1000) / 1000} mm`
  return plan.operations.flatMap((op) =>
    op.designOperationIds.flatMap((id): PlanWarning[] => {
      const lift = lifts.get(id)?.lift ?? 0
      const d = plan.part.operations.find((o) => o.id === id)
      if (d?.kind !== 'profile' || d.skin === undefined) return []
      const thickness = d.skin.thickness.canonical
      const height = skinHeight({ thickness, lift })
      if (lift <= EPSILON || height <= most + EPSILON) return []
      return [
        {
          code: 'plan.skinThick',
          severity: 'warning',
          planOperationId: op.id,
          rule: 'skinThick',
          message:
            `${id}: the skin is up to ${mm(height)} thick, not ${mm(thickness)}: another setup cuts ` +
            `the bottom ${mm(lift)} up at the slot, and the skin has one height: hold it with tabs`,
          params: { operation: id, height, thickness, lift },
        },
      ]
    }),
  )
}

/**
 * `plan.tabsGone` (DF971, warning): another setup leaves no more than the tabs' thickness at a tab, or
 * a cut from the profile's own side reaches down into it (DF1640), so it is thinner than set or cut
 * off. Not when the setup that lets it go holds the pieces on a
 * surface (tape, vacuum, glue), as `plan.cutoutBeforeSetup`.
 * Doc: docs/modes/plan-v0.2.md#material-removed-by-earlier-setups
 */
export function tabsGoneFindings(plan: LoadedPlan, port?: Region2dPort): PlanWarning[] {
  const gone = planTabsGone(plan, port)
  if (gone.size === 0) return []
  const mm = (v: number) => `${Math.round(v * 1000) / 1000} mm`
  return plan.operations.flatMap((op) =>
    op.designOperationIds.flatMap((id): PlanWarning[] => {
      const g = gone.get(id)
      const d = plan.part.operations.find((o) => o.id === id)
      if (g === undefined || (d?.kind !== 'profile' && d?.kind !== 'line')) return []
      if (d.tabs === undefined) return []
      if (g.setups.every((i) => holdsOnSurface(plan.setups[i]!))) return []
      const { left, holds, tabs, count, sameSide } = g
      const cause =
        sameSide === true ? `${g.by.join(', ')} cuts into the tabs and` : 'another setup'
      const thickness = d.tabs.thickness.canonical
      return [
        {
          code: 'plan.tabsGone',
          severity: 'warning',
          planOperationId: op.id,
          rule: 'tabsGone',
          message:
            `${id}: ${cause} leaves ${left === 0 ? 'nothing' : `only ${mm(left)}`} at ${tabs} of ` +
            `${count} tabs, no room for their ${mm(thickness)}: ` +
            (holds === 0 ? 'they are cut off' : `they hold with ${mm(holds)}`),
          params: {
            operation: id,
            left,
            holds,
            tabs,
            count,
            thickness,
            ...(sameSide === true ? { by: g.by.join(',') } : {}),
          },
        },
      ]
    }),
  )
}

export function tabFindings(plan: LoadedPlan, port?: Region2dPort): PlanWarning[] {
  const tabbed = new Set(
    plan.part.operations.flatMap((o) =>
      (o.kind === 'profile' && o.depth.isNone() && o.skin === undefined) ||
      (o.kind === 'line' && o.tabs !== undefined)
        ? [o.id]
        : [],
    ),
  )
  const mine = plan.operations.filter((op) => op.designOperationIds.some((id) => tabbed.has(id)))
  if (mine.length === 0) return []
  // a mapping failure is the toolpath job's to report
  const geometry = partGeometry(plan, port)
  if (geometry === undefined) return []
  const { operations, stock } = geometry
  return mine.flatMap((op): PlanWarning[] => {
    const e = evaluateOperation(plan, op, undefined, undefined, undefined, port)
    if ((e.kind !== 'profile' && e.kind !== 'line') || e.tool.isNone()) return []
    const { diameter } = toolpathTool(e.tool.unwrap(), op.tool ?? '')
    return e.ops.flatMap((o): PlanWarning[] => {
      const own = operations.find((x) => x.id === o.id)
      if (own?.kind !== 'profile') return []
      const g = withToolSlot(own, diameter)
      const at =
        g.plane === undefined
          ? { op: g, stock: localStock(g.direction ?? '+z', stock) }
          : planeLocal({ ...g, plane: g.plane }, stock)
      // wider than the slot: `plan.check` already stops it
      if (diameter > g.slotWidth + 1e-3) return []
      const { count, merged } = tabGaps(at.op, at.stock, diameter / 2)
      if (merged === 0 || slotCovers(at.op, port)) return []
      return [
        {
          code: 'plan.tabsMerge',
          severity: 'warning',
          planOperationId: op.id,
          rule: 'merge',
          message:
            `${g.id}: not cut to full depth in ${merged} of ${count} gaps between tabs (Ø ` +
            `${Math.round(diameter * 1000) / 1000} mm tool): use fewer or narrower tabs`,
          params: { operation: g.id, count, merged, toolDiameter: diameter },
        },
      ]
    })
  })
}
