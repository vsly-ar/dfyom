/**
 * Stock placement on the machine (hardening DF198, slice SP1): where a setup's stock sits on the
 * travel per axis, the reach it gives on the stock, the `plan.machine` findings `outsideReach`,
 * `stockPastReach` and `zeroOutsideReach`, the toolpaths against the reach (SP3,
 * `toolpathReachFindings`) and `plan.setup.update`'s `placement` arg.
 * Doc: docs/modes/stock-placement.md
 *
 * Pure: plain DTOs and numbers (mm, setup frame unless said otherwise). Headless.
 */
import type { Draft } from 'immer'
import { z } from 'zod'
import { Err, fail, Ok, type AppResult, type Option } from '../../shared/result'
import type { Issue } from '../../shared/errors/app-error'
import { fieldContext } from '../design/operation'
import type { Region2dPort } from '../geometry/2d/port'
import type { Machine } from '../library/machine'
import type { ProjectDoc, UnitSystem } from '../project/document'
import { Quantity } from '../quantity/quantity'
import { setupZero } from './alignment'
import type { PlanWarning } from './checks'
import type { LoadedPlan } from './plan'
import { PLACEMENT_LIMIT_MM, type PlacementDTO, type SetupDTO } from './plan.dto'
import { setupStockSize } from './setups'
import { cutExtent, tileWindow } from './tiling'

export const PLACEMENT_AXES = ['x', 'y'] as const
export type PlacementAxis = (typeof PLACEMENT_AXES)[number]

/** The reach per placed axis (setup frame, mm): `[lo, hi]`; an absent axis is not placed. */
export type SetupReach = Partial<Record<PlacementAxis, [number, number]>>

const EPS = 1e-9
const fmt = (mm: number): string => String(Math.round(mm * 100) / 100 || 0)
const r3 = (v: number): number => Math.round(v * 1000) / 1000 || 0

/**
 * The reach on a placed axis (setup frame): the usable stretch `[lo, hi]` of the axis (from the
 * travel's min end, `Machine.usableRange`) less the placement.
 */
export function placementReach(
  range: readonly [number, number],
  placement: number,
): [number, number] {
  return [range[0] - placement, range[1] - placement]
}

/** The reach of each placed axis of `setup` on `machine` (none without a machine or placement). */
export function setupReach(
  machine: Option<Machine>,
  setup: Pick<SetupDTO, 'placement'>,
): SetupReach {
  const out: SetupReach = {}
  if (machine.isNone() || setup.placement === undefined) return out
  for (const axis of PLACEMENT_AXES) {
    const p = setup.placement[axis]
    if (p !== undefined) out[axis] = placementReach(machine.unwrap().usableRange(axis), p)
  }
  return out
}

/** One placed axis of one setup, as `axisPlacementFindings` checks it (mm). */
export interface AxisPlacement {
  readonly setupId: string
  readonly setupName: string
  readonly axis: PlacementAxis
  readonly placement: number
  /** The usable stretch of the axis from the travel's min end (`Machine.usableRange`). */
  readonly range: readonly [number, number]
  /** The stock's size along the axis (setup frame: the stock spans `[0, stock]`). */
  readonly stock: number
  /** The cut extent along the axis (`cutExtent`: the outline + 5 mm, clamped to the stock). */
  readonly cut: readonly [number, number]
  /** The work zero along the axis (setup frame). */
  readonly zero: number
}

const SIDES: Record<PlacementAxis, readonly [string, string]> = {
  x: ['left', 'right'],
  y: ['front', 'back'],
}
const MOVES: Record<PlacementAxis, readonly [string, string]> = {
  x: ['right', 'left'],
  y: ['to the back', 'to the front'],
}

/**
 * The placement in `[a, b]` nearest `p`, rounded to 0.01 mm toward the inside (so it is in the
 * interval); undefined when the interval is empty.
 */
function nearestInside(p: number, a: number, b: number): number | undefined {
  if (a > b + EPS) return undefined
  if (p < a) return Math.min(Math.ceil(a * 100 - 1e-6) / 100, b) || 0
  if (p > b) return Math.max(Math.floor(b * 100 + 1e-6) / 100, a) || 0
  return p
}

const finding = (
  rule: string,
  severity: PlanWarning['severity'],
  message: string,
  c: Pick<AxisPlacement, 'setupId' | 'axis' | 'placement'>,
  reach: readonly [number, number],
  params: Record<string, number | string> = {},
): PlanWarning => ({
  code: 'plan.machine',
  severity,
  message,
  field: `placement.${c.axis}`,
  rule,
  params: {
    setupId: c.setupId,
    axis: c.axis,
    placement: r3(c.placement),
    reachMin: r3(reach[0]),
    reachMax: r3(reach[1]),
    ...params,
  },
})

/**
 * The findings of one placed axis (docs/modes/stock-placement.md#checks-that-use-it): warning
 * `outsideReach` when the cut extent leaves the reach (`fixAt`: the nearest placement that fits
 * it, absent when the cut is wider than the reach), info `stockPastReach` for a side of the
 * stock beyond the reach where nothing is cut, warning `zeroOutsideReach` when the work zero
 * cannot be touched off (`fixAt`: the nearest placement that reaches it).
 */
export function axisPlacementFindings(c: AxisPlacement): PlanWarning[] {
  const out: PlanWarning[] = []
  const A = c.axis.toUpperCase()
  const p = c.placement
  const reach = placementReach(c.range, p)
  const [lo, hi] = reach
  const [sideLo, sideHi] = SIDES[c.axis]
  const [moveUp, moveDown] = MOVES[c.axis]
  const at = `placed at ${A} ${fmt(p)}`
  const pastLo = c.cut[0] < lo - EPS
  const pastHi = c.cut[1] > hi + EPS
  if (pastLo || pastHi) {
    const fix = nearestInside(p, c.range[0] - c.cut[0], c.range[1] - c.cut[1])
    const what = pastHi
      ? `${c.setupName} cuts to ${A} ${fmt(c.cut[1])} mm; ${at} the machine reaches ${A} ${fmt(hi)}`
      : `${c.setupName} cuts from ${A} ${fmt(c.cut[0])} mm; ${at} the machine reaches from ${A} ${fmt(lo)}`
    const remedy =
      fix === undefined
        ? `the cut (${fmt(c.cut[1] - c.cut[0])} mm) is longer than the ${A} reach (${fmt(hi - lo)} mm)`
        : `move the stock ${fmt(Math.abs(fix - p))} mm ${fix < p ? moveDown : moveUp}`
    out.push(
      finding('outsideReach', 'warning', `${what}: ${remedy}`, c, reach, {
        cutMin: r3(c.cut[0]),
        cutMax: r3(c.cut[1]),
        ...(fix === undefined ? {} : { fixAt: fix }),
      }),
    )
  }
  const past = (side: string, beyond: number) =>
    finding(
      'stockPastReach',
      'info',
      `${c.setupName}: the stock's ${side} ${fmt(beyond)} mm lies beyond the ${A} reach (${at}); nothing is cut there`,
      c,
      reach,
      { side, beyond: r3(beyond) },
    )
  if (!pastLo && lo > EPS) out.push(past(sideLo, Math.min(lo, c.stock)))
  if (!pastHi && hi < c.stock - EPS) out.push(past(sideHi, Math.min(c.stock - hi, c.stock)))
  if (c.zero < lo - EPS || c.zero > hi + EPS) {
    const fix = nearestInside(p, c.range[0] - c.zero, c.range[1] - c.zero)
    out.push(
      finding(
        'zeroOutsideReach',
        'warning',
        `the work zero of ${c.setupName} (${A} ${fmt(c.zero)}) lies outside the ${A} reach (${A} ${fmt(lo)}–${fmt(hi)} mm, ${at}): it cannot be touched off; ${fix === undefined ? 'move the zero into the reach' : `move the stock to ${A} ${fmt(fix)}, or the zero into the reach`}`,
        c,
        reach,
        { zero: r3(c.zero), ...(fix === undefined ? {} : { fixAt: fix }) },
      ),
    )
  }
  return out
}

/**
 * The placement findings of every placed setup on the plan's machine (none without one). A tiled
 * setup (slice SP2, docs/modes/stock-placement.md#tiling): along the tiled axis tile 1 only, its
 * window (within the cut extent) as the cut and no `stockPastReach` (later tiles cut the rest);
 * tiles 2… derive theirs from tile 1's. Across, the copies share tile 1's placement and cut
 * extent, so they report only their own `zeroOutsideReach` (tile 1 the rest).
 */
export function placementFindings(plan: LoadedPlan, port?: Region2dPort): PlanWarning[] {
  if (plan.machine.isNone()) return []
  const m = plan.machine.unwrap()
  const out: PlanWarning[] = []
  for (const s of plan.setups) {
    if (s.placement === undefined) continue
    const size = setupStockSize(plan.stock, s)
    const zero = setupZero(plan, s, port)
    for (const [i, axis] of PLACEMENT_AXES.entries()) {
      const placement = s.placement[axis]
      if (placement === undefined) continue
      const t = s.tile
      const along = t?.axis === axis
      if (along && t.index > 0) continue
      let cut = cutExtent(plan, s, axis, port)
      if (along) {
        const [w0, w1] = tileWindow(t)
        cut = [Math.max(cut[0], w0), Math.min(cut[1], w1)]
      }
      const found = axisPlacementFindings({
        setupId: s.id,
        setupName: s.name,
        axis,
        placement,
        range: m.usableRange(axis),
        stock: size[axis][1],
        cut,
        zero: zero[i]!,
      })
      const keep = (f: PlanWarning) =>
        along
          ? f.rule !== 'stockPastReach'
          : t === undefined || t.index === 0 || f.rule === 'zeroOutsideReach'
      out.push(...found.filter(keep))
    }
  }
  return out
}

/** One operation's toolpath extent in its setup's WCS (mm, every move: rapids, arcs, drills). */
export interface OperationExtent {
  readonly planOperationId: string
  /** The operation's name, as the program's comment names it. */
  readonly label: string
  /** X, Y minimum and maximum (WCS); not finite for an empty toolpath (not checked). */
  readonly lo: readonly number[]
  readonly hi: readonly number[]
}

/** Toolpath extents within this of the reach count as inside (mm; float noise). */
const TOOLPATH_EPS = 1e-6

/**
 * Slice SP3 (docs/modes/stock-placement.md#checks-that-use-it): each operation's toolpath
 * against the reach of the setup's placed axes, without a connection: warning `outsideReach` on
 * the operation that leaves it (`planOperationId`; params `min`/`max` its extent in the setup
 * frame, `fixAt` the nearest placement that holds it, absent when it is longer than the reach).
 * `zero` is the setup's work zero (setup frame): the WCS is the setup frame less it.
 * `plan.warning.list` (toolpaths current in the cache) and `plan.export` (the program's final
 * moves) share it.
 */
export function toolpathReachFindings(
  machine: Machine,
  setup: Pick<SetupDTO, 'id' | 'placement'>,
  zero: readonly [number, number],
  ops: readonly OperationExtent[],
): PlanWarning[] {
  const out: PlanWarning[] = []
  if (setup.placement === undefined) return out
  for (const op of ops)
    for (const [k, axis] of PLACEMENT_AXES.entries()) {
      const p = setup.placement[axis]
      if (p === undefined) continue
      const min = op.lo[k]! + zero[k]!
      const max = op.hi[k]! + zero[k]!
      if (!Number.isFinite(max - min)) continue
      const range = machine.usableRange(axis)
      const reach = placementReach(range, p)
      const pastLo = min < reach[0] - TOOLPATH_EPS
      const pastHi = max > reach[1] + TOOLPATH_EPS
      if (!pastLo && !pastHi) continue
      const A = axis.toUpperCase()
      const [moveUp, moveDown] = MOVES[axis]
      const fix = nearestInside(p, range[0] - min, range[1] - max)
      const at = `placed at ${A} ${fmt(p)}`
      const what = pastHi
        ? `${op.label} runs to ${A} ${fmt(max)} mm on the stock; ${at} the machine reaches ${A} ${fmt(reach[1])}`
        : `${op.label} runs from ${A} ${fmt(min)} mm on the stock; ${at} the machine reaches from ${A} ${fmt(reach[0])}`
      const remedy =
        fix === undefined
          ? `its toolpath (${fmt(max - min)} mm) is longer than the ${A} reach (${fmt(reach[1] - reach[0])} mm)`
          : `move the stock ${fmt(Math.abs(fix - p))} mm ${fix < p ? moveDown : moveUp}`
      out.push({
        ...finding(
          'outsideReach',
          'warning',
          `${what}: ${remedy}`,
          { setupId: setup.id, axis, placement: p },
          reach,
          {
            operation: op.label,
            min: r3(min),
            max: r3(max),
            ...(fix === undefined ? {} : { fixAt: fix }),
          },
        ),
        planOperationId: op.planOperationId,
      })
    }
  return out
}

const Src = z.string().min(1).max(256)

/**
 * `plan.setup.update`'s `placement` arg: lengths as entered (project units), stored in mm;
 * `null` clears the field, an axis `null` clears that axis, an absent axis is kept.
 */
export const PlacementArgSchema = z
  .object({ x: Src.nullable().optional(), y: Src.nullable().optional() })
  .strict()
  .nullable()
export type PlacementArg = z.output<typeof PlacementArgSchema>

/** The placement after `arg` (undefined = not placed); `model.invariant` issues under `placement`. */
export function nextPlacement(
  current: PlacementDTO | undefined,
  arg: PlacementArg,
  units: UnitSystem,
  where: string,
): AppResult<PlacementDTO | undefined> {
  if (arg === null) return Ok(undefined)
  const next: { x?: number; y?: number } = {}
  for (const axis of PLACEMENT_AXES) {
    const v = current?.[axis]
    if (v !== undefined) next[axis] = v
  }
  const issues: Issue[] = []
  for (const axis of PLACEMENT_AXES) {
    const src = arg[axis]
    if (src === undefined) continue
    if (src === null) {
      delete next[axis]
      continue
    }
    const q = Quantity.parse(src, fieldContext('length', units))
    if (q.isErr()) return Err(q.unwrapErr().prefixIssues('placement', axis).withContext(where))
    const v = q.unwrap().canonical
    if (!Number.isFinite(v) || Math.abs(v) > PLACEMENT_LIMIT_MM)
      issues.push({
        path: ['placement', axis],
        rule: 'range',
        message: `must lie within ${PLACEMENT_LIMIT_MM} mm of the travel's end`,
        params: { max: PLACEMENT_LIMIT_MM },
      })
    else next[axis] = v
  }
  if (issues.length > 0) return fail('model.invariant', issues[0]!.message, { issues, where })
  return Ok(next.x === undefined && next.y === undefined ? undefined : next)
}

/**
 * Sets a setup's placement (`plan.setup.update { placement }`). A tile copy's follows tile 1
 * (SP2, docs/modes/stock-placement.md#tiling): refused there (`plan.tiling`, rule `tiled`).
 */
export function applyPlacement(
  draft: Draft<ProjectDoc>,
  planId: string,
  setupId: string,
  arg: PlacementArg,
  where: string,
): AppResult<void> {
  const setups = draft.plans[planId]!.setups
  const target = setups.find((s) => s.id === setupId)!
  if (target.tile !== undefined && target.tile.index > 0) {
    const first = setups.find((s) => s.id === target.tile!.group)?.name ?? 'tile 1'
    const message = `${target.name} is a tile copy: its placement follows tile 1; set it on ${first}`
    return fail('plan.tiling', message, {
      issues: [{ path: ['placement'], rule: 'tiled', message, params: { setupId } }],
      where,
    })
  }
  const next = nextPlacement(target.placement, arg, draft.unitSystem, where)
  if (next.isErr()) return Err(next.unwrapErr())
  const v = next.unwrap()
  if (v === undefined) delete target.placement
  else target.placement = v
  return Ok(undefined)
}
