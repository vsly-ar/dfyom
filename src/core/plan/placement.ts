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
import { setupPosedSize } from './posed-size'
import { cutExtent, placementZero, tileWindow } from './tiling'
import { bedPatternMm, bedPitch } from '../library/bed'
import { wholePitchPlacement } from './placement-pick'
import { overshootHint, type FacingRows } from '../toolpath/facing'
import { QuantityArg } from '../quantity/reply'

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
  /**
   * BH3: the bed hole pattern's pitch along the axis (`bedPitch`), when the machine has one: a
   * `fixAt` then also offers the nearest whole-pitch placement (`fixPitchAt`, `fixHoles`).
   */
  readonly pitch?: number | undefined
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

/**
 * BH3 (docs/modes/bed-hole-pattern.md#3-pick-the-placement-from-the-holes): with a pattern, the
 * nearest whole-pitch placement inside `[a, b]` next to the exact `fixAt` (params `fixPitchAt`, the
 * placement, and `fixHoles`, the signed number of pitches); none without a pitch or such a place.
 */
function pitchFix(
  p: number,
  a: number,
  b: number,
  pitch: number | undefined,
): Record<string, number> {
  if (pitch === undefined) return {}
  const w = wholePitchPlacement(p, a, b, pitch)
  return w === undefined ? {} : { fixPitchAt: w.at, fixHoles: w.holes }
}

/** The pattern's pitch along `axis` on `machine` (BH3), undefined without a pattern. */
export function machinePitch(machine: Machine, axis: PlacementAxis): number | undefined {
  return machine.bed.isNone()
    ? undefined
    : bedPitch(bedPatternMm(machine.bed.unwrap()), axis === 'x' ? 0 : 1)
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
    const fits = [c.range[0] - c.cut[0], c.range[1] - c.cut[1]] as const
    const fix = nearestInside(p, ...fits)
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
        ...(fix === undefined ? {} : { fixAt: fix, ...pitchFix(p, ...fits, c.pitch) }),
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
    const fits = [c.range[0] - c.zero, c.range[1] - c.zero] as const
    const fix = nearestInside(p, ...fits)
    out.push(
      finding(
        'zeroOutsideReach',
        'warning',
        `the work zero of ${c.setupName} (${A} ${fmt(c.zero)}) lies outside the ${A} reach (${A} ${fmt(lo)}–${fmt(hi)} mm, ${at}): it cannot be touched off; ${fix === undefined ? 'move the zero into the reach' : `move the stock to ${A} ${fmt(fix)}, or the zero into the reach`}`,
        c,
        reach,
        {
          zero: r3(c.zero),
          ...(fix === undefined ? {} : { fixAt: fix, ...pitchFix(p, ...fits, c.pitch) }),
        },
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
 *
 * `toolpaths`: by setup id, the extent of a setup whose toolpaths are all current
 * (`toolpathExtent`, touch-off spots included). On its axes the toolpaths decide (SP3 follow-up,
 * docs/modes/stock-placement.md#implementation-notes-sp3-follow-ups): the setup-level
 * `outsideReach` is left out, as `toolpathReachFindings` reports it per operation with one `fixAt`
 * for the setup, and `stockPastReach` is only given on a side neither the cut extent nor the
 * toolpaths pass.
 */
export function placementFindings(
  plan: LoadedPlan,
  port?: Region2dPort,
  toolpaths?: ReadonlyMap<string, ToolpathExtent>,
): PlanWarning[] {
  if (plan.machine.isNone()) return []
  const m = plan.machine.unwrap()
  const out: PlanWarning[] = []
  for (const s of plan.setups) {
    if (s.placement === undefined) continue
    // SM-10d: the posed stock (a tilted setup's box on its fixture)
    const size = setupPosedSize(plan, s)
    // a tilted setup's from its posed stock's low side, as the size and the cut extent
    const zero = placementZero(plan, s, setupZero(plan, s, port))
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
      // current toolpaths: no `stockPastReach` on a side either extent passes (the tool's edge
      // cuts past its centre's toolpath), and `outsideReach` is the operations' (below)
      const moved = toolpaths?.get(s.id)?.[axis]
      if (moved !== undefined) cut = [Math.min(cut[0], moved[0]), Math.max(cut[1], moved[1])]
      const found = axisPlacementFindings({
        setupId: s.id,
        setupName: s.name,
        axis,
        placement,
        range: m.usableRange(axis),
        stock: size[axis][1],
        cut,
        zero: zero[i]!,
        pitch: machinePitch(m, axis),
      })
      const keep = (f: PlanWarning) =>
        moved !== undefined && f.rule === 'outsideReach'
          ? false
          : along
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
  /**
   * The touch-off spot (WCS X, Y) the program rapids to before this operation, when it starts a
   * tool run whose tool change pauses (DF69 `zRef.at`): part of the reach the program needs.
   */
  readonly touchOff?: readonly [number, number]
}

/** Toolpath extents within this of the reach count as inside (mm; float noise). */
const TOOLPATH_EPS = 1e-6

/** One axis of an operation's extent in the setup frame: the toolpath's, then with the spot. */
interface OpRange {
  /** The toolpath alone (`Infinity`/`−Infinity` when empty). */
  readonly path: readonly [number, number]
  /** The touch-off spot along the axis, when the run starts here. */
  readonly spot?: number
  /** Both: what the program needs. */
  readonly min: number
  readonly max: number
}

function opRange(op: OperationExtent, k: number, zero: readonly [number, number]): OpRange {
  const lo = op.lo[k]! + zero[k]!
  const hi = op.hi[k]! + zero[k]!
  const path: [number, number] = Number.isFinite(hi - lo) ? [lo, hi] : [Infinity, -Infinity]
  if (op.touchOff === undefined) return { path, min: path[0], max: path[1] }
  const spot = op.touchOff[k]! + zero[k]!
  return { path, spot, min: Math.min(path[0], spot), max: Math.max(path[1], spot) }
}

/** The toolpaths' extent per axis in the setup frame (mm); an axis is absent when nothing moves. */
export type ToolpathExtent = Partial<Record<PlacementAxis, readonly [number, number]>>

/**
 * The union of `ops`' extents (touch-off spots included) per axis in the setup frame: the one
 * extent a setup's reach findings use once its toolpaths are current (`placementFindings`'
 * `toolpaths`; docs/modes/stock-placement.md#implementation-notes-sp3-follow-ups).
 */
export function toolpathExtent(
  zero: readonly [number, number],
  ops: readonly OperationExtent[],
): ToolpathExtent {
  const out: ToolpathExtent = {}
  for (const [k, axis] of PLACEMENT_AXES.entries()) {
    let lo = Infinity
    let hi = -Infinity
    for (const op of ops) {
      const r = opRange(op, k, zero)
      lo = Math.min(lo, r.min)
      hi = Math.max(hi, r.max)
    }
    if (Number.isFinite(hi - lo)) out[axis] = [lo, hi]
  }
  return out
}

/**
 * Slice SP3 (docs/modes/stock-placement.md#checks-that-use-it): each operation's toolpath, with
 * the touch-off spot of the tool run it starts, against the reach of the setup's placed axes,
 * without a connection: warning `outsideReach` on the operation that leaves it, an error (DF255,
 * param `pastTravel`) when it leaves the travel itself, not only the work area
 * (`planOperationId`; params `min`/`max` its extent in the setup frame, `touchOff` the spot when
 * it is what leaves the reach, `fixAt` the nearest placement that holds every operation of `ops`
 * (one value per axis for the setup), absent when they are longer than the reach).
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
  const all = toolpathExtent(zero, ops)
  for (const op of ops)
    for (const [k, axis] of PLACEMENT_AXES.entries()) {
      const p = setup.placement[axis]
      const union = all[axis]
      if (p === undefined || union === undefined) continue
      const { path, spot, min, max } = opRange(op, k, zero)
      if (!Number.isFinite(max - min)) continue
      const range = machine.usableRange(axis)
      const reach = placementReach(range, p)
      const pastLo = min < reach[0] - TOOLPATH_EPS
      const pastHi = max > reach[1] + TOOLPATH_EPS
      if (!pastLo && !pastHi) continue
      // DF255: past the travel's own ends (not only the work area) the program cannot run there
      const travel = placementReach([0, machine.travel[axis].canonical], p)
      const pastTravel = Math.max(travel[0] - min, max - travel[1], 0)
      const A = axis.toUpperCase()
      const [moveUp, moveDown] = MOVES[axis]
      // one fix for the setup: the placement that holds all its toolpaths and spots
      const fits = [range[0] - union[0], range[1] - union[1]] as const
      const fix = nearestInside(p, ...fits)
      const at = `placed at ${A} ${fmt(p)}`
      const edge = pastHi ? max : min
      // the spot is what leaves the reach when it lies past the toolpath on that side
      const bySpot = spot !== undefined && (pastHi ? spot > path[1] : spot < path[0])
      const subject = bySpot
        ? `the touch-off spot of ${op.label}'s tool run is at ${A} ${fmt(edge)} mm on the stock`
        : `${op.label} runs ${pastHi ? 'to' : 'from'} ${A} ${fmt(edge)} mm on the stock`
      const leaves = pastTravel > TOOLPATH_EPS ? `, ${fmt(pastTravel)} mm past the ${A} travel` : ''
      const what = pastHi
        ? `${subject}${leaves}; ${at} the machine reaches ${A} ${fmt(reach[1])}`
        : `${subject}${leaves}; ${at} the machine reaches from ${A} ${fmt(reach[0])}`
      const length = (lo: number, hi: number) => fmt(hi - lo)
      const remedy =
        fix !== undefined
          ? `move the stock ${fmt(Math.abs(fix - p))} mm ${fix < p ? moveDown : moveUp}`
          : max - min > reach[1] - reach[0] + TOOLPATH_EPS
            ? `its toolpath (${length(min, max)} mm) is longer than the ${A} reach (${length(...reach)} mm)`
            : `the setup's toolpaths (${length(...union)} mm) are longer than the ${A} reach (${length(...reach)} mm)`
      out.push({
        ...finding(
          'outsideReach',
          pastTravel > TOOLPATH_EPS ? 'error' : 'warning',
          `${what}: ${remedy}`,
          { setupId: setup.id, axis, placement: p },
          reach,
          {
            operation: op.label,
            min: r3(min),
            max: r3(max),
            ...(bySpot ? { touchOff: r3(edge) } : {}),
            ...(pastTravel > TOOLPATH_EPS ? { pastTravel: r3(pastTravel) } : {}),
            ...(fix === undefined
              ? {}
              : { fixAt: fix, ...pitchFix(p, ...fits, machinePitch(machine, axis)) }),
          },
        ),
        planOperationId: op.planOperationId,
      })
    }
  return out
}

/** One operation's toolpath for the span check (DF255): its extent, and a facing's rows. */
export interface SpanOperation extends OperationExtent {
  /** A facing's row geometry: the message names the overshoot that fits (DF176). */
  readonly facing?: FacingRows | undefined
  /** The axis a facing's rows run along (WCS, `toolpathSpan`'s `along`). */
  readonly along?: 0 | 1 | undefined
}

const workAreaText = (A: string, usable: number): string =>
  `the ${A} work area (${fmt(usable)} mm with its margin)`

/**
 * Hardening DF255 (docs/modes/stock-placement.md#toolpaths-against-the-travel-df255): a setup's
 * toolpaths against the machine's travel and work area on each axis its placement leaves open
 * (a placed axis is `toolpathReachFindings`'): no work zero fits a toolpath longer than the
 * travel. Per axis X, Y: error `travel` on an operation whose extent (its touch-off spot
 * included) is longer than the travel, else warning `workArea` when it is longer than the usable
 * work area (`Machine.usableTravel`); when no operation alone is, the same for the setup's
 * toolpaths together (one program, one work zero) at setup level, naming the operations at both
 * ends. A facing's finding is on its overshoot (`strategy.overshoot`) and names the overshoot
 * that fits (`overshootFits`) and the axis to clip (`clip`).
 */
export function toolpathSpanFindings(
  machine: Machine,
  setup: Pick<SetupDTO, 'id' | 'name' | 'placement'>,
  ops: readonly SpanOperation[],
): PlanWarning[] {
  const out: PlanWarning[] = []
  for (const [k, axis] of PLACEMENT_AXES.entries()) {
    if (setup.placement?.[axis] !== undefined) continue
    const A = axis.toUpperCase()
    const travel = machine.travel[axis].canonical
    const usable = machine.usableTravel(axis)
    const ranges = ops.map((op) => ({ op, r: opRange(op, k, [0, 0]) }))
    let alone = false
    for (const { op, r } of ranges) {
      const size = r.max - r.min
      if (!Number.isFinite(size)) continue
      const past = size > travel + TOOLPATH_EPS
      if (!past && !(size > usable + TOOLPATH_EPS)) continue
      alone = true
      const excess = size - (past ? travel : usable)
      const bound = past ? `the ${fmt(travel)} mm ${A} travel` : workAreaText(A, usable)
      const hint =
        op.facing === undefined ? undefined : overshootHint(op.facing, op.along === k, excess)
      out.push({
        code: 'plan.machine',
        severity: past ? 'error' : 'warning',
        message: `${op.label} spans ${A} ${fmt(size)} mm, ${fmt(excess)} mm more than ${bound}${hint?.text ?? ''}`,
        planOperationId: op.planOperationId,
        field: op.facing === undefined ? 'machine' : 'strategy.overshoot',
        rule: past ? 'travel' : 'workArea',
        params: {
          setupId: setup.id,
          axis,
          operation: op.label,
          size: r3(size),
          travel,
          ...(past ? {} : { workArea: r3(usable) }),
          excess: r3(excess),
          ...(hint === undefined ? {} : { ...hint.params, clip: axis }),
        },
      })
    }
    if (alone) continue
    // the setup's toolpaths together: one program at one work zero
    let lo: (typeof ranges)[number] | undefined
    let hi: (typeof ranges)[number] | undefined
    for (const x of ranges) {
      if (!Number.isFinite(x.r.max - x.r.min)) continue
      if (lo === undefined || x.r.min < lo.r.min) lo = x
      if (hi === undefined || x.r.max > hi.r.max) hi = x
    }
    if (lo === undefined || hi === undefined) continue
    const size = hi.r.max - lo.r.min
    const past = size > travel + TOOLPATH_EPS
    if (!past && !(size > usable + TOOLPATH_EPS)) continue
    const excess = size - (past ? travel : usable)
    const bound = past ? `the ${fmt(travel)} mm ${A} travel` : workAreaText(A, usable)
    out.push({
      code: 'plan.machine',
      severity: past ? 'error' : 'warning',
      message: `the toolpaths of ${setup.name} span ${A} ${fmt(size)} mm (${lo.op.label} from ${A} ${fmt(lo.r.min)}, ${hi.op.label} to ${A} ${fmt(hi.r.max)}), ${fmt(excess)} mm more than ${bound}: one work zero cannot hold them; move an operation to another setup`,
      field: 'machine',
      rule: past ? 'travel' : 'workArea',
      params: {
        setupId: setup.id,
        axis,
        size: r3(size),
        travel,
        ...(past ? {} : { workArea: r3(usable) }),
        excess: r3(excess),
        from: lo.op.label,
        to: hi.op.label,
      },
    })
  }
  return out
}

const Src = QuantityArg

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

/** What `touchOffSpots` needs of a tool run's Z reference (`ToolRunZRef.zRef`). */
interface TouchOffRef {
  readonly at: readonly [number, number]
  readonly top: boolean
  readonly blocked?: true
}

/**
 * The touch-off spots (DF69 `zRef.at`, WCS) the setup's program rapids to, by the plan operation
 * that starts the tool run, as `plan.export` writes them: runs split over `kept` (the setup's
 * operations in the program, in order) where the tool changes; a run's reference is its first
 * operation's (none when that one starts no tool run in the plan, e.g. its run's start is already
 * cut); every tool change pauses but the first one's on the up face (the first tool loaded,
 * `plan.export`'s default; `toolChangePauses`). `zRefs`: `setupZReferences`. For
 * `plan.warning.list`'s reach check
 * (docs/modes/stock-placement.md#implementation-notes-sp3-follow-ups).
 */
export function touchOffSpots(
  zRefs: ReadonlyMap<string, { readonly zRef?: TouchOffRef | undefined }>,
  kept: readonly { id: string; tool: string }[],
): Map<string, readonly [number, number]> {
  const out = new Map<string, readonly [number, number]>()
  let tool: string | undefined
  for (const [k, op] of kept.entries()) {
    if (op.tool === tool) continue
    tool = op.tool
    const z = zRefs.get(op.id)?.zRef
    if (z !== undefined && z.blocked !== true && (k > 0 || !z.top))
      out.set(op.id, [z.at[0], z.at[1]])
  }
  return out
}
