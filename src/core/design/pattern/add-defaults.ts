/**
 * Hardening DF309 (UX audit 2026-12-08 #15): the margin and gap Add → Pattern sends, so a new
 * pattern starts modest instead of covering the whole face (241 cells and "Heavy pattern" on a
 * lid). The area is the face's middle half each way, but at least four default cells across where
 * the face less the default margin has room (a small face keeps a few cells, not one); the margin
 * is never below the default. The gap grows from its default until the default cell's lattice holds
 * at most `PATTERN_ADD_CELLS` cells. The command's own defaults (patterns.md § Model, what an agent
 * gets) are unchanged.
 * Doc: docs/modes/patterns.md#add-defaults-df309
 */
import type { UnitSystem } from '../../project/document'

/** The most cells a new pattern starts with (the estimate's upper bound). */
export const PATTERN_ADD_CELLS = 60

/** The default cell, gap and margin in mm (operation.ts `DEFAULTS`: 8 mm, 2, 5; 5/16", 1/16", 3/16"). */
const SIZES: Readonly<
  Record<UnitSystem, { cell: number; gap: number; margin: number; step: number }>
> = {
  mm: { cell: 8, gap: 2, margin: 5, step: 1 },
  inch: { cell: 7.9375, gap: 1.5875, margin: 4.7625, step: 1.5875 },
}

/** Upper bound of a staggered lattice's whole cells along one side of the area. */
function along(side: number, cell: number, pitch: number): number {
  return side < cell ? 0 : Math.floor((side - cell) / pitch + 1e-9) + 1
}

/** A length in steps as the unit system writes it ("12 mm"; inches in sixteenths: "1 1/4\""). */
function text(steps: number, units: UnitSystem): string {
  if (units === 'mm') return `${steps} mm`
  const whole = Math.floor(steps / 16)
  let num = steps % 16
  let den = 16
  while (num !== 0 && num % 2 === 0) {
    num /= 2
    den /= 2
  }
  const frac = num === 0 ? '' : `${num}/${den}`
  return `${whole === 0 ? frac || '0' : frac === '' ? whole : `${whole} ${frac}`}"`
}

/**
 * The `margin` and `spacing` of `design.pattern.add` for a face of `extent` (mm, along u and v)
 * with the default cell and staggered lattice.
 */
export function patternAddArgs(
  extent: readonly [number, number],
  units: UnitSystem,
): { margin: [string, string]; spacing: { gap: string } } {
  const s = SIZES[units]
  // the middle half, but room for four cells across where the face has it
  const least = 3 * (s.cell + s.gap) + s.cell
  const marginSteps = extent.map((e) => {
    const side = Math.max(e / 2, Math.min(e - 2 * s.margin, least))
    return Math.max(Math.round(s.margin / s.step), Math.floor((e - side) / 2 / s.step + 1e-9))
  }) as [number, number]
  const area = extent.map((e, i) => e - 2 * marginSteps[i]! * s.step)
  let gapSteps = Math.round(s.gap / s.step)
  const count = (g: number) =>
    along(area[0]!, s.cell, s.cell + g * s.step) * along(area[1]!, s.cell, s.cell + g * s.step)
  while (count(gapSteps) > PATTERN_ADD_CELLS) gapSteps += 1
  return {
    margin: [text(marginSteps[0], units), text(marginSteps[1], units)],
    spacing: { gap: text(gapSteps, units) },
  }
}

/** The engraved pattern's default margin in mm (engraving.ts: 3 mm; 1/8" in inches). */
const ENGRAVING_MARGIN: Readonly<Record<UnitSystem, { margin: number; step: number }>> = {
  mm: { margin: 3, step: 1 },
  inch: { margin: 3.175, step: 1.5875 },
}

/**
 * Hardening DF350 (UX audit 2026-12-08 2 #2): the `margin` Add → Engraved pattern sends, DF309's
 * modest start for patterns: a quarter of the face's shorter side (the motif on the face's middle,
 * not over every other feature), never below the default margin; rounded down to 1 mm or 1/16".
 * One margin applies on every side (`design.engraving.add`), so the shorter side sets it. The
 * command's own default (3 mm, what an agent gets) is unchanged.
 * Doc: docs/modes/engraved-patterns.md#add-defaults-df350
 */
export function engravingAddArgs(
  extent: readonly [number, number],
  units: UnitSystem,
): { margin: string } {
  const s = ENGRAVING_MARGIN[units]
  const quarter = Math.min(extent[0], extent[1]) / 4
  const steps = Math.max(Math.round(s.margin / s.step), Math.floor(quarter / s.step + 1e-9))
  return { margin: text(steps, units) }
}
