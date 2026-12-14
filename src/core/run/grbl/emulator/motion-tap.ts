/**
 * The motion tap: the virtual machine's executed motion as straight segments, for the simulated
 * stock (hardening DF227 SM2). Doc: docs/modes/run-simulation.md#the-sweep and
 * docs/architecture/grbl.md#motion-tap-df227-sm2
 *
 * A segment is what the machine really moved: after overrides, cut short where a feed hold, a jog
 * cancel, a probe contact, a soft reset or an alarm stopped it. Arcs arrive as GRBL's `$12` chords.
 */
import type { LaserMode } from './laser'
import type { Vec3 } from './planner'

/** What moved the machine: a program's `G0` (`rapid`) or `G1`–`G3` (`feed`), `$J=`, `G38.x`, `$H`. */
export const MOTION_KINDS = ['feed', 'rapid', 'jog', 'probe', 'homing'] as const
export type MotionKind = (typeof MOTION_KINDS)[number]

export interface MotionSegment {
  /** Reported MPos, mm (the machine frame of the status reports). */
  readonly from: Vec3
  readonly to: Vec3
  /** The emulator's clock, ms. */
  readonly t0: number
  readonly t1: number
  readonly kind: MotionKind
  /** A `G0` (kind `rapid`): moving at the rapid rate, the cut a finding when it touches material. */
  readonly rapid: boolean
  /** The spindle turned while the segment ran (not stopped, suspended by a door or overridden off). */
  readonly spindleOn: boolean
  /** The rpm it ran at (after the override and `$30`/`$31`); 0 when off. */
  readonly spindleRpm: number
  /** The modal `T` word of the line that moved (GRBL accepts and ignores it; 0 until one comes). */
  readonly tool: number
  /**
   * Physical tool tip − reported position (mm): the homing scatter and lost steps (RV8) and,
   * in Z, minus the bit's extra length (`setToolLength`, DF172). The tip is `to + tipOffset`.
   */
  readonly tipOffset: Vec3
  /**
   * The segment ends before its block's end: stopped there (a hold, a jog cancel, a probe contact,
   * a reset, an alarm), or a live flush (`flushMotion`) while the block still runs.
   */
  readonly partial: boolean
  /**
   * DF227 SM5: a probe's travel past its contact (the deceleration after the latch); the stock
   * simulation does not cut it (the plate's spring, the clip's give absorb it).
   */
  readonly overtravel?: true
  /**
   * DF234 LZ1, only in laser mode (`$32=1`): the output while the segment ran. `spindleOn` and
   * `spindleRpm` then say whether it was on at all, and its peak.
   */
  readonly laser?: LaserPower
}

/** In laser mode the output drives the laser, not the spindle: a tool in the stock is a crash. */
export const spindleTurns = (s: Pick<MotionSegment, 'spindleOn' | 'laser'>): boolean =>
  s.spindleOn && s.laser === undefined

/** All in `S` units, 0 in a rapid, probe or homing segment; `mean` and `peak` after the override and `$31..$30`. */
export interface LaserPower {
  readonly mode: LaserMode
  /** As programmed. */
  readonly s: number
  /** Over time: `mean` × (`t1` − `t0`) is the segment's energy, whatever its speed profile. */
  readonly mean: number
  readonly peak: number
}

/** Called synchronously, in the emulator's clock order, once per executed segment. */
export type MotionTap = (segment: MotionSegment) => void
