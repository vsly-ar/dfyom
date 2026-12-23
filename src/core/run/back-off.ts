/**
 * Hardening DF143: "Unlock and back off" after a limit switch hit while jogging (every user since
 * DF173 G2); DF173 G4/G8: which end of its axis a pressed limit switch is at; DF214: which of the
 * queued jogs was running when the switch closed, and away from a switch's known end.
 * Which way and how far to jog off the switch. Pure; the machine host runs the sequence.
 * Doc: docs/modes/run-machine.md#unlock-and-back-off-df143, #after-a-hard-limit-df134
 */
import { fail, Ok, type AppResult } from '../../shared/result'
import { limitSwitches } from './grbl/status'
import type { Vec3 } from '../toolpath/model'
import { homesNegative, travelRange, type TravelFrame } from './grbl/envelope'

/** Back-off distance (mm) the setting offers by default, and its range. */
export const BACK_OFF_DEFAULT_MM = 3
export const BACK_OFF_MIN_MM = 0.5
export const BACK_OFF_MAX_MM = 10
/** Feed (mm/min) of the back-off jog: slow, so a switch released on the way stops it gently. */
export const BACK_OFF_FEED = 300
/** Jogs are refused from the back-off's start for at least this long (ms, wall time). */
export const BACK_OFF_QUIET_MS = 3000
/** A hard limit within this long (ms) after a jog was sent counts as hit by that jog. */
export const JOG_ALARM_WINDOW_MS = 500

/** −1, 0 or +1 per axis: the direction of a jog. */
export type JogDirection = readonly [-1 | 0 | 1, -1 | 0 | 1, -1 | 0 | 1]

/** The direction of a jog `by` (relative) or from `from` to `to` (machine coordinates). */
export function jogDirection(v: Vec3, from?: Vec3): JogDirection {
  const sign = (d: number): -1 | 0 | 1 => (Math.abs(d) < 1e-9 ? 0 : d > 0 ? 1 : -1)
  const d = (i: 0 | 1 | 2) => sign(v[i] - (from?.[i] ?? 0))
  return [d(0), d(1), d(2)]
}

/** DF214: a jog the host queued (machine coordinates, mm): where it starts and ends, its way. */
export interface QueuedJog {
  readonly from: Vec3
  readonly to: Vec3
  readonly dir: JogDirection
  /** DF1220: how long it takes, ms. */
  readonly ms: number
}

/** Distance (mm) from `p` to the segment `a`–`b`. */
function segmentDistance(p: Vec3, a: Vec3, b: Vec3): number {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const len2 = d[0]! ** 2 + d[1]! ** 2 + d[2]! ** 2
  const t =
    len2 === 0
      ? 0
      : Math.max(
          0,
          Math.min(
            1,
            ((p[0] - a[0]) * d[0]! + (p[1] - a[1]) * d[1]! + (p[2] - a[2]) * d[2]!) / len2,
          ),
        )
  return Math.hypot(p[0] - a[0] - t * d[0]!, p[1] - a[1] - t * d[1]!, p[2] - a[2] - t * d[2]!)
}

/**
 * DF214: the direction of the jog that was running at `at` (the last reported MPos) among the
 * jogs queued one after the other (a Go to's Z up, X/Y, Z down): the one whose segment is nearest
 * `at`, the later one at a joint (within 0.001 mm). One jog: that one; none, or several with the
 * position unknown: undefined (the caller falls back to the last jog sent).
 */
export function runningJog(
  queue: readonly QueuedJog[],
  at: Vec3 | undefined,
): JogDirection | undefined {
  if (queue.length === 1) return queue[0]!.dir
  if (queue.length === 0 || at === undefined) return undefined
  let best: QueuedJog | undefined
  let bestD = Infinity
  for (const q of queue) {
    const d = segmentDistance(at, q.from, q.to)
    if (d <= bestD + 1e-3) {
      best = q
      bestD = Math.min(d, bestD)
    }
  }
  return best?.dir
}

/**
 * The relative move (mm) off the switch: on each pressed limit switch's axis (`Pn:`), against the
 * running jog's direction there, or (DF214) away from the switch's known end (`ends`, DF173 G4)
 * on an axis the jog did not move; without one reported, on each axis the running jog moved,
 * against it. A pressed switch on an axis the jog did not move whose end is unknown is refused
 * (never guessed).
 */
export function backOffMove(
  last: JogDirection,
  pins: string | undefined,
  distance: number,
  where = 'backOffMove',
  ends?: SwitchEnds | undefined,
): AppResult<Vec3> {
  const pressed = limitSwitches(pins).map((a) => ({ X: 0, Y: 1, Z: 2 })[a] as 0 | 1 | 2)
  // the running jog's way first (a switch closes ahead of the motion); a known end only on an axis
  // the jog did not move
  const away = (i: 0 | 1 | 2): number => {
    if (last[i] !== 0) return -last[i]
    const end = pressed.includes(i) ? ends?.['XYZ'[i] as 'X' | 'Y' | 'Z'] : undefined
    return end === undefined ? 0 : -end
  }
  const axes = pressed.length > 0 ? pressed : ([0, 1, 2] as const).filter((i) => last[i] !== 0)
  const unknown = axes.filter((i) => away(i) === 0)
  if (axes.length === 0 || unknown.length > 0) {
    const names = unknown.map((i) => 'XYZ'[i]).join(', ')
    const message =
      axes.length === 0
        ? 'the last jog moved no axis: jog off the switch by hand'
        : `the ${names} limit switch is pressed but the last jog did not move ${names}: jog it off by hand`
    return fail('run.state', message, {
      where,
      data: { pins: pins ?? '' },
      issues: [{ path: [], rule: 'backOffDirection', message }],
    })
  }
  const move: [number, number, number] = [0, 0, 0]
  for (const i of axes) move[i] = away(i) * distance
  return Ok(move)
}

// ── Which end a pressed limit switch is at (hardening DF173 G4, G8) ─────────────────────────

/** The positive (+1) or negative (−1) end of an axis. */
export type AxisEnd = 1 | -1

/** Pressed limit switches by axis letter, with the end each is at when known. */
export type SwitchEnds = Readonly<Partial<Record<'X' | 'Y' | 'Z', AxisEnd>>>

/** Within this (mm) of a travel end, a homed machine's pressed switch on that axis is that end's. */
export const NEAR_END_MM = 10

/** The end axis `i` homes to: + unless its `$23` bit is set. */
export const homeEnd = (homingMask: number, i: number): AxisEnd =>
  homesNegative(homingMask, i) ? -1 : 1

/**
 * The end of axis `i` a switch that just closed is at, from the evidence (the machine may have
 * switches at both ends of an axis, wired to one pin, so `Pn:` alone does not say): homed (also
 * unverified) and within `NEAR_END_MM` of a travel end → that end; else the direction the axis
 * moved when it closed (the jog that ran onto it); else unknown.
 */
export function pressedEnd(
  i: 0 | 1 | 2,
  evidence: {
    readonly homed: boolean
    readonly mpos?: Vec3 | undefined
    readonly frame?: TravelFrame | undefined
    readonly moving?: JogDirection | undefined
  },
): AxisEnd | undefined {
  const { homed, mpos, frame, moving } = evidence
  if (homed && mpos !== undefined && frame !== undefined) {
    const [lo, hi] = travelRange(frame, i)
    if (mpos[i] >= hi - NEAR_END_MM) return 1
    if (mpos[i] <= lo + NEAR_END_MM) return -1
  }
  const d = moving?.[i]
  return d === 1 || d === -1 ? d : undefined
}

/**
 * DF173 G4: whether `$H` may start with these switches pressed: every pressed one is known to be
 * at its axis's homing end (GRBL then ends the approach at once, pulls off and locates). A switch
 * at the far end, or one whose end is unknown, keeps the DF134 refusal: homing would take it for
 * home and pull off into the far end.
 */
export function homeFromPressed(
  pins: string | undefined,
  ends: SwitchEnds | undefined,
  homingMask: number,
): boolean {
  return limitSwitches(pins).every((a) => ends?.[a] === homeEnd(homingMask, 'XYZ'.indexOf(a)))
}

/**
 * DF173 G8: the first axis on which a jog in direction `dir` would drive further into a pressed
 * switch at a known end (after `$X` GRBL raises nothing while the motor pushes into the stop), or
 * undefined. A switch whose end is unknown blocks nothing (it may be either end).
 */
export function jogIntoSwitch(
  dir: JogDirection,
  pins: string | undefined,
  ends: SwitchEnds | undefined,
): { readonly axis: 'X' | 'Y' | 'Z'; readonly end: AxisEnd } | undefined {
  for (const a of limitSwitches(pins)) {
    const end = ends?.[a]
    if (end !== undefined && dir['XYZ'.indexOf(a) as 0 | 1 | 2] === end) return { axis: a, end }
  }
  return undefined
}
