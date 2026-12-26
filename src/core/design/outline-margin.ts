/**
 * The default margin between a part and the side of its stock, one rule for a new part, a split
 * piece and a stock sized to a model (alpha UXD-10, in place of PFQ4's 5 mm): the slot of the
 * part's outline and a frame beside it wide enough for tabs to hold on to.
 * Pure. Doc: docs/plans/proposal-stock-and-part.md#default-margin
 */
import type { UnitSystem } from '../project/document'

/**
 * The widest slot a new outline takes by itself (mm): the default one, or that of the fastest flat
 * end mill up to 1/4″ (`slot-time.ts`).
 */
export const OUTLINE_SLOT_MAX_MM = 6.35
/** The least width of the frame left beside the slot (mm). */
export const OUTLINE_FRAME_MM = 2

/** Margins are whole steps: 1 mm, 0.05″. */
const STEP_MM: Readonly<Record<UnitSystem, number>> = { mm: 1, inch: 1.27 }

/** The margin per side (mm) for an outline cut with a tool of `diameter` or less. */
export function outlineMargin(units: UnitSystem, diameter = 0): number {
  const step = STEP_MM[units]
  const least = Math.max(OUTLINE_SLOT_MAX_MM, diameter) + OUTLINE_FRAME_MM
  return +(Math.ceil(least / step - 1e-6) * step).toFixed(4)
}

/** `outlineMargin` as an entered length: "9 mm", "0.35″" (with the inch sign the parser takes). */
export const outlineMarginSource = (units: UnitSystem): string =>
  units === 'mm' ? `${outlineMargin('mm')} mm` : `${+(outlineMargin('inch') / 25.4).toFixed(2)}"`
