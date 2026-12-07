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

import { FEEDS_LEVELS as ORDER, type FeedsLevel } from '../library/machine.dto'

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

// ------------------------------------------------------------------ load (AC3, ACQ1)

/**
 * The load slider (adaptive clearing AC3, the user's ACQ1 answer): one continuous scale, 25–120 %
 * in 5 % steps, with the four levels as its named stops. Between stops the factors are
 * interpolated linearly; below the conservative stop a_p and a_e keep falling in proportion
 * (25 % = 0.42 × conservative's) and the chip load moves down its range, to the material row's
 * lower end at 25 % and never below it (so never into rubbing). Absent = the level's own factors.
 * Doc: docs/plans/proposal-adaptive-clearing.md#load-slider-acq1,
 * docs/architecture/feeds-speeds.md#load-slider-ac3
 */
export const LOAD_MIN = 25
export const LOAD_MAX = 120
export const LOAD_STEP = 5

/** Each level's stop on the load scale (%). */
export const LEVEL_LOAD: Readonly<Record<FeedsLevel, number>> = {
  conservative: 60,
  semiConservative: 80,
  normal: 100,
  slightlyAggressive: 120,
}

/** The first load of an adaptive pass in a metal without a proven preset (ACQ1, %). */
export const ADAPTIVE_METAL_START_LOAD = 50

/**
 * A level's or a load's factors: the level's (`LevelFactors`) and `chip`, the share of the
 * rigidity's chip-load position kept (1 at and above 60 %, 0 at 25 %: the range's lower end).
 */
export interface LoadFactors extends LevelFactors {
  readonly chip: number
}

/** A load snapped to the scale (5 % steps within 25–120 %). */
export const snapLoad = (load: number): number =>
  Math.min(LOAD_MAX, Math.max(LOAD_MIN, Math.round(load / LOAD_STEP) * LOAD_STEP))

/** The factors at `load` (%), interpolated between the level stops (doc above). */
export function loadFactors(load: number): LoadFactors {
  const p = Math.min(LOAD_MAX, Math.max(LOAD_MIN, load))
  const stops = ORDER.map((l) => ({ at: LEVEL_LOAD[l], f: LEVEL_FACTORS[l] }))
  const low = stops[0]!
  if (p <= low.at) {
    const s = p / low.at
    return {
      ap: low.f.ap * s,
      ae: low.f.ae * s,
      rangePos: low.f.rangePos,
      chip: (p - LOAD_MIN) / (low.at - LOAD_MIN),
    }
  }
  for (let i = 1; i < stops.length; i++) {
    const a = stops[i - 1]!
    const b = stops[i]!
    if (p > b.at) continue
    const t = (p - a.at) / (b.at - a.at)
    // exact at a stop: a load on a stop is that level
    const mix = (x: number, y: number) => (t === 1 ? y : x + (y - x) * t)
    return {
      ap: mix(a.f.ap, b.f.ap),
      ae: mix(a.f.ae, b.f.ae),
      rangePos: mix(a.f.rangePos, b.f.rangePos),
      chip: 1,
    }
  }
  return { ...LEVEL_FACTORS.slightlyAggressive, chip: 1 }
}

/** The factors a pass runs at: its load's when set, else its level's (`chip` 1). */
export const factorsOf = (level: FeedsLevel = DEFAULT_FEEDS_LEVEL, load?: number): LoadFactors =>
  load === undefined ? { ...LEVEL_FACTORS[level], chip: 1 } : loadFactors(load)

/** The level whose stop is nearest `load` (a tie: the gentler). */
export function nearestLevel(load: number): FeedsLevel {
  let best: FeedsLevel = ORDER[0]
  for (const l of ORDER)
    if (Math.abs(LEVEL_LOAD[l] - load) < Math.abs(LEVEL_LOAD[best] - load)) best = l
  return best
}

/** The level whose stop `load` is, else undefined (a custom load). */
export const levelAtLoad = (load: number): FeedsLevel | undefined =>
  ORDER.find((l) => LEVEL_LOAD[l] === load)

/** The chip load's position at `f`: the rigidity's `pos` × `chip`, raised by `rangePos`, ≤ 1. */
export const factorRangePos = (pos: number, f: LoadFactors): number =>
  Math.min(1, pos * f.chip + f.rangePos)

/** The calculator's stepdown factor at `f` (as `levelApFactor`, with the load's a_p). */
export const factorApFactor = (apFactor: number, cap: number, f: LoadFactors): number =>
  Math.min(apFactor * f.ap, Math.max(apFactor, cap))
