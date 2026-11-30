/**
 * GRBL 1.1 machine coordinates. Default build: the travel spans `[−$13x, 0]` per axis whatever the
 * homing direction; `$23` decides where `$H` leaves the machine. A build with
 * HOMING_FORCE_SET_ORIGIN (`$I`'s `[OPT:…Z…]`, hardening DF174) sets MPos 0 at the pulled-off
 * home position: an axis homing to + still spans `[−$13x, 0]`, one homing to − spans `[0, $13x]`.
 * Pure; shared by the virtual machine, the host's jog check, the run checks and the run scene.
 * Doc: docs/architecture/grbl.md#homing-and-machine-coordinates,
 * docs/modes/run.md#machine-coordinates-and-the-homing-corner-df33
 */
import type { HomingCorner } from '../../library/machine.dto'
import { hasBuildOption, type BuildOptions } from './status'

type V3 = readonly [number, number, number]

/** What the controller enforces, from its `$$` (`$130–$132`, `$23`, `$27`, `$20`) and `$I`. */
export interface Envelope {
  /** mm, > 0 per axis. */
  readonly travel: V3
  /** `$23`: bit 0 X, bit 1 Y, bit 2 Z; a set bit homes towards −. */
  readonly homingMask: number
  /** `$27`, mm. */
  readonly pullOff: number
  /** `$20`. */
  readonly softLimits: boolean
  /**
   * DF174: built with HOMING_FORCE_SET_ORIGIN (`[OPT:]` letter `Z`): MPos 0 after `$H` on every
   * axis; absent = the default build.
   */
  readonly forcedOrigin?: boolean | undefined
}

/** What decides the machine frame: the travel, the homing directions and the build. */
export type TravelFrame = Pick<Envelope, 'travel'> &
  Partial<Pick<Envelope, 'homingMask' | 'forcedOrigin'>>

/** Just the frame of an envelope (or the status's `envelope`), to spread into a check's input. */
export function travelFrame(e: TravelFrame): {
  travel: V3
  homingMask: number
  forcedOrigin?: true
} {
  return {
    travel: e.travel,
    homingMask: e.homingMask ?? 0,
    ...(e.forcedOrigin === true ? { forcedOrigin: true as const } : {}),
  }
}

/** `$23` of a homing corner (Z always homes up). */
export function homingMaskOf(corner: HomingCorner): number {
  return (corner.endsWith('Left') ? 1 : 0) | (corner.startsWith('front') ? 2 : 0)
}

/** True when axis `i` homes towards its negative end. */
export const homesNegative = (mask: number, i: number): boolean => ((mask >> i) & 1) === 1

/**
 * The span of axis `i` in MPos (mm) as GRBL's soft limits have it (`system_check_travel_limits`):
 * `[−travel, 0]`, but `[0, travel]` on an axis homing to − of a forced-origin build.
 */
export function travelRange(e: TravelFrame, i: number): readonly [number, number] {
  const t = e.travel[i]!
  return e.forcedOrigin === true && homesNegative(e.homingMask ?? 0, i) ? [0, t] : [-t, 0]
}

/** The travel as a box (MPos, mm). */
export function travelBox(e: TravelFrame): { readonly min: V3; readonly max: V3 } {
  const r = [0, 1, 2].map((i) => travelRange(e, i))
  return { min: [r[0]![0], r[1]![0], r[2]![0]], max: [r[0]![1], r[1]![1], r[2]![1]] }
}

/**
 * How far `$H` leaves an axis inside its travel's end on the switch side (mm): the pull-off, 0 on
 * a forced-origin build (the travel is measured from the pulled-off point).
 */
export function homedInset(e: Pick<Envelope, 'pullOff' | 'forcedOrigin'>): number {
  return e.forcedOrigin === true ? 0 : e.pullOff
}

/**
 * Switch position (MPos) of axis `i`: 0 for + homing, −travel for − homing; on a forced-origin
 * build the pull-off beyond the travel's end (+pull-off, −pull-off).
 */
export function switchAt(e: TravelFrame & Partial<Pick<Envelope, 'pullOff'>>, i: number): number {
  const neg = homesNegative(e.homingMask ?? 0, i)
  if (e.forcedOrigin === true) return neg ? -(e.pullOff ?? 1) : (e.pullOff ?? 1)
  return neg ? -e.travel[i]! : 0
}

/**
 * MPos after `$H` per GRBL limits_go_home(): −pull-off, or −travel + pull-off on a − axis; 0 on a
 * forced-origin build.
 */
export function homedPosition(e: Omit<Envelope, 'softLimits'>): [number, number, number] {
  const at = (i: number) => {
    if (e.forcedOrigin === true) return 0
    return homesNegative(e.homingMask, i) ? -e.travel[i]! + e.pullOff : -e.pullOff
  }
  return [at(0), at(1), at(2)]
}

/**
 * The envelope from `$$` values by number and `$I`'s build options; undefined without a positive
 * travel on each axis.
 */
export function envelopeOf(
  settings: Readonly<Record<string, number>>,
  build?: BuildOptions | undefined,
): Envelope | undefined {
  const t = [settings['130'], settings['131'], settings['132']]
  if (t.some((v) => v === undefined || !(v > 0))) return undefined
  return {
    travel: [t[0]!, t[1]!, t[2]!],
    homingMask: Math.trunc(settings['23'] ?? 0) & 7,
    pullOff: settings['27'] ?? 1,
    softLimits: (settings['20'] ?? 0) !== 0,
    ...(hasBuildOption(build, 'Z') ? { forcedOrigin: true } : {}),
  }
}

export interface TravelViolation {
  readonly axis: 'x' | 'y' | 'z'
  /** MPos the move would end at, mm. */
  readonly target: number
  readonly min: number
  readonly max: number
}

/** First axis of `target` (MPos) outside the travel (`travelRange`), with GRBL's µm slack. */
export function travelViolation(frame: TravelFrame, target: V3): TravelViolation | undefined {
  for (let i = 0; i < 3; i++) {
    const v = target[i]!
    const [min, max] = travelRange(frame, i)
    if (v > max + 1e-6 || v < min - 1e-6)
      return { axis: (['x', 'y', 'z'] as const)[i]!, target: v, min, max }
  }
  return undefined
}
