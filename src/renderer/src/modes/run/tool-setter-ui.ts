// Hardening DF172 TS2: what the Run UI reads for the tool setter, pure: the machine's setter spot
// and tool-change Z (the library machine first, as the command reads it), the moves to the setter
// and the probe column below it (`setterMoves`, `setterSeekBottom`), why the kept reference cannot
// be used, whether the plate's spot lies on the stock (`setterOnStock`) and whether Z's work area
// is calibrated (a missed first probe would otherwise reach the Z bottom switch).
// Doc: docs/modes/run-tool-setter-outline.md#ui-sketch, #implementation-notes-ts2
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { QuantityDtoSchema } from '../../../../core/quantity/quantity.dto'
import { Quantity } from '../../../../core/quantity/quantity'
import { machineTopZ, type GoToStep, type MoveLimits, type Vec3 } from '../../../../core/run/goto'
import { travelRange } from '../../../../core/run/grbl/envelope'
import type { RunStatus } from '../../../../core/run/service'
import {
  setterMoves,
  setterOnStock,
  setterSeekBottom,
  type SetterStale,
} from '../../../../core/run/tool-setter'
import type { PlanStock } from '../../../../core/run/xy-zero'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { workAreaOfValues } from './plan-info'

type Machines = readonly { readonly id: string; readonly [field: string]: unknown }[] | undefined

/** The machine's tool setter as Run uses it (mm, machine coordinates). */
export interface MachineToolSetter {
  /** The setter spot, machine X/Y. */
  readonly spot: readonly [number, number]
  /** The tool-change Z set in Machine settings › Tool change; absent = the machine top. */
  readonly toolChangeZ?: number
  /** Touch plate size (mm), for the on-stock check and the 3D disc. */
  readonly plateSize?: number
  /** DF221: Z's far side (the bottom) is marked in the work area. */
  readonly zCalibrated: boolean
}

const length = (v: unknown): number | undefined => {
  const dto = QuantityDtoSchema.safeParse(v)
  if (!dto.success) return undefined
  const q = Quantity.fromDTO(dto.data)
  return q.isOk() && q.unwrap().kind === 'length' ? q.unwrap().canonical : undefined
}

/** A machine values DTO's setter spot (mm), if both coordinates read. */
export function toolSetterOfValues(values: unknown): readonly [number, number] | undefined {
  const t = (values as { toolSetter?: { x?: unknown; y?: unknown } } | undefined)?.toolSetter
  const x = length(t?.x)
  const y = length(t?.y)
  return x === undefined || y === undefined ? undefined : [x, y]
}

/**
 * The machine's tool setter: the library machine the plan's copy came from (the shop's, as the
 * command reads it), else the copy; without a plan the chosen library machine. Undefined: no spot.
 */
export function machineToolSetter(
  plan: PlanDTO | undefined,
  machines: Machines,
  machineId: string | undefined,
): MachineToolSetter | undefined {
  const copy = plan?.snapshots.find((x) => x.id === plan.machine)
  const lib = machines?.find((x) => x.id === (plan === undefined ? machineId : copy?.libraryItemId))
  const values =
    lib !== undefined && toolSetterOfValues(lib) !== undefined ? lib : (copy?.values ?? lib)
  const spot = toolSetterOfValues(values)
  if (spot === undefined) return undefined
  const v = values as { toolChange?: { z?: unknown }; probePlateSize?: unknown } | undefined
  const z = length(v?.toolChange?.z)
  const size = length(v?.probePlateSize)
  // DF221: the work area is the shop's measurement (the library machine's first)
  const marks = workAreaOfValues(lib ?? values).marks
  return {
    spot,
    ...(z === undefined ? {} : { toolChangeZ: z }),
    ...(size === undefined || size <= 0 ? {} : { plateSize: size }),
    zCalibrated: marks.z?.min !== undefined,
  }
}

/** The moves of one setter button: to the setter, the probe column, back. */
export interface SetterPlan {
  /** The jogs to the setter spot at the tool-change height (empty: already there). */
  readonly to: readonly GoToStep[]
  /** The height the probe starts from (machine Z). */
  readonly height: number
  /**
   * The lowest machine Z the seek may reach (the probe column's end); undefined: no envelope yet
   * and no setter contact (the host still bounds the seek by the travel).
   */
  readonly bottom: number | undefined
  /** The probe column as a step (for the workholding guard and the 3D path); with `bottom`. */
  readonly column: GoToStep | undefined
  /** The machine X/Y the return goes back to. */
  readonly back: readonly [number, number]
}

/** The lowest machine Z of the travel cut to the marked work area (mm). */
export function zFloor(envelope: MoveLimits | undefined): number | undefined {
  if (envelope === undefined) return undefined
  const bottom = travelRange(envelope, 2)[0]
  const area = envelope.workArea?.min[2]
  return area === undefined ? bottom : Math.max(bottom, area)
}

/**
 * The moves from the machine position `from` to the setter, the probe column (to the seek bound:
 * the travel and work area, then 30 mm below the lowest setter contact, RQ4) and the point to
 * return to (where the move started, RQ6). Err: a step leaves the travel or the work area.
 */
export function setterPlan(p: {
  readonly from: Vec3
  readonly spot: readonly [number, number]
  readonly toolChangeZ: number | undefined
  readonly envelope: MoveLimits | undefined
  readonly lowestContact: number | undefined
}): { ok: true; plan: SetterPlan } | { ok: false; error: AppErrorData } {
  const top = machineTopZ(p.envelope)
  const moves = setterMoves({
    from: p.from,
    to: p.spot,
    toolChangeZ: p.toolChangeZ ?? top,
    top,
    envelope: p.envelope,
  })
  if (moves.isErr()) return { ok: false, error: moves.unwrapErr().toJSON() }
  const to = moves.unwrap()
  const height = to.length === 0 ? p.from[2] : to[to.length - 1]!.to[2]
  const floor = zFloor(p.envelope)
  const bottom = setterSeekBottom({
    z: height,
    bound: floor === undefined ? Infinity : Math.max(0, height - floor),
    lowestContact: p.lowestContact,
  })
  const known = Number.isFinite(bottom) ? bottom : undefined
  return {
    ok: true,
    plan: {
      to,
      height,
      bottom: known,
      column: known === undefined ? undefined : { to: [p.spot[0], p.spot[1], known], axis: 'z' },
      back: [p.from[0], p.from[1]],
    },
  }
}

/** Why the status's reference cannot be used now (undefined: usable or none). */
export function referenceStale(
  status: Pick<RunStatus, 'toolSetter' | 'job'>,
): SetterStale | undefined {
  const r = status.toolSetter
  if (r === undefined) return undefined
  if (r.stale !== undefined) return r.stale
  // the host's reasons are in `stale`; a run of another setup is compared here (as `setterStale`)
  const now = status.job?.plan?.setupId
  return r.setupId !== undefined && now !== undefined && r.setupId !== now
    ? 'setupChanged'
    : undefined
}

/**
 * TS3 (RQ5 (a)): the kept reference on offer: main offers it while the connection has none and
 * G54 Z is unchanged (`keptToolSetter`); not during a run of another setup (it belongs to its own).
 */
export function keptOffer(
  status: Pick<RunStatus, 'toolSetter' | 'keptToolSetter' | 'job'>,
): RunStatus['keptToolSetter'] {
  const k = status.toolSetter === undefined ? status.keptToolSetter : undefined
  if (k === undefined) return undefined
  return referenceStale({ ...status, toolSetter: k }) === undefined ? k : undefined
}

/**
 * `setterOnStock` at the live zero: the setup's stock footprint (work coordinates from its zero,
 * `PlanStock`) moved by G54 X/Y; false when G54 X/Y were never set.
 */
export function plateOnStock(p: {
  readonly spot: readonly [number, number]
  readonly plateSize: number | undefined
  readonly stock: PlanStock | undefined
  readonly status: Pick<RunStatus, 'workZero' | 'workZeroSet'>
}): boolean {
  const { stock, status } = p
  if (stock === undefined) return false
  const set = status.workZeroSet === true || status.workZero[0] !== 0 || status.workZero[1] !== 0
  if (!set) return false
  const x0 = status.workZero[0] - stock.zero[0]
  const y0 = status.workZero[1] - stock.zero[1]
  return setterOnStock({
    spot: p.spot,
    plateSize: p.plateSize,
    stock: { min: [x0, y0], max: [x0 + stock.length, y0 + stock.width] },
  })
}
