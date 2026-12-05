// Numbers in the CNC views' display unit (the project's or the library's): lengths in mm or
// inches, feeds in mm/min or in/min (docs/conventions/info-tips.md#adoption).
import type { UnitSystem } from '../../../core/project/document'
import { explainMessages as m } from '../messages/explain'

const INCH = 25.4

/** A length (mm) in `units`: mm to 2 decimals, inches to 3; no trailing zeros. */
export const len = (mm: number, units: UnitSystem): string =>
  units === 'inch' ? m.num(mm / INCH, 3) : m.num(mm, 2)

/** A feed (mm/min) in `units`: mm/min whole, in/min to 1 decimal. */
export const feed = (mmMin: number, units: UnitSystem): string =>
  units === 'inch' ? m.num(mmMin / INCH, 1) : m.num(mmMin, 0)

export const lenUnit = (units: UnitSystem): string => m.units[units]
export const feedUnit = (units: UnitSystem): string => m.units.feed[units]

/** Ease in and out on 0–1. */
export const ease = (t: number): number => {
  const c = Math.min(1, Math.max(0, t))
  return c * c * (3 - 2 * c)
}

/** Where `t` is within [a, b], 0–1 (clamped). */
export const within = (t: number, a: number, b: number): number =>
  b <= a ? (t >= b ? 1 : 0) : Math.min(1, Math.max(0, (t - a) / (b - a)))

export const mix = (a: number, b: number, k: number): number => a + (b - a) * k
