/**
 * Laser mode (`$32=1`) of the virtual machine: the output of one planner block, GRBL 1.1h's rules.
 * Doc: docs/architecture/grbl.md#laser-mode-df234-lz1
 *
 * Pure functions in `S` units (what `$30`/`$31` count); speeds in mm/s, times in seconds.
 */
import type { Profile } from './profile'

/** The modal spindle state a block runs with: `M3` constant power, `M4` power by speed, `M5` off. */
export type LaserMode = 'M3' | 'M4' | 'M5'

/** A planner block's power: the modal state and the programmed `S` (0 in `G0` and probing). */
export interface LaserBlock {
  readonly mode: LaserMode
  readonly s: number
}

/** `$31` and `$30`. */
export interface OutputRange {
  readonly min: number
  readonly max: number
}

/** The output over a stretch of time: the integral (S · seconds) and the highest value. */
export interface PowerSpan {
  readonly area: number
  readonly peak: number
}

/** GRBL spindle_compute_pwm_value(): at least `$30` → `$30`; above 0 up to `$31` → `$31`; 0 is off. */
export function clampOutput(s: number, { min, max }: OutputRange): number {
  if (min >= max || s >= max) return max
  if (s <= min) return s === 0 ? 0 : min
  return s
}

/** The output before the clamp at `speed`: `M4` follows actual over programmed speed. */
export function rawPower(b: LaserBlock, speed: number, feed: number, override: number): number {
  // (a rapid before the first F has no programmed feed to compare with)
  if (b.mode === 'M5' || b.s === 0) return 0
  const s = (b.s * override) / 100
  return b.mode === 'M4' ? (s * speed) / feed : s
}

/**
 * The output from `t0` to `t1` (seconds into `profile`), exactly: the speed is linear within a
 * phase, so the power is, between the points where it meets the clamp. `raw` maps a speed to the
 * output before the clamp and must be linear in it.
 */
export function powerOver(
  profile: Profile,
  t0: number,
  t1: number,
  raw: (speed: number) => number,
  range: OutputRange,
): PowerSpan {
  let area = 0
  let peak = 0
  for (const ph of profile.phases) {
    const a = Math.max(t0, ph.t0) - ph.t0
    const b = Math.min(t1, ph.t0 + ph.dt) - ph.t0
    if (b <= a) continue
    const p0 = raw(ph.v0 + ph.a * a)
    const p1 = raw(ph.v0 + ph.a * b)
    const cuts = [range.min, range.max]
      .map((level) => (level - p0) / (p1 - p0))
      .filter((f) => f > 0 && f < 1)
      .sort((x, y) => x - y)
    let from = 0
    for (const to of [...cuts, 1]) {
      // linear between two cuts, so the middle is the mean; `clampOutput` jumps only at 0
      const mid = clampOutput(p0 + ((p1 - p0) * (from + to)) / 2, range)
      area += mid * (to - from) * (b - a)
      from = to
    }
    peak = Math.max(peak, clampOutput(p0, range), clampOutput(p1, range))
  }
  return { area, peak }
}
