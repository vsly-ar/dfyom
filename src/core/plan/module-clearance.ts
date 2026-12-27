/**
 * The laser module beside the spindle while the spindle cuts (DF832): its nozzle against the stock
 * as cut, the base under it and the workholding, over every move of a setup's program. Only on a
 * machine with a laser head, and not in a setup that says the module is taken off (`moduleOff`).
 * The stock part (module-watch.ts) runs inside the holder's sweep of the truth (holder-sweep.ts), so
 * that is done once. A known collision is an error, anything assumed at most a warning.
 * Doc: docs/modes/module-clearance.md
 *
 * Pure, headless; mm.
 */
import type { Vec2 } from '../geometry/model'
import type { Laser } from '../library/laser'
import type { Toolpath, Vec3 } from '../toolpath/model'
import { moveEnd } from '../toolpath/stats'
import { stickoutRemedy, usableStickout, type PlanWarning } from './checks'
import { findingScope, nameToken, placeToken } from './finding-key'
import type { PlanOperationInput } from './inputs'
import { millsNothing, planLaser } from './laser-marks'
import {
  MODULE_MARGIN,
  MODULE_RADIUS,
  movesOf,
  Worst,
  type ModuleHit,
  type ModulePose,
} from './module-watch'
import type { LoadedPlan } from './plan'
import type { SetupDTO } from './plan.dto'
import { moveSegments } from './workholding/check'
import { segmentDistance, type Prism } from './workholding/obstacles'
import { setupWorkholding } from './workholding/setup'

/** The module during `input`'s moves; undefined: none on the machine, taken off, or not measured. */
export function modulePose(plan: LoadedPlan, input: PlanOperationInput): ModulePose | undefined {
  const setup = plan.setups.find((s) => s.id === input.setup.id)
  const laser = mountedLaser(plan, setup)
  if (laser === undefined || laser.offset.isNone() || laser.focusBelowNose.isNone())
    return undefined
  const { x, y } = laser.offset.unwrap()
  return {
    offset: [x.canonical, y.canonical],
    above:
      input.stickout -
      laser.focusBelowNose.unwrap().canonical +
      laser.focusDistance.mapOr(0, (d) => d.canonical),
    lowest: laser.focusDistance.isNone(),
  }
}

/** The machine's laser unless the setup says its module is off. */
function mountedLaser(plan: LoadedPlan, setup: SetupDTO | undefined): Laser | undefined {
  if (setup?.moduleOff === true) return undefined
  return planLaser(plan).mapOr<Laser | undefined>(undefined, (l) => l)
}

// ── Workholding ───────────────────────────────────────────────────────────────────────────

/** An operation of a setup's program with its final moves (WCS). */
export interface ModuleEntry {
  readonly input: PlanOperationInput
  readonly toolpath: Toolpath
}

/** A footprint's bounds widened by `r`: x0, y0, x1, y1. */
function boxOf(f: Prism['footprint'], r: number): readonly [number, number, number, number] {
  const pts = f.kind === 'circle' ? [f.center] : f.points
  const by = r + (f.kind === 'circle' ? f.radius : 0)
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  return [Math.min(...xs) - by, Math.min(...ys) - by, Math.max(...xs) + by, Math.max(...ys) + by]
}

/** What the module meets of the workholding: per operation the items, the worst one first. */
export interface ModuleClampHit extends ModuleHit {
  readonly itemIds: readonly string[]
}

/**
 * The module over the setup's prisms (setup frame: the WCS moved by its work zero) along the
 * program's moves, `entries` in program order.
 */
export function moduleClampHits(
  entries: readonly (ModuleEntry & { readonly pose: ModulePose | undefined })[],
  prisms: readonly Prism[],
): ModuleClampHit[] {
  const highest = Math.max(Number.NEGATIVE_INFINITY, ...prisms.map((p) => p.zMax))
  const boxes = prisms.map((p) => boxOf(p.footprint, MODULE_RADIUS + MODULE_MARGIN))
  const out: ModuleClampHit[] = []
  let pos: Vec3 | undefined
  for (const { input, toolpath, pose } of entries) {
    if (pose === undefined || prisms.length === 0) {
      const last = toolpath.passes.flatMap((p) => p.moves.slice(-1)).at(-1)
      if (last !== undefined) pos = moveEnd(last)
      continue
    }
    const zero = input.setup.zero ?? [0, 0]
    const dx = zero[0] + pose.offset[0]
    const dy = zero[1] + pose.offset[1]
    const worst = new Map(prisms.map((p) => [p.itemId, new Worst()]))
    for (const m of movesOf(input, toolpath)) {
      const start = pos ?? m.to
      pos = m.to
      const nozzleZ = Math.min(start[2], m.to[2]) + pose.above
      if (highest + MODULE_MARGIN <= nozzleZ) continue
      // the module's way: a line's ends, an arc's whole circle
      const arc = m.kind === 'arc' ? m.center : undefined
      const r = arc === undefined ? 0 : Math.hypot(start[0] - arc[0], start[1] - arc[1])
      const loX = (arc === undefined ? Math.min(start[0], m.to[0]) : arc[0] - r) + dx
      const hiX = (arc === undefined ? Math.max(start[0], m.to[0]) : arc[0] + r) + dx
      const loY = (arc === undefined ? Math.min(start[1], m.to[1]) : arc[1] - r) + dy
      const hiY = (arc === undefined ? Math.max(start[1], m.to[1]) : arc[1] + r) + dy
      let segs: { a: Vec2; b: Vec2; slack: number }[] | undefined
      for (const [i, p] of prisms.entries()) {
        const w = worst.get(p.itemId)!
        const rise = p.zMax - nozzleZ
        if (rise <= w.near && rise <= w.inside) continue
        // the exact distance only where the bounds meet: most moves are far from every item
        const [x0, y0, x1, y1] = boxes[i]!
        if (hiX < x0 || loX > x1 || hiY < y0 || loY > y1) continue
        segs ??= moveSegments(start, m).map((s) => ({
          a: [s.a[0] + dx, s.a[1] + dy],
          b: [s.b[0] + dx, s.b[1] + dy],
          slack: s.slack,
        }))
        const gap = Math.min(
          ...segs.map((s) => segmentDistance(p.footprint, s.a, s.b).distance - s.slack),
        )
        if (gap < MODULE_RADIUS + MODULE_MARGIN) w.add('near', p.zMax, nozzleZ, [m.to[0], m.to[1]])
        if (gap < MODULE_RADIUS) w.add('inside', p.zMax, nozzleZ, [m.to[0], m.to[1]])
      }
    }
    const hits = [...worst].flatMap(([itemId, w]) => {
      const hit = w.hit(input.planOperationId, pose)
      return hit === undefined ? [] : [{ itemId, hit }]
    })
    const first = hits.toSorted(
      (a, b) => Number(b.hit.inside) - Number(a.hit.inside) || b.hit.lift - a.hit.lift,
    )
    if (first.length === 0) continue
    out.push({
      ...first[0]!.hit,
      lift: Math.max(...first.map((h) => h.hit.lift)),
      itemIds: first.map((h) => h.itemId),
    })
  }
  return out
}

// ── Findings ──────────────────────────────────────────────────────────────────────────────

const mm = (v: number): string => String(Math.round(v * 100) / 100 || 0)
/** A known collision; against a tilted setup's box it is only a guess. */
const blocks = (h: ModuleHit): boolean => h.inside && h.box !== true
const round = (v: number) => Math.round(v * 1000) / 1000 || 0

/**
 * The module's findings of a setup (code `plan.laser`): what it meets of the stock (`stock`, from
 * `holderStockCheck`) and of the workholding along the program's final moves (`program`; none
 * while the toolpaths are not current, then only what is not measured is said).
 */
export function moduleFindings(
  plan: LoadedPlan,
  setup: SetupDTO,
  stock: readonly ModuleHit[],
  program: readonly ModuleEntry[],
): PlanWarning[] {
  const laser = mountedLaser(plan, setup)
  // DF831: a setup that mills nothing moves no milling tool with the module on
  if (laser === undefined || millsNothing(setup)) return []
  const missing = [
    ...(laser.offset.isNone() ? ['offset'] : []),
    ...(laser.focusBelowNose.isNone() ? ['focusBelowNose'] : []),
  ]
  const base = { code: 'plan.laser', params: { setupId: setup.id } } as const
  if (missing.length > 0)
    return [
      {
        ...base,
        severity: 'info',
        field: 'machine',
        rule: 'moduleUnchecked',
        message: `where the module of ${laser.name} hangs was never measured (${missing.map((f) => (f === 'offset' ? 'its offset' : 'its focus height')).join(' and ')}): it is not checked against the stock and the workholding while ${setup.name} is milled`,
        params: { ...base.params, missing: missing.join(',') },
      },
    ]
  const { prisms, items } = setupWorkholding(setup, plan)
  const clamps = moduleClampHits(
    program.map((e) => ({ ...e, pose: modulePose(plan, e.input) })),
    prisms,
  )
  if (laser.focusDistance.isNone()) {
    const first = [...stock, ...clamps][0]
    if (first === undefined) return []
    return [
      {
        ...base,
        severity: 'warning',
        field: 'machine',
        rule: 'moduleUnchecked',
        message: `the distance from the nozzle of ${laser.name} to its focus is not entered: whether its module clears the stock and the workholding while ${setup.name} is milled is not known; enter it in the machine, or take the module off for the milling and say so in the setup`,
        params: {
          ...base.params,
          missing: 'focusDistance',
          // DF1407: the operations whose module comes near something, and the items
          scope: findingScope([
            ...stock.map((h) => nameToken(h.planOperationId)),
            ...clamps.flatMap((h) => h.itemIds.map((i) => nameToken(h.planOperationId, i))),
          ]),
        },
      },
    ]
  }
  // SF7: one finding per setup and rule, of its worst operation; the others are named in it
  const finding = (hits: readonly (ModuleHit & { itemIds?: readonly string[] })[]) => {
    const known = hits
      .filter((h) => program.some((e) => e.input.planOperationId === h.planOperationId))
      .toSorted((a, b) => Number(blocks(b)) - Number(blocks(a)) || b.lift - a.lift)
    return known.slice(0, 1).flatMap((h) => said(h, known.slice(1), h.itemIds))
  }
  const name = (id: string) => items.find((i) => i.id === id)?.name ?? 'the workholding'
  const said = (
    h: ModuleHit,
    others: readonly (ModuleHit & { itemIds?: readonly string[] })[],
    itemIds?: readonly string[],
  ): PlanWarning[] => {
    const input = program.find((e) => e.input.planOperationId === h.planOperationId)?.input
    if (input === undefined) return []
    const usable = usableStickout(input.tool)
    const needed = input.stickout + h.lift
    const longer = stickoutRemedy(needed, usable, input.recommendedStickout)
    const what = itemIds === undefined ? 'the stock or its base' : itemIds.map(name).join(', ')
    const where = `with the tool at X${mm(h.at[0])} Y${mm(h.at[1])}`
    const fix = [
      longer.text,
      ...(itemIds === undefined ? [] : ['move the item']),
      'raise the module, or take it off for the milling and say so in the setup',
    ]
    return [
      {
        ...base,
        severity: blocks(h) ? 'error' : 'warning',
        planOperationId: h.planOperationId,
        field: 'stickout',
        rule: itemIds === undefined ? 'moduleStock' : 'moduleClamp',
        message: `the laser module beside the spindle ${h.inside ? 'meets' : `comes within ${MODULE_MARGIN} mm of`} ${what} ${where}: its nozzle goes down to Z${mm(h.nozzleZ)}, the top there is at Z${mm(h.top)}; it must be ${mm(h.lift)} mm higher to keep ${MODULE_MARGIN} mm. To clear: ${fix.join('; or ')}${others.length === 0 ? '' : `. ${others.length} more ${others.length === 1 ? 'operation' : 'operations'} of the setup the same way`}`,
        params: {
          ...base.params,
          x: round(h.at[0]),
          y: round(h.at[1]),
          nozzleZ: round(h.nozzleZ),
          top: round(h.top),
          missing: round(h.lift),
          neededStickout: round(needed),
          ...(longer.tooLong ? { maxStickout: round(usable.max) } : {}),
          inside: h.inside ? 1 : 0,
          ...(h.box === true ? { tilted: 1 } : {}),
          ...(itemIds === undefined ? {} : { items: itemIds.map(name).join(', ') }),
          ...(others.length === 0
            ? {}
            : {
                more: others.length,
                operations: [h, ...others].map((o) => o.planOperationId).join(','),
              }),
          scope: findingScope([
            nameToken(placeToken([h.at[0], h.at[1]]), ...(itemIds ?? [])),
            ...others.map((o) =>
              nameToken(o.planOperationId, placeToken([o.at[0], o.at[1]]), ...(o.itemIds ?? [])),
            ),
          ]),
        },
      },
    ]
  }
  return [...finding(stock), ...finding(clamps)]
}
