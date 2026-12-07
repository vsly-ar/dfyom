/**
 * Feeds levels (v0.7 PW11): how much of the machine's rigidity preset a pass uses. The rigidity
 * says what the frame can take, the level how much of it to use: conservative cuts shallower and
 * narrower first and never lowers the chip load; slightly aggressive deepens the cut and moves the
 * chip load up its range, never past the tool maker's data or the machine's limits.
 * Doc: docs/plans/proposal-plan-workbench.md#levels, docs/architecture/feeds-speeds.md#feeds-levels-pw11
 *
 * Invariants (tested in levels.test.ts): `normal` changes nothing; a level never lowers the chip
 * load (so never into rubbing); `rangePos ≤ 1`; a_p ≤ the row's `apSlot` at `rigidMill` and ≤ the
 * flute length; feed, rpm and power stay within the machine (the calculator's clamps and power fit).
 */

import type { FeedsLevel } from '../library/machine.dto'

/** The four levels, from the gentlest (the machine item's enum). */
export { FEEDS_LEVELS, type FeedsLevel } from '../library/machine.dto'

/** Absent everywhere (pass and machine): today's numbers. */
export const DEFAULT_FEEDS_LEVEL: FeedsLevel = 'normal'

export interface LevelFactors {
  /** × the rigidity's `apFactor` (the calculator's stepdown). */
  readonly ap: number
  /** × the stepover. */
  readonly ae: number
  /** Added to the chip load's position in its range, at most 1. */
  readonly rangePos: number
}

/** The proposal's table (§ Levels). */
export const LEVEL_FACTORS: Readonly<Record<FeedsLevel, LevelFactors>> = {
  conservative: { ap: 0.6, ae: 0.75, rangePos: 0 },
  semiConservative: { ap: 0.8, ae: 0.9, rangePos: 0 },
  normal: { ap: 1, ae: 1, rangePos: 0 },
  slightlyAggressive: { ap: 1.2, ae: 1.1, rangePos: 0.15 },
}

/** A level in words, for visible text and agents ("Semi-conservative", never the key). */
export const FEEDS_LEVEL_LABEL: Readonly<Record<FeedsLevel, string>> = {
  conservative: 'Conservative',
  semiConservative: 'Semi-conservative',
  normal: 'Normal',
  slightlyAggressive: 'Slightly aggressive',
}

/** The chip load's position in its range at `level`: the rigidity's, raised, at most 1. */
export const levelRangePos = (pos: number, level: FeedsLevel = DEFAULT_FEEDS_LEVEL): number =>
  Math.min(1, pos + LEVEL_FACTORS[level].rangePos)

/**
 * The calculator's stepdown factor at `level`: the rigidity's `apFactor` × the level's, at most
 * `cap` (the factor at `rigidMill`: the tool maker's data unscaled).
 */
export const levelApFactor = (
  apFactor: number,
  cap: number,
  level: FeedsLevel = DEFAULT_FEEDS_LEVEL,
): number => Math.min(apFactor * LEVEL_FACTORS[level].ap, Math.max(apFactor, cap))

/** Whether a level is below `normal` (shallower and narrower). */
export const isGentler = (level: FeedsLevel): boolean => LEVEL_FACTORS[level].ap < 1
