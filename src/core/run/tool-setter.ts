/**
 * Hardening DF172 R2: re-zero on the tool setter. The touch plate lies at a fixed machine X/Y off
 * the stock (the machine's `toolSetter` spot); once per setup, with Z zeroed on the stock, the tool
 * in the spindle is probed there and the **setter height** `h = c − (g − ℓ)` is kept (the contact's
 * Z in the setup frame, stock top = 0: independent of the tool and of the plate's thickness). A
 * later tool is probed there too and G54 Z is set to `c′ − h + s` for the tool run's reference
 * level `s`. Here: the arithmetic, when a kept reference is stale, the seek bound and the moves to
 * and from the setter (Go to's safe order in machine coordinates). Pure; the host and the Run
 * dialogs use it. Doc: docs/modes/run-tool-setter-outline.md#r2--re-zero-on-the-tool-setter
 */
import { fail, Ok, type AppResult } from '../../shared/result'
import { goToMoves, machineTopZ, type GoToStep, type MoveLimits, type Vec3 } from './goto'

/** A Check that reads the setter within this (mm) of the kept height refreshes it silently. */
export const SETTER_DRIFT_MM = 0.05
/** The setter command probes only within this (mm, X/Y) of the setter spot (`notAtSetter`). */
export const SETTER_SPOT_TOLERANCE_MM = 0.5
/**
 * RQ4 (a): after a first contact a setter seek goes at most this far (mm) below the lowest contact
 * of the connection (a tool up to 30 mm shorter than any measured); a contact more than this far
 * above it is implausible (another probe on the input, e.g. an offset 3D probe below the bit).
 */
export const SETTER_SEEK_BELOW_MM = 30
export const SETTER_IMPLAUSIBLE_ABOVE_MM = 30
/** Two work zeros (G54 Z − zero level) within this (mm) are the same (`$#` has 3 decimals). */
const SAME_ZERO_MM = 1e-4

/** Why a kept setter reference can no longer be used (docs § The reference and when it is stale). */
export type SetterStale = 'zeroChanged' | 'setupChanged' | 'drift'
export const SETTER_STALE_REASONS = ['zeroChanged', 'setupChanged', 'drift'] as const

/**
 * The setter reference the host keeps per connection: `height` (mm, setup frame), the work zero it
 * agrees with (`zeroKey` = G54 Z − zero level, machine mm, as after the measure or the last setter
 * re-zero), the plan setup it was measured in (absent outside a plan run), when (epoch ms), and a
 * stale mark a failed Check set.
 */
export interface SetterReference {
  readonly height: number
  readonly zeroKey: number
  readonly setupId?: string | undefined
  readonly measuredAt: number
  readonly stale?: 'drift' | undefined
}

/** `g − ℓ`: the machine Z of the stock top under the current work zero (DF69's level `ℓ`). */
export function zeroKeyOf(workZeroZ: number, zeroLevel: number): number {
  return workZeroZ - zeroLevel
}

/** The setter height `h = c − (g − ℓ)` (mm, setup frame) of a contact at machine Z `contact`. */
export function setterHeight(p: {
  readonly contact: number
  readonly workZeroZ: number
  readonly zeroLevel: number
}): number {
  return p.contact - zeroKeyOf(p.workZeroZ, p.zeroLevel)
}

/**
 * The G54 Z (machine mm) of a setter re-zero: `c′ − h + s`, so Z 0 lies on the surface at level
 * `s` (0 = the stock top, < 0 a lower Z reference surface, DF69) for the tool now in the spindle.
 */
export function setterRezeroZ(p: {
  readonly contact: number
  readonly height: number
  readonly level: number
}): number {
  return p.contact - p.height + p.level
}

/**
 * Whether the kept reference is stale now, and why: a failed Check (`drift`), G54 Z written by
 * anything but a setter re-zero (`zeroChanged`: Set Z zero, Probe Z, a quick slot, "Restore work
 * zero", a setup's G54), or a plan run of another setup (`setupChanged`; a reference measured
 * outside a run belongs to the connection). Undefined: usable.
 */
export function setterStale(
  ref: SetterReference,
  now: {
    readonly workZeroZ: number
    readonly zeroLevel: number
    readonly setupId?: string | undefined
  },
): SetterStale | undefined {
  if (ref.stale !== undefined) return ref.stale
  if (Math.abs(zeroKeyOf(now.workZeroZ, now.zeroLevel) - ref.zeroKey) > SAME_ZERO_MM)
    return 'zeroChanged'
  if (ref.setupId !== undefined && now.setupId !== undefined && ref.setupId !== now.setupId)
    return 'setupChanged'
  return undefined
}

/** A Check's verdict: how far the new height is off the kept one (mm) and whether it is within 0.05. */
export function setterCheck(
  ref: SetterReference,
  height: number,
): { readonly drift: number; readonly ok: boolean } {
  const drift = Math.abs(height - ref.height)
  return { drift, ok: drift <= SETTER_DRIFT_MM + 1e-9 }
}

/**
 * RQ4 (a): how far (mm) a setter seek may go down from machine Z `z`: DF170's distance (`bound`:
 * homed, to the bottom of the Z travel; the probe runner cuts it further to the work area and 1 mm
 * above a known bed), and after a first contact at most 30 mm below the lowest one. ≥ 0.
 */
export function setterSeekDistance(p: {
  readonly z: number
  readonly bound: number
  readonly lowestContact?: number | undefined
}): number {
  const later =
    p.lowestContact === undefined ? Infinity : p.z - (p.lowestContact - SETTER_SEEK_BELOW_MM)
  return Math.max(0, Math.min(p.bound, later))
}

/** The lowest machine Z a setter seek from `z` may reach (the confirmation's "at most to Z …"). */
export function setterSeekBottom(p: Parameters<typeof setterSeekDistance>[0]): number {
  return p.z - setterSeekDistance(p)
}

/** False when a contact lies more than 30 mm above the lowest setter contact (another probe). */
export function setterContactPlausible(
  contact: number,
  lowestContact: number | undefined,
): boolean {
  return lowestContact === undefined || contact <= lowestContact + SETTER_IMPLAUSIBLE_ABOVE_MM
}

/** Whether machine X/Y `at` is over the setter spot (within 0.5 mm). */
export function atSetter(
  at: readonly [number, number] | Vec3,
  spot: readonly [number, number],
): boolean {
  return Math.hypot(at[0] - spot[0], at[1] - spot[1]) <= SETTER_SPOT_TOLERANCE_MM
}

/**
 * `setterOnStock`: the plate around the spot (`plateSize` / 2, 0 unknown) overlaps the stock's
 * footprint (machine X/Y at the live zero): the plate on the stock is not a setter.
 */
export function setterOnStock(p: {
  readonly spot: readonly [number, number]
  readonly plateSize?: number | undefined
  readonly stock: {
    readonly min: readonly [number, number]
    readonly max: readonly [number, number]
  }
}): boolean {
  const r = (p.plateSize ?? 0) / 2
  const [x, y] = p.spot
  return (
    x + r > p.stock.min[0] &&
    x - r < p.stock.max[0] &&
    y + r > p.stock.min[1] &&
    y - r < p.stock.max[1]
  )
}

/**
 * The jogs to the setter spot, or back from it to where the wait began (`to`, machine X/Y): up to
 * the tool-change height first when lower (`toolChangeZ`, `Machine.toolChangeAt()`, never above the
 * machine top: 0 on a forced-origin build, −pull-off on the default one), then X/Y at that height.
 * Z never moves down (the probe starts from there; the program's own `G0 Z` follows the return).
 * Each step's end is checked against the travel and the work area (`run.travel`, Go to's data).
 */
export function setterMoves(p: {
  /** The machine position (MPos), mm. */
  readonly from: Vec3
  readonly to: readonly [number, number]
  readonly toolChangeZ: number
  /** The machine top while homed (`machineTopZ`); absent = from the envelope. */
  readonly top?: number | undefined
  readonly envelope?: MoveLimits | undefined
}): AppResult<GoToStep[]> {
  const top = p.top ?? machineTopZ(p.envelope)
  const height = Math.max(p.from[2], Math.min(p.toolChangeZ, top))
  return goToMoves({
    from: p.from,
    wco: [0, 0, 0],
    target: [p.to[0], p.to[1], height],
    frame: 'machine',
    mode: 'absolute',
    safeZ: height,
    lift: 'none',
    top,
    envelope: p.envelope,
  }).mapErr((e) => e.withContext('setterMoves', { to: [...p.to], height }))
}

/**
 * The setter re-zero's refusal when no usable reference exists: none measured, or stale (the
 * reason in words for the navigator and the dialog).
 */
export function setterUnusable(
  ref: SetterReference | undefined,
  stale: SetterStale | undefined,
): AppResult<never> | undefined {
  const where = 'toolSetter'
  if (ref === undefined)
    return fail('run.state', 'no tool setter reference: measure one with Z zeroed on the stock', {
      where,
      issues: [{ path: ['step'], rule: 'noSetterReference', message: 'measure the reference' }],
    })
  if (stale === undefined) return undefined
  const message = {
    zeroChanged:
      'Z zero changed after the setter reference was measured: measure the reference again',
    setupChanged: 'the setter reference belongs to another setup: measure it again',
    drift: 'the setter read off the reference (has the plate moved?): measure the reference again',
  }[stale]
  return fail('run.state', message, {
    where,
    issues: [{ path: ['step'], rule: 'staleSetterReference', message: stale }],
  })
}

/**
 * Hardening DF172 TS3 (RQ5 (a)): the setter reference kept beyond its connection, in main's
 * machine client and the run journal: the host's reference as last seen usable (`height`, setup,
 * time, the lowest contact the seek bound counts from) and the G54 Z it agreed with (machine mm).
 * After a reconnect, a re-home or in recovery it is **offered**, never used by itself, while G54 Z
 * is unchanged; "Use" hands it to the new connection's host (`probeSetter` step `restore`).
 * Doc: docs/modes/run-tool-setter-outline.md#implementation-notes-ts3
 */
export interface KeptSetter {
  readonly height: number
  readonly setupId?: string
  readonly measuredAt: number
  readonly lowestContact?: number
  readonly workZeroZ: number
}

/** The host status fields the kept reference follows. */
export interface SetterStatusView {
  readonly toolSetter?:
    | {
        readonly height: number
        readonly setupId?: string | undefined
        readonly measuredAt: number
        readonly stale?: SetterStale | undefined
        readonly lowestContact?: number | undefined
      }
    | undefined
  readonly workZero: readonly [number, number, number]
}

/**
 * The kept reference after a host status: the host's usable reference with the G54 Z it agrees
 * with; nothing once it turned stale; nothing once it went away on a connection that had it
 * (`seen`: Clear); else the one kept before (a new connection has none until "Use").
 */
export function keepSetter(
  kept: KeptSetter | undefined,
  status: SetterStatusView,
  seen: boolean,
): KeptSetter | undefined {
  const ref = status.toolSetter
  if (ref === undefined) return seen ? undefined : kept
  if (ref.stale !== undefined) return undefined
  return {
    height: ref.height,
    ...(ref.setupId === undefined ? {} : { setupId: ref.setupId }),
    measuredAt: ref.measuredAt,
    ...(ref.lowestContact === undefined ? {} : { lowestContact: ref.lowestContact }),
    workZeroZ: status.workZero[2],
  }
}

/** Whether `kept` is offered now: the host has no reference and G54 Z is the one it agreed with. */
export function keptOffered(kept: KeptSetter | undefined, status: SetterStatusView): boolean {
  return (
    kept !== undefined &&
    status.toolSetter === undefined &&
    Math.abs(status.workZero[2] - kept.workZeroZ) <= SAME_ZERO_MM
  )
}

/**
 * The host's reference from a kept one on a connection whose G54 Z is `workZeroZ` (and zero level
 * `zeroLevel`): re-keyed to the zero now, which is the same G54 Z it agreed with. A G54 Z written
 * since is refused (`zeroChanged`): the stock or the zero may have moved.
 */
export function restoredSetter(
  kept: KeptSetter,
  now: { readonly workZeroZ: number; readonly zeroLevel: number },
): AppResult<SetterReference> {
  if (Math.abs(now.workZeroZ - kept.workZeroZ) > SAME_ZERO_MM)
    return fail('run.state', 'Z zero changed since the setter reference was kept: measure again', {
      where: 'toolSetter',
      data: { workZeroZ: now.workZeroZ, kept: kept.workZeroZ },
      issues: [{ path: ['kept'], rule: 'zeroChanged', message: 'Z zero changed' }],
    })
  return Ok({
    height: kept.height,
    zeroKey: zeroKeyOf(now.workZeroZ, now.zeroLevel),
    ...(kept.setupId === undefined ? {} : { setupId: kept.setupId }),
    measuredAt: kept.measuredAt,
  })
}
